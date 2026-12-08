import { buildOriginMatcher } from './cors-origins';

describe('buildOriginMatcher', () => {
  it('allows exact origins and nothing else', () => {
    const ok = buildOriginMatcher(['http://localhost:8081', 'https://admin.example.com']);
    expect(ok('http://localhost:8081')).toBe(true);
    expect(ok('https://admin.example.com')).toBe(true);
    expect(ok('http://localhost:8082')).toBe(false);
    expect(ok('https://evil.example.com')).toBe(false);
  });

  it('lets any port through for a host written with :*', () => {
    const ok = buildOriginMatcher(['http://localhost:*']);
    expect(ok('http://localhost:8083')).toBe(true);
    expect(ok('http://localhost:3001')).toBe(true);
  });

  it('does not let a :* entry match another host, scheme or a spoofed suffix', () => {
    const ok = buildOriginMatcher(['http://localhost:*']);
    expect(ok('https://localhost:8083')).toBe(false);
    expect(ok('http://localhost.evil.com:8083')).toBe(false);
    expect(ok('http://evil.com/http://localhost:8083')).toBe(false);
    expect(ok('http://localhost:80a')).toBe(false);
  });

  it('refuses requests without an Origin header and empty config', () => {
    expect(buildOriginMatcher(['http://localhost:*'])(undefined)).toBe(false);
    expect(buildOriginMatcher([])('http://localhost:8081')).toBe(false);
  });

  it('tolerates a trailing slash and blank entries', () => {
    const ok = buildOriginMatcher(['http://localhost:8081/', ' ']);
    expect(ok('http://localhost:8081')).toBe(true);
  });
});
