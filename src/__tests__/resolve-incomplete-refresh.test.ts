/**
 * resolve-incomplete renews a refused access token the way auth-service accepts it
 * (Authorization: Bearer <refresh token>) and writes the rotated refresh cookie back.
 * Before, it sent the refresh token as a Cookie header, which auth-service never reads,
 * so payment recovery could not renew a session at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

type Call = { url: string; auth: string | null };
let calls: Call[];

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('API_GATEWAY_URL', 'https://gw.test');
  calls = [];
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function gateway(refresh: () => Response) {
  let resolveCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization');
    calls.push({ url, auth });
    if (url.includes('/api/v1/auth/refresh')) return refresh();
    resolveCalls += 1;
    return resolveCalls === 1
      ? new Response('{}', { status: 401 })
      : new Response(JSON.stringify({ action: 'completed' }), { status: 200 });
  }));
}

async function post(cookies: Record<string, string>) {
  const { POST } = await import('../app/api/bff/payment/resolve-incomplete/route');
  const req = new NextRequest('https://app.tecosystem.app/api/bff/payment/resolve-incomplete', {
    method: 'POST', body: JSON.stringify({ pi_payment_id: 'pi-1' }),
  });
  for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
  return POST(req);
}

describe('resolve-incomplete after a refused access token', () => {
  it('renews with Bearer <refresh token>, retries, and stores the rotated refresh cookie', async () => {
    gateway(() => new Response(JSON.stringify({ token: 'a2', refreshToken: 'R2' })));
    const res = await post({ tec_access_token: 'a1', tec_refresh_token: 'R1', tec_user: '{"piUsername":"a"}', tec_csrf: 'c' });
    expect(res.status).toBe(200);
    const refresh = calls.find((c) => c.url.includes('/api/v1/auth/refresh'));
    expect(refresh?.auth).toBe('Bearer R1');
    expect(calls.filter((c) => c.url.includes('resolve-incomplete')).at(-1)?.auth).toBe('Bearer a2');
    const set = res.headers.getSetCookie().join('\n');
    expect(set).toMatch(/tec_refresh_token=R2;/);
    expect(set).toMatch(/tec_access_token=a2;/);
  });

  it('a rejected refresh never deletes the refresh cookie; it marks the token', async () => {
    gateway(() => new Response('{}', { status: 401 }));
    const res = await post({ tec_access_token: 'a1', tec_refresh_token: 'R1' });
    expect(res.status).toBe(401);
    const set = res.headers.getSetCookie().join('\n');
    expect(set).not.toMatch(/tec_refresh_token=/);
    expect(set).toMatch(/tec_refresh_rejected=[0-9a-f]{24}\.\d+;/);
  });

  it('a marked token is not sent to the gateway again', async () => {
    const { markRejected } = await import('@/lib/session-refresh');
    let marker = '';
    await markRejected({ set: (_n: string, v: string) => { marker = v; } } as never, 'R1');
    gateway(() => new Response(JSON.stringify({ token: 'x', refreshToken: 'y' })));
    const res = await post({ tec_access_token: 'a1', tec_refresh_token: 'R1', tec_refresh_rejected: marker });
    expect(res.status).toBe(401);
    expect(calls.some((c) => c.url.includes('/api/v1/auth/refresh'))).toBe(false);
  });
});
