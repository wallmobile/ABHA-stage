import { BridgeService } from './bridge.service';
import { AbdmException } from './client/errors';

const USER = { id: 'u1', tenantId: null } as never;
const META = { correlationId: 'c1' };

function make(over: { mode?: string; callbackBaseUrl?: string; dataKey?: Buffer | undefined; client?: Record<string, jest.Mock> } = {}) {
  const settings = {
    mode: over.mode ?? 'sandbox',
    callbackBaseUrl: 'callbackBaseUrl' in over ? over.callbackBaseUrl : 'https://hospital.example.org',
    clientId: 'SECRET-CLIENT-ID-123', clientSecret: 'SECRET-CLIENT-SECRET-456',
    gatewayUrl: 'https://dev.abdm.gov.in', abhaUrl: 'https://abhasbx.abdm.gov.in', cmId: 'sbx',
    dataKey: 'dataKey' in over ? over.dataKey : Buffer.alloc(32, 7), dataPushHosts: ['abdm.gov.in'], disabledReason: undefined,
    assertEnabled: jest.fn(),
  };
  const client = { setBridgeUrl: jest.fn(), getBridgeServices: jest.fn(), checkGateway: jest.fn(), checkCertificate: jest.fn(), ...over.client };
  const audit = { record: jest.fn() };
  const svc = new BridgeService(settings as never, client as never, audit as never);
  return { svc, settings, client, audit };
}

describe('BridgeService: registration', () => {
  it('refuses in mock mode, whatever is asked, and sends nothing', async () => {
    const { svc, client } = make({ mode: 'mock' });
    await expect(svc.register(USER, true, META)).rejects.toMatchObject({ response: { code: 'ABDM_MOCK_MODE' } });
    await expect(svc.status(META)).rejects.toMatchObject({ response: { code: 'ABDM_MOCK_MODE' } });
    expect(client.setBridgeUrl).not.toHaveBeenCalled();
    expect(client.getBridgeServices).not.toHaveBeenCalled();
  });

  it.each(['http://hospital.example.org', 'https://localhost:3000', 'https://192.168.1.8', 'https://bridge.mock.invalid', undefined])('refuses the callback address %s', async (url) => {
    const { svc, client } = make({ callbackBaseUrl: url });
    await expect(svc.register(USER, true, META)).rejects.toMatchObject({ response: { code: 'ABDM_CALLBACK_URL_INVALID' } });
    expect(client.setBridgeUrl).not.toHaveBeenCalled();
  });

  it('does nothing without explicit confirmation, and says what it would register', async () => {
    const { svc, client } = make();
    await expect(svc.register(USER, false, META)).rejects.toMatchObject({ response: { code: 'ABDM_BRIDGE_CONFIRM_REQUIRED', wouldRegister: 'https://hospital.example.org' } });
    expect(client.setBridgeUrl).not.toHaveBeenCalled();
  });

  it('registers the configured address once when confirmed, and audits it', async () => {
    const { svc, client, audit } = make();
    const r = await svc.register(USER, true, META);
    expect(client.setBridgeUrl).toHaveBeenCalledTimes(1);
    expect(client.setBridgeUrl).toHaveBeenCalledWith({ correlationId: 'c1' }, 'https://hospital.example.org');
    expect(r).toMatchObject({ accepted: true, registeredUrl: 'https://hospital.example.org', mode: 'sandbox' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'abdm.bridge.register' }), META);
  });

  it('passes ABDM\'s refusal on and does not report success', async () => {
    const { svc } = make({ client: { setBridgeUrl: jest.fn().mockRejectedValue(new AbdmException('REJECTED', 'bad', 'ABDM-1015', 400)) } });
    await expect(svc.register(USER, true, META)).rejects.toBeInstanceOf(AbdmException);
  });
});

describe('BridgeService: status', () => {
  it('reports what ABDM holds and whether it matches our configured address', async () => {
    const { svc } = make({
      client: {
        getBridgeServices: jest.fn().mockResolvedValue({
          bridge: { id: 'b1', name: 'x', url: 'https://hospital.example.org/', active: true, blocklisted: false },
          services: [{ id: 's1', name: 'HOSP', types: ['HIP'], active: true, endpoints: { hipEndpoints: [{}, {}], hiuEndpoints: [] } }],
        }),
      },
    });
    const r = await svc.status(META);
    expect(r).toMatchObject({ registered: true, matchesConfiguredUrl: true, bridge: { id: 'b1', active: true, blocklisted: false } });
    expect(r.services).toEqual([{ id: 's1', name: 'HOSP', types: ['HIP'], active: true, endpoints: { hipEndpoints: 2, hiuEndpoints: 0 } }]);
  });

  it('says not registered for an empty answer, and flags a different address', async () => {
    const empty = make({ client: { getBridgeServices: jest.fn().mockResolvedValue({}) } });
    expect(await empty.svc.status(META)).toMatchObject({ registered: false, bridge: null, matchesConfiguredUrl: null, services: [] });
    const other = make({ client: { getBridgeServices: jest.fn().mockResolvedValue({ bridge: { id: 'b', url: 'https://other.example.org' } }) } });
    expect((await other.svc.status(META)).matchesConfiguredUrl).toBe(false);
  });
});

describe('BridgeService: diagnostics', () => {
  it('works in mock mode without live checks, says it proves nothing, and is not ready', async () => {
    const { svc, client } = make({ mode: 'mock', callbackBaseUrl: 'https://bridge.mock.invalid' });
    const d = await svc.diagnostics(false, META);
    expect(d).toMatchObject({ mode: 'mock', certified: false, configurationComplete: false, live: null });
    expect(d.checks.find((c) => c.code === 'MODE')!.ok).toBe(false);
    expect(client.checkGateway).not.toHaveBeenCalled();
  });

  it('refuses live checks in mock mode', async () => {
    const { svc, client } = make({ mode: 'mock' });
    await expect(svc.diagnostics(true, META)).rejects.toMatchObject({ response: { code: 'ABDM_MOCK_MODE' } });
    expect(client.checkGateway).not.toHaveBeenCalled();
  });

  it('returns presence booleans, hosts and timings, and never a credential', async () => {
    const { svc } = make({
      client: { checkGateway: jest.fn().mockResolvedValue(undefined), checkCertificate: jest.fn().mockResolvedValue({ algorithm: 'RSA/ECB/OAEPWithSHA-1AndMGF1Padding' }) },
    });
    const d = await svc.diagnostics(true, META);
    expect(d.config).toMatchObject({ clientIdPresent: true, clientSecretPresent: true, dataKeyValid: true, gatewayHost: 'dev.abdm.gov.in', callbackUrlValid: true });
    expect(d.live!.gatewaySession).toMatchObject({ ok: true, latencyMs: expect.any(Number) });
    expect(d.live!.certificate).toMatchObject({ ok: true, algorithm: 'RSA/ECB/OAEPWithSHA-1AndMGF1Padding' });
    expect(d.configurationComplete).toBe(true);
    const text = JSON.stringify(d);
    for (const secret of ['SECRET-CLIENT-ID-123', 'SECRET-CLIENT-SECRET-456', Buffer.alloc(32, 7).toString('base64')]) expect(text).not.toContain(secret);
  });

  it('reports a failed gateway session by code and status only, and skips the certificate', async () => {
    const { svc, client } = make({ client: { checkGateway: jest.fn().mockRejectedValue(new AbdmException('REJECTED', 'Invalid Credentials with the clientSecret echoed', '900901', 401)) } });
    const d = await svc.diagnostics(true, META);
    expect(d.live!.gatewaySession).toMatchObject({ ok: false, status: 401, errorCode: '900901' });
    expect(JSON.stringify(d)).not.toContain('echoed');
    expect(d.live!.certificate).toBeNull();
    expect(client.checkCertificate).not.toHaveBeenCalled();
  });

  it('is not ready when the data key or the callback address is wrong', async () => {
    const { svc } = make({ dataKey: undefined, callbackBaseUrl: 'http://x.example.org' });
    const d = await svc.diagnostics(false, META);
    expect(d.configurationComplete).toBe(false);
    expect(d.checks.filter((c) => !c.ok).map((c) => c.code)).toEqual(expect.arrayContaining(['DATA_KEY', 'CALLBACK_URL']));
  });
});
