import { randomUUID } from 'node:crypto';
import { STRONG_PW, SUPER, TestCtx, bearer, bootstrap, tokensFor } from './helpers';

// Clock frozen at Wed 2030-05-15 07:30 IST (02:00 UTC).
describe('M2 step 12: ABDM monitoring (e2e)', () => {
  let ctx: TestCtx;
  let platform: string;
  let adminA: string;
  let adminB: string;
  let doctorA: string;
  let tenantA: string;
  let tenantB: string;
  let fA1: string;
  let fA2: string;
  let fB: string;
  let patientA: string;
  const get = (path: string, token: string) => ctx.http().get(path).set(bearer(token));
  const monitor = async (token = adminA, query = '') => (await get(`/api/v1/abdm/monitoring${query}`, token).expect(200)).body;
  const ago = (ms: number) => new Date(ctx.clock.current.getTime() - ms);
  const MIN = 60_000;
  const codes = (b: { attention: Attention[] }) => b.attention.map((a) => a.code);
  type Attention = { code: string; severity: string; count: number | null; message: string; hint: string };
  const item = (b: { attention: Attention[] }, code: string) => b.attention.find((a) => a.code === code);

  beforeAll(async () => {
    ctx = await bootstrap();
    platform = (await tokensFor(ctx, SUPER.email, SUPER.password)).accessToken;
    for (const code of ['mon-a-hospital', 'mon-b-hospital']) {
      await ctx.http().post('/api/v1/tenants').set(bearer(platform)).send({ name: code, code, admin: { email: `admin@${code}.test`, fullName: 'Admin', password: STRONG_PW } }).expect(201);
    }
    adminA = (await tokensFor(ctx, 'admin@mon-a-hospital.test', STRONG_PW, 'mon-a-hospital')).accessToken;
    adminB = (await tokensFor(ctx, 'admin@mon-b-hospital.test', STRONG_PW, 'mon-b-hospital')).accessToken;
    const mk = async (token: string, name: string, code: string) => (await ctx.http().post('/api/v1/facilities').set(bearer(token)).send({ name, code }).expect(201)).body.id as string;
    fA1 = await mk(adminA, 'Main A', 'MAIN');
    fA2 = await mk(adminA, 'Branch A', 'BR');
    fB = await mk(adminB, 'Main B', 'MAIN');
    const tenants = (await get('/api/v1/tenants', platform).expect(200)).body.items as { id: string; code: string }[];
    tenantA = tenants.find((t) => t.code === 'mon-a-hospital')!.id;
    tenantB = tenants.find((t) => t.code === 'mon-b-hospital')!.id;
    const email = 'doc@mon-a-hospital.test';
    await ctx.http().post('/api/v1/users').set(bearer(adminA)).send({ email, fullName: 'Doc', password: STRONG_PW, role: 'DOCTOR', facilityIds: [fA1] }).expect(201);
    doctorA = (await tokensFor(ctx, email, STRONG_PW, 'mon-a-hospital')).accessToken;
    const reception = 'rec@mon-a-hospital.test';
    await ctx.http().post('/api/v1/users').set(bearer(adminA)).send({ email: reception, fullName: 'Rec', password: STRONG_PW, role: 'RECEPTIONIST', facilityIds: [fA1] }).expect(201);
    patientA = (await ctx.http().post('/api/v1/patients').set(bearer((await tokensFor(ctx, reception, STRONG_PW, 'mon-a-hospital')).accessToken))
      .send({ fullName: 'Monitor Patient', dateOfBirth: '1990-01-01', gender: 'FEMALE', phone: '+919840000001', facilityId: fA1 }).expect(201)).body.id;
    // Only the main facility of A is registered with ABDM.
    await ctx.prisma.abdmFacility.create({ data: { tenantId: tenantA, facilityId: fA1, hipId: 'IN2910000055', configuredBy: randomUUID() } });
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  it('shows ABDM monitoring to hospital admins and the platform, not to clinical staff', async () => {
    await get('/api/v1/abdm/monitoring', doctorA).expect(403);
    const b = await monitor();
    expect(b).toMatchObject({ windowHours: 24, scope: 'tenant', readiness: { mode: 'mock', otpSenderConfigured: true, officialValidatorConfigured: false } });
    expect(b.queue).toBeNull(); // the queue is shared by all hospitals
    await get('/api/v1/abdm/monitoring?hours=0', adminA).expect(400);
    await get('/api/v1/abdm/monitoring?hours=1000', adminA).expect(400);
  });

  it('reports a facility that is not registered with ABDM, and a simulated mode, as they are', async () => {
    const b = await monitor();
    expect(codes(b)).toEqual(expect.arrayContaining(['MOCK_MODE', 'NO_HFR_ID']));
    expect(item(b, 'NO_HFR_ID')).toMatchObject({ count: 1, severity: 'info' }); // only a warning outside mock mode
    expect(item(b, 'NO_HFR_ID')!.message).toContain('Branch A');
    expect(b.readiness.facilities).toEqual(expect.arrayContaining([{ id: fA1, name: 'Main A', hipId: 'IN2910000055' }, { id: fA2, name: 'Branch A', hipId: null }]));
    expect(JSON.stringify(b)).not.toContain('Main B');
  });

  it('flags calls ABDM accepted and never answered, but not answers of ours or recent calls', async () => {
    const base = { tenantId: tenantA, facilityId: fA1, hipId: 'IN2910000055', patientId: patientA, status: 'ACCEPTED' as const };
    await ctx.prisma.hiecmRequest.createMany({
      data: [
        { ...base, requestId: randomUUID(), operation: 'LINK_TOKEN', sentAt: ago(11 * MIN) }, // overdue
        { ...base, requestId: randomUUID(), operation: 'SMS_NOTIFY', sentAt: ago(30 * MIN) }, // overdue
        { ...base, requestId: randomUUID(), operation: 'LINK_CARE_CONTEXT', sentAt: ago(5 * MIN) }, // still within the wait
        { ...base, requestId: randomUUID(), operation: 'ON_DISCOVER', sentAt: ago(60 * MIN) }, // our answer: nothing comes back
        { ...base, tenantId: tenantB, facilityId: fB, requestId: randomUUID(), operation: 'LINK_TOKEN', sentAt: ago(60 * MIN) }, // another hospital
      ],
    });
    const b = await monitor();
    expect(item(b, 'UNANSWERED_CALLS')).toMatchObject({ count: 2, severity: 'critical' });
    expect(item(b, 'UNANSWERED_CALLS')!.hint).toContain('callback URL');
    expect(b.waiting.unansweredCalls.map((c: { operation: string }) => c.operation).sort()).toEqual(['LINK_TOKEN', 'SMS_NOTIFY']);
    // The other hospital sees only its own.
    expect(item(await monitor(adminB), 'UNANSWERED_CALLS')?.count).toBe(1);
  });

  it('flags ABDM requests we have not answered, and answers ABDM did not accept', async () => {
    const row = (status: 'RECEIVED' | 'ANSWER_FAILED', at: Date) => ({
      requestId: randomUUID(), kind: 'DISCOVER' as const, tenantId: tenantA, facilityId: fA1, hipId: 'IN2910000055', payloadEnc: 'x', headerNames: [], status, receivedAt: at,
    });
    await ctx.prisma.inboundRequest.createMany({ data: [row('RECEIVED', ago(3 * MIN)), row('RECEIVED', ago(30_000)), row('ANSWER_FAILED', ago(10 * MIN))] });
    const b = await monitor();
    expect(item(b, 'ABDM_WAITING_ON_US')).toMatchObject({ count: 1, severity: 'critical' }); // the 30-second-old one is still within the window
    expect(item(b, 'OUR_ANSWER_REFUSED')).toMatchObject({ count: 1, severity: 'warning' });
  });

  it('groups refusals by call and code, linking failures by reason, and failed transfers by reason', async () => {
    const hi = { tenantId: tenantA, facilityId: fA1, hipId: 'IN2910000055', patientId: patientA };
    await ctx.prisma.hiecmRequest.createMany({
      data: [
        { ...hi, requestId: randomUUID(), operation: 'LINK_TOKEN', status: 'REFUSED', errorCode: 'ABDM-9999', sentAt: ago(20 * MIN) },
        { ...hi, requestId: randomUUID(), operation: 'LINK_TOKEN', status: 'REFUSED', errorCode: 'ABDM-9999', sentAt: ago(15 * MIN) },
        { ...hi, requestId: randomUUID(), operation: 'LINK_CARE_CONTEXT', status: 'FAILED', errorCode: 'ABDM-1037', sentAt: ago(10 * MIN) },
        { ...hi, requestId: randomUUID(), operation: 'LINK_TOKEN', status: 'REFUSED', errorCode: 'ABDM-1092', sentAt: ago(3 * 24 * 60 * MIN) }, // outside the 24 h window
      ],
    });
    for (const [i, reason] of [[1, 'Asking ABDM for a link token: refused. ABDM-9999, User not found'], [2, 'Asking ABDM for a link token: refused. ABDM-9999, User not found'], [3, 'Linking: ABDM-1037, Counter and Care context count mismatch']] as const) {
      await ctx.prisma.careContext.create({
        data: { tenantId: tenantA, facilityId: fA1, patientId: patientA, kind: 'OPD', sourceId: randomUUID(), referenceNumber: randomUUID(), display: `OPD visit ${i}`, linkStatus: i === 3 ? 'EXPIRED' : 'FAILED', linkError: reason },
      });
    }
    const consent = await ctx.prisma.consent.create({
      data: {
        artefactId: randomUUID(), tenantId: tenantA, facilityId: fA1, hipId: 'IN2910000055', patientId: patientA, status: 'GRANTED', detailEnc: 'x', hiuId: 'h', hiuName: 'H', purposeCode: 'CAREMGT', purposeText: 'Care Management',
        hiTypes: ['Prescription'], accessMode: 'VIEW', rangeFrom: ago(30 * 24 * 60 * MIN), rangeTo: ago(-30 * 24 * 60 * MIN), expiresAt: ago(60 * MIN), careContextRefs: [], receivedAt: ago(5 * 24 * 60 * MIN), statusChangedAt: ago(5 * 24 * 60 * MIN),
      },
    });
    await ctx.prisma.dataTransfer.createMany({
      data: ['The consent was revoked', 'The consent was revoked', 'The receiving system did not accept page 1 of 2 (HTTP 400)'].map((reason) => ({
        consentId: consent.id, tenantId: tenantA, facilityId: fA1, hipId: 'IN2910000055', patientId: patientA, transactionId: randomUUID(), status: 'FAILED' as const, rangeFrom: ago(1000), rangeTo: ago(0),
        dataPushHost: 'hiu.example.test', careContextRefs: [], sent: [], reason, requestedAt: ago(30 * MIN),
      })),
    });
    const b = await monitor();
    expect(item(b, 'CALLS_REFUSED')).toMatchObject({ count: 3, severity: 'warning' }); // the one from three days ago is outside the window
    expect(item(b, 'CALLS_REFUSED')!.message).toContain('ABDM-9999');
    expect(b.waiting.refused[0]).toMatchObject({ operation: 'LINK_TOKEN', code: 'ABDM-9999', count: 2 });
    expect(item(b, 'LINKING_FAILED')!.count).toBe(3);
    expect(b.linking.failureReasons[0]).toEqual({ reason: 'Asking ABDM for a link token: refused. ABDM-9999, User not found', count: 2 });
    expect(b.linking.byStatus).toMatchObject({ FAILED: 2, EXPIRED: 1 });
    expect(item(b, 'TRANSFERS_FAILED')!.count).toBe(3);
    expect(b.transfers.failureReasons[0]).toEqual({ reason: 'The consent was revoked', count: 2 });
    expect(item(b, 'CONSENTS_PAST_END')!.count).toBe(1);
    // A wider window brings the older refusal back in.
    expect(item(await monitor(adminA, '?hours=168'), 'CALLS_REFUSED')!.count).toBe(4);
  });

  it('summarises documents that do not meet the profile, and what is missing most often', async () => {
    const doc = (profile: string, message: string | null, validation: 'NOT_RUN' | 'FAILED' = 'NOT_RUN', version = 1) => ({
      tenantId: tenantA, facilityId: fA1, patientId: patientA, sourceType: 'LAB_ORDER' as const, sourceId: randomUUID(), profile, version, bundleId: randomUUID(), contentEnc: 'x', inputHash: 'h', sizeBytes: 1,
      precheck: message ? ('FAILED' as const) : ('PASSED' as const), precheckIssues: message ? [{ severity: 'error', path: 'x', message }] : [], validation,
    });
    await ctx.prisma.fhirDocument.createMany({
      data: [
        doc('DiagnosticReportRecord', 'DiagnosticReport.conclusion is required (DiagnosticReportLab)'),
        doc('DiagnosticReportRecord', 'DiagnosticReport.conclusion is required (DiagnosticReportLab)'),
        doc('DiagnosticReportRecord', 'DiagnosticReport.media is required (DiagnosticReportImaging)'),
        doc('OPConsultRecord', null, 'FAILED'),
      ],
    });
    const b = await monitor();
    expect(b.documents).toMatchObject({ current: 4, precheckFailed: 3, validationFailed: 1, notValidated: 3 });
    expect(b.documents.topIssues[0]).toEqual({ issue: 'DiagnosticReportRecord: DiagnosticReport.conclusion is required (DiagnosticReportLab)', count: 2 });
    expect(item(b, 'DOCUMENTS_FAIL_CHECK')!.count).toBe(3);
    expect(item(b, 'DOCUMENTS_FAIL_VALIDATION')!.count).toBe(1);
    expect(item(b, 'VALIDATOR_NOT_RUN')!.severity).toBe('info');
  });

  it('counts rejected inbound requests, and puts the most urgent things first', async () => {
    await ctx.prisma.abdmLog.createMany({
      data: [...Array(4).fill('NO_TOKEN'), ...Array(2).fill('BAD_TIMESTAMP')].map((errorCode) => ({
        direction: 'IN', operation: 'm2.inbound.hip/patient/care-context/discover', environment: 'mock', requestId: randomUUID(), tenantId: tenantA, facilityId: fA1, httpStatus: 400, errorCode, durationMs: 3, createdAt: ago(5 * MIN), // the test clock is frozen; the column default is the real time
      })),
    });
    const b = await monitor();
    expect(item(b, 'CALLBACKS_REJECTED')).toMatchObject({ count: 6, severity: 'warning' });
    expect(item(b, 'CALLBACKS_REJECTED')!.message).toContain('NO_TOKEN ×4');
    expect(b.traffic.rejections[0]).toEqual({ code: 'NO_TOKEN', count: 4 });
    const order = b.attention.map((a: { severity: string }) => a.severity);
    expect(order).toEqual([...order].sort((x: string, y: string) => ['critical', 'warning', 'info'].indexOf(x) - ['critical', 'warning', 'info'].indexOf(y)));
    expect(order[0]).toBe('critical');
  });

  it('keeps hospitals apart, and lets the platform see all of them or one', async () => {
    const own = await monitor(adminB);
    expect(own.linking.visits).toBe(0);
    expect(JSON.stringify(own)).not.toContain('Main A');
    const all = await monitor(platform);
    expect(all).toMatchObject({ scope: 'platform' });
    expect(all.linking.visits).toBe(3);
    const one = await monitor(platform, `?tenantId=${tenantB}`);
    expect(one).toMatchObject({ scope: 'tenant' });
    expect(one.linking.visits).toBe(0);
    // A facility of another hospital is not visible to a hospital admin.
    await get(`/api/v1/abdm/monitoring?facilityId=${fB}`, adminA).expect(404);
    expect((await monitor(adminA, `?facilityId=${fA2}`)).linking.visits).toBe(0);
  });

  it('shows the shared job queue only to the platform, and flags a backlog', async () => {
    await ctx.prisma.job.createMany({
      data: [
        { type: 'abdm.seeded-transfer', payload: {}, status: 'PENDING', runAt: ago(20 * MIN) },
        { type: 'abdm.seeded-transfer', payload: {}, status: 'PENDING', runAt: ago(1 * MIN) },
        { type: 'abdm.seeded-link', payload: {}, status: 'FAILED', attempts: 5, lastError: 'AbdmException', runAt: ago(60 * MIN) },
      ],
    });
    expect((await monitor(adminA)).queue).toBeNull();
    const b = await monitor(platform);
    expect(b.queue.byType).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'abdm.seeded-transfer', pending: 2 }),
      expect.objectContaining({ type: 'abdm.seeded-link', failed: 1 }),
    ]));
    expect(b.queue.recentFailures[0]).toMatchObject({ type: 'abdm.seeded-link', lastError: 'AbdmException' });
    expect(codes(b)).toEqual(expect.arrayContaining(['QUEUE_BACKLOG', 'JOBS_FAILED']));
    expect(item(b, 'QUEUE_BACKLOG')!.severity).toBe('critical');
    expect(JSON.stringify(b.queue)).not.toContain('payload');
  });
});
