import { checkPushUrl, consentAllows, rangeWithin, selectForTransfer, type ConsentTerms } from './consent-rules';

const d = (s: string) => new Date(s);
const consent: ConsentTerms = {
  status: 'GRANTED', rangeFrom: d('2030-05-01T00:00:00Z'), rangeTo: d('2030-05-31T23:59:59Z'), expiresAt: d('2030-06-30T00:00:00Z'),
  hiTypes: ['Prescription', 'OPConsultation'], careContextRefs: ['cc-1', 'cc-2'],
};
const now = d('2030-05-15T02:00:00Z');

describe('consent rules', () => {
  it('allows only a granted, unexpired consent, and says why otherwise', () => {
    expect(consentAllows(consent, now)).toBeNull();
    expect(consentAllows({ ...consent, status: 'REVOKED' }, now)?.code).toBe('HIP-CONSENT-REVOKED');
    expect(consentAllows({ ...consent, status: 'EXPIRED' }, now)?.code).toBe('HIP-CONSENT-EXPIRED');
    expect(consentAllows({ ...consent, status: 'DENIED' }, now)?.code).toBe('HIP-CONSENT-NOT-GRANTED');
    // Expired by the clock even if no EXPIRED notice has arrived (the HIP tracks expiry itself).
    expect(consentAllows(consent, d('2030-06-30T00:00:00Z'))?.code).toBe('HIP-CONSENT-EXPIRED');
    expect(consentAllows(consent, d('2030-06-29T23:59:59Z'))).toBeNull();
  });

  it('keeps the requested date range inside the consented one', () => {
    expect(rangeWithin({ from: d('2030-05-01T00:00:00Z'), to: d('2030-05-31T23:59:59Z') }, consent)).toBe(true);
    expect(rangeWithin({ from: d('2030-05-10T00:00:00Z'), to: d('2030-05-20T00:00:00Z') }, consent)).toBe(true);
    expect(rangeWithin({ from: d('2030-04-30T23:59:59Z'), to: d('2030-05-20T00:00:00Z') }, consent)).toBe(false);
    expect(rangeWithin({ from: d('2030-05-10T00:00:00Z'), to: d('2030-06-01T00:00:00Z') }, consent)).toBe(false);
    expect(rangeWithin({ from: d('2030-05-20T00:00:00Z'), to: d('2030-05-10T00:00:00Z') }, consent)).toBe(false);
  });

  it('selects only records of the consented care contexts, HI types and dates', () => {
    const list = [
      { id: 1, careContextRef: 'cc-1', hiType: 'Prescription', visitAt: d('2030-05-10T00:00:00Z') },
      { id: 2, careContextRef: 'cc-1', hiType: 'DiagnosticReport', visitAt: d('2030-05-10T00:00:00Z') }, // type not consented
      { id: 3, careContextRef: 'cc-9', hiType: 'Prescription', visitAt: d('2030-05-10T00:00:00Z') }, // visit not consented
      { id: 4, careContextRef: 'cc-2', hiType: 'OPConsultation', visitAt: d('2030-04-01T00:00:00Z') }, // outside the request's dates
      { id: 5, careContextRef: 'cc-2', hiType: null, visitAt: d('2030-05-10T00:00:00Z') },
      { id: 6, careContextRef: 'cc-2', hiType: 'OPConsultation', visitAt: d('2030-05-12T00:00:00Z') },
    ];
    expect(selectForTransfer(list, consent, { from: d('2030-05-01T00:00:00Z'), to: d('2030-05-31T00:00:00Z') }).map((x) => x.id)).toEqual([1, 6]);
  });

  it('accepts only HTTPS push URLs on listed hosts, never internal addresses', () => {
    const allow = ['ndhm.gov.in', 'abdm.gov.in'];
    expect(checkPushUrl('https://live.ndhm.gov.in/hiu/health-information/transfer', allow).ok).toBe(true);
    expect(checkPushUrl('https://abdm.gov.in/x', allow).ok).toBe(true);
    for (const bad of [
      'http://live.ndhm.gov.in/x', 'https://evilndhm.gov.in/x', 'https://ndhm.gov.in.evil.com/x', 'https://user:pw@live.ndhm.gov.in/x',
      'https://127.0.0.1/x', 'https://10.1.2.3/x', 'https://192.168.0.5/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://localhost/x',
      'https://intranet/x', 'https://db.internal/x', 'ftp://live.ndhm.gov.in/x', 'not a url', '',
    ]) expect(checkPushUrl(bad, allow).ok).toBe(false);
    expect(checkPushUrl(`https://live.ndhm.gov.in/${'a'.repeat(300)}`, allow).ok).toBe(false);
    // With no allow-list (mock mode) a public HTTPS host is accepted, but internal addresses never are.
    expect(checkPushUrl('https://hiu.example.test/x', null).ok).toBe(true);
    expect(checkPushUrl('https://172.20.0.1/x', null).ok).toBe(false);
  });
});
