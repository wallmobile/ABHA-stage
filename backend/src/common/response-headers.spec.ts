import { responseHeaders } from './response-headers';

const run = (path: string) => {
  const headers: Record<string, string> = {};
  let called = false;
  responseHeaders({ path } as never, { setHeader: (k: string, v: string) => { headers[k] = v; } } as never, () => { called = true; });
  return { headers, called };
};

describe('response headers', () => {
  it('stops patient data being cached or sniffed', () => {
    const { headers, called } = run('/api/v1/patients/abc');
    expect(called).toBe(true);
    expect(headers).toEqual({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  });
  it('leaves the API documentation page alone', () => {
    expect(run('/api/docs/swagger-ui.css').headers).toEqual({});
  });
});
