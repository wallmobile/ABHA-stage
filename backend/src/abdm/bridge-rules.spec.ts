import { checkCallbackUrl, sameCallbackUrl } from './bridge-rules';

describe('callback address rules', () => {
  it('accepts a public HTTPS host and drops a trailing slash', () => {
    expect(checkCallbackUrl('https://hospital.example.org/')).toEqual({ ok: true, url: 'https://hospital.example.org' });
    expect(checkCallbackUrl('https://api.hospital.in/bridge/')).toEqual({ ok: true, url: 'https://api.hospital.in/bridge' });
  });

  it.each([
    ['http://hospital.example.org', 'HTTPS'],
    ['ftp://hospital.example.org', 'HTTPS'],
    ['https://user:pw@hospital.example.org', 'user name'],
    ['https://hospital.example.org/?a=1', 'query'],
    ['https://hospital.example.org/#x', 'query'],
    ['https://localhost:3000', 'public host'],
    ['https://bridge.mock.invalid', 'public host'],
    ['https://intranet', 'public host'],
    ['https://box.local', 'public host'],
    ['https://192.168.1.8:3000', 'private'],
    ['https://10.0.0.5', 'private'],
    ['https://127.0.0.1', 'private'],
    ['https://[::1]', 'private'],
    ['not a url', 'valid URL'],
    ['', 'configured'],
  ])('refuses %s', (raw, why) => {
    const r = checkCallbackUrl(raw);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(why);
  });

  it('refuses a value that is not text', () => {
    expect(checkCallbackUrl(undefined).ok).toBe(false);
    expect(checkCallbackUrl(42).ok).toBe(false);
  });

  it('compares the registered and configured address ignoring a trailing slash and case', () => {
    expect(sameCallbackUrl('https://Hospital.example.org/', 'https://hospital.example.org')).toBe(true);
    expect(sameCallbackUrl('https://a.example.org', 'https://b.example.org')).toBe(false);
    expect(sameCallbackUrl(undefined, 'https://a.example.org')).toBe(false);
  });
});
