/**
 * GPT round 1 P1 on #67: a refresh rejection can be a lost race with a parallel rotation,
 * so /api/auth/refresh never deletes the refresh cookie on 401. It marks the token and
 * does not send it to the gateway again while the marker lives.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

async function post(cookies: Record<string, string>) {
  vi.stubEnv('API_GATEWAY_URL', 'https://gateway.test');
  vi.resetModules();
  const { _resetInflight } = await import('@/lib/session-refresh');
  _resetInflight();
  const { POST } = await import('../app/api/auth/refresh/route');
  const req = new NextRequest('https://app.tecosystem.app/api/auth/refresh', { method: 'POST' });
  for (const [k, v] of Object.entries(cookies)) req.cookies.set(k, v);
  return POST(req);
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('/api/auth/refresh on a rejected token', () => {
  it('answers 401, keeps the refresh cookie, sets the marker', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const res = await post({ tec_refresh_token: 'R1' });
    expect(res.status).toBe(401);
    const cookies = res.headers.getSetCookie().join('\n');
    expect(cookies).not.toMatch(/tec_refresh_token=/);
    expect(cookies).toMatch(/tec_refresh_rejected=[0-9a-f]{24}\.\d+;/);
  });

  it('a marked token is not sent to the gateway again', async () => {
    const { markRejected } = await import('@/lib/session-refresh');
    let marker = '';
    await markRejected({ set: (_n: string, v: string) => { marker = v; } } as never, 'R1');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const res = await post({ tec_refresh_token: 'R1', tec_refresh_rejected: marker });
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.headers.getSetCookie().join('\n')).not.toMatch(/tec_refresh_token=/);
  });
});
