/**
 * #67, GPT round 2 P1 — the whole path, client and route together.
 *
 * A browser that already holds R2 (a parallel request rotated R1) receives the answer to a
 * refresh call it had sent with R1. The route rejects R1. The browser helper must not turn
 * that into a sign-out: a logout response would delete R2. Modelled with a cookie jar that
 * applies every Set-Cookie the browser receives, in arrival order.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/sdk', () => ({ default: { clearAuthToken: vi.fn(), payment: { resolveIncomplete: vi.fn() } } }));

let jar: Map<string, string>;
let calls: string[];
const apply = (res: Response) => {
  for (const line of res.headers.getSetCookie()) {
    const pair = line.split(';')[0] ?? ''; const i = pair.indexOf('=');
    if (/max-age=0/i.test(line)) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), pair.slice(i + 1));
  }
};

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('API_GATEWAY_URL', 'https://gateway.test');
  calls = [];
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function run(sentWith: Record<string, string>) {
  const { POST: refresh } = await import('../app/api/auth/refresh/route');
  const { POST: logout }  = await import('../app/api/auth/logout/route');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url.startsWith('https://gateway.test')) return new Response('{}', { status: 401 }); // R1 already spent
    const req = new NextRequest(`https://app.tecosystem.app${url}`, { method: 'POST' });
    // the refresh call left the browser while it still held R1; anything later sees the jar
    const cookies = url === '/api/auth/refresh' ? sentWith : Object.fromEntries(jar);
    for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
    const res = url === '/api/auth/refresh' ? await refresh(req) : await logout(req);
    apply(res);
    return res;
  }));
  const { refreshAccessToken } = await import('@/lib-client/pi/pi-auth');
  return refreshAccessToken();
}

describe('stale R1 refresh after R2 was delivered (client + route)', () => {
  it('gateway rejects R1: no logout call, R2 survives', async () => {
    jar = new Map([['tec_refresh_token', 'R2'], ['tec_user', '{"piUsername":"a"}']]);
    expect(await run({ tec_refresh_token: 'R1' })).toBeNull();
    expect(calls).not.toContain('/api/auth/logout');
    expect(jar.get('tec_refresh_token')).toBe('R2');
    expect(jar.get('tec_user')).toBe('{"piUsername":"a"}');
  });

  it('R1 already marked: no gateway call, no logout call, R2 survives', async () => {
    const { markRejected } = await import('@/lib/session-refresh');
    let marker = '';
    await markRejected({ set: (_n: string, v: string) => { marker = v; } } as never, 'R1', Math.floor(Date.now() / 1000) - 3600);
    jar = new Map([['tec_refresh_token', 'R2']]);
    expect(await run({ tec_refresh_token: 'R1', tec_refresh_rejected: marker })).toBeNull();
    expect(calls).toEqual(['/api/auth/refresh']);
    expect(jar.get('tec_refresh_token')).toBe('R2');
  });

  it('no API_GATEWAY_URL is an outage: 503, no logout call, session kept (GPT #70 round 1 P2)', async () => {
    vi.stubEnv('API_GATEWAY_URL', '');
    jar = new Map([['tec_refresh_token', 'R2'], ['tec_user', '{"piUsername":"a"}']]);
    const { POST: refresh } = await import('../app/api/auth/refresh/route');
    const { POST: logout }  = await import('../app/api/auth/logout/route');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      const req = new NextRequest(`https://app.tecosystem.app${url}`, { method: 'POST' });
      for (const [k, v] of jar) req.cookies.set(k, v);
      const res = url === '/api/auth/refresh' ? await refresh(req) : await logout(req);
      apply(res);
      return res;
    }));
    const { refreshAccessToken } = await import('@/lib-client/pi/pi-auth');
    expect(await refreshAccessToken()).toBeNull();
    expect(calls).toEqual(['/api/auth/refresh']);
    expect(jar.get('tec_refresh_token')).toBe('R2');
    expect(jar.get('tec_user')).toBe('{"piUsername":"a"}');
  });

  it('the Logout button still clears the refresh cookie', async () => {
    jar = new Map([['tec_refresh_token', 'R2']]);
    const { POST: logout } = await import('../app/api/auth/logout/route');
    const req = new NextRequest('https://app.tecosystem.app/api/auth/logout', { method: 'POST' });
    req.cookies.set('tec_refresh_token', 'R2');
    apply(await logout(req));
    expect(jar.has('tec_refresh_token')).toBe(false);
  });
});
