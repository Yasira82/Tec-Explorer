import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';
import { _resetInflight } from '@/lib/session-refresh';

/**
 * TEC-AUDIT-0029 through the real middleware: an expired access token on a BFF call is
 * renewed with the refresh token before the route runs; the route sees the NEW token;
 * the rotated cookies ride the same response. Nothing happens on a page navigation.
 */
const SECRET = 'x'.repeat(40);
const expired = () => new SignJWT({ sub: 'u-1' }).setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
  .setExpirationTime(Math.floor(Date.now() / 1000) - 60).sign(new TextEncoder().encode(SECRET));

const request = (path: string, cookies: Record<string, string>) => {
  const req = new NextRequest(`https://app.tecosystem.app${path}`);
  for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
  return req;
};
const setCookies = (res: Response) => res.headers.getSetCookie();

beforeEach(() => {
  _resetInflight();
  vi.stubEnv('JWT_SECRET', SECRET);
  vi.stubEnv('API_GATEWAY_URL', 'https://gw.test');
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('middleware refreshes an expired session on a BFF call', () => {
  it('renews it, hands the route the new token, and sets the rotated cookies', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ token: 'new-access', refreshToken: 'new-refresh' })));
    vi.stubGlobal('fetch', fetchMock);
    const { middleware } = await import('../middleware');
    const res = await middleware(request('/api/bff/items', {
      tec_access_token: await expired(), tec_refresh_token: 'old-refresh', tec_user: '{"piUsername":"a"}', tec_csrf: 'c',
    }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const cookies = setCookies(res).join('\n');
    expect(cookies).toMatch(/tec_access_token=new-access/);
    expect(cookies).toMatch(/tec_refresh_token=new-refresh;[^\n]*HttpOnly/i);
    expect(cookies).toMatch(/tec_user=/);
    // the route runs with the new token
    expect(res.headers.get('x-middleware-request-cookie') ?? '').toContain('tec_access_token=new-access');
  });

  it('a refresh that moved the session to the oldest account rewrites tec_user for this response AND this request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      token: 'new-access', refreshToken: 'new-refresh', user: { id: 'u-oldest', piUsername: 'pat' },
    }))));
    const { middleware } = await import('../middleware');
    const res = await middleware(request('/api/auth/me', {
      tec_access_token: await expired(), tec_refresh_token: 'old-refresh',
      tec_user: JSON.stringify({ id: 'u-dup', piUsername: 'pat' }), tec_csrf: 'c',
    }));
    const userSet = setCookies(res).find((l) => l.startsWith('tec_user=')) ?? '';
    expect(JSON.parse(decodeURIComponent(userSet.split(';')[0]!.slice('tec_user='.length))).id).toBe('u-oldest');
    // /api/auth/me in this same request reads the new id
    expect(decodeURIComponent(res.headers.get('x-middleware-request-cookie') ?? '')).toContain('"id":"u-oldest"');
  });

  it('a 200 without a new refresh token changes nothing (the request goes on as it came)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ token: 'new-access' }))));
    const { middleware } = await import('../middleware');
    const res = await middleware(request('/api/bff/items', { tec_access_token: await expired(), tec_refresh_token: 'old-refresh' }));
    expect(setCookies(res).join('\n')).not.toMatch(/tec_access_token=|tec_refresh_token=/);
  });

  it('a first rejection never drops the refresh cookie: it may be a lost race (P1, #67)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const { middleware } = await import('../middleware');
    const res = await middleware(request('/api/bff/items', { tec_access_token: await expired(), tec_refresh_token: 'spent' }));
    expect(res.status).toBe(200);
    const cookies = setCookies(res).join('\n');
    expect(cookies).not.toMatch(/tec_refresh_token=/);
    expect(cookies).not.toMatch(/tec_access_token=/);
    expect(cookies).toMatch(/tec_refresh_rejected=[0-9a-f]{24}\.\d+;/);
  });

  it('race across isolates: A rotates to R2, B is rejected; B never deletes R2 whatever order the responses land', async () => {
    const { middleware } = await import('../middleware');
    const access = await expired();
    // A (isolate 1) wins the refresh
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ token: 'new-access', refreshToken: 'R2' }))));
    const resA = await middleware(request('/api/bff/a', { tec_access_token: access, tec_refresh_token: 'R1' }));
    // B (isolate 2, empty in-flight map) sends the same R1 and loses
    _resetInflight();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const resB = await middleware(request('/api/bff/b', { tec_access_token: access, tec_refresh_token: 'R1' }));

    // Browser applies A then B (the bad order): R2 must survive.
    const jar = new Map<string, string>();
    for (const res of [resA, resB]) for (const line of setCookies(res)) {
      const pair = line.split(';')[0] ?? ''; const i = pair.indexOf('=');
      const name = pair.slice(0, i); const value = pair.slice(i + 1);
      if (/max-age=0/i.test(line)) jar.delete(name); else jar.set(name, value);
    }
    expect(jar.get('tec_refresh_token')).toBe('R2');

    // The next request carries R2: the marker (for R1) does not touch it.
    const fetchNext = vi.fn(async () => new Response(JSON.stringify({ token: 'a3', refreshToken: 'R3' })));
    vi.stubGlobal('fetch', fetchNext);
    _resetInflight();
    const resC = await middleware(request('/api/bff/c', {
      tec_access_token: access, tec_refresh_token: 'R2', tec_refresh_rejected: jar.get('tec_refresh_rejected') ?? '',
    }));
    expect(fetchNext).toHaveBeenCalledTimes(1);
    expect(setCookies(resC).join('\n')).toMatch(/tec_refresh_token=R3;/);
  });

  it('a marked token is not retried at the gateway and its cookie is never deleted, however old the marker', async () => {
    const { middleware } = await import('../middleware');
    const { markRejected } = await import('@/lib/session-refresh');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const now = Math.floor(Date.now() / 1000);
    for (const age of [1, 11, 60, 599]) {
      let marker = '';
      await markRejected({ set: (_n: string, v: string) => { marker = v; } } as never, 'dead', now - age);
      const res = await middleware(request('/api/bff/x', { tec_access_token: await expired(), tec_refresh_token: 'dead', tec_refresh_rejected: marker }));
      expect(res.status).toBe(200);
      expect(setCookies(res).join('\n')).not.toMatch(/tec_refresh_token=/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stale R1 request delayed past any window, arriving after R2 was delivered, cannot clear R2 (GPT round 1 P1)', async () => {
    const { middleware } = await import('../middleware');
    const { markRejected } = await import('@/lib/session-refresh');
    const access = await expired();
    const now = Math.floor(Date.now() / 1000);
    // The browser already holds R2 (winner's response applied) …
    const jar = new Map<string, string>([['tec_refresh_token', 'R2']]);
    // … when a request built earlier with R1 and an old R1 marker finally reaches the middleware.
    let oldMarker = '';
    await markRejected({ set: (_n: string, v: string) => { oldMarker = v; } } as never, 'R1', now - 3600);
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    for (const marker of [oldMarker, '']) {
      _resetInflight();
      const stale = await middleware(request('/api/bff/late', { tec_access_token: access, tec_refresh_token: 'R1', ...(marker ? { tec_refresh_rejected: marker } : {}) }));
      for (const line of setCookies(stale)) {
        const pair = line.split(';')[0] ?? ''; const i = pair.indexOf('=');
        if (/max-age=0/i.test(line)) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), pair.slice(i + 1));
      }
      expect(jar.get('tec_refresh_token')).toBe('R2');
    }
  });

  it('a marker for another token is ignored and cleared on a good rotation', async () => {
    const { middleware } = await import('../middleware');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ token: 'n', refreshToken: 'R9' })));
    vi.stubGlobal('fetch', fetchMock);
    const res = await middleware(request('/api/bff/x', { tec_access_token: await expired(), tec_refresh_token: 'R8', tec_refresh_rejected: 'deadbeefdeadbeefdeadbeef.1' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(setCookies(res).join('\n')).toMatch(/tec_refresh_rejected=;/);
  });

  it('a page navigation never refreshes (a redirect would drop the rotated cookies)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { middleware } = await import('../middleware');
    await middleware(request('/app', { tec_access_token: await expired(), tec_refresh_token: 'r' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no refresh token → nothing to do', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { middleware } = await import('../middleware');
    await middleware(request('/api/bff/items', { tec_access_token: await expired() }));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
