/**
 * The browser sign-in helper (src/lib-client/pi/pi-auth.ts) — the parts every app ships
 * and nothing else pinned: reading the session cookies, the 401 retry, the incomplete-
 * payment recovery after sign-in, waiting for the Pi SDK, and loginWithPi itself.
 *
 * refreshAccessToken's sign-out rules are pinned in pi-auth-refresh-logout.test.ts and
 * its race contract in refresh-race-client-contract.test.ts; they are not repeated here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const piAuth = vi.fn();
vi.mock('@/lib/pi/PiRuntime', () => ({ PiRuntime: { authenticate: (...a: unknown[]) => piAuth(...a) } }));
vi.mock('@sentry/nextjs', () => ({ captureMessage: vi.fn(), addBreadcrumb: vi.fn() }));

type Call = { url: string; init?: RequestInit };
let calls: Call[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function stubFetch(answer: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return answer(url, init);
  }));
}

const clearCookies = () => {
  for (const c of document.cookie.split('; ')) {
    const name = c.split('=')[0];
    if (name) document.cookie = `${name}=; max-age=0; path=/`;
  }
};

const w = window as unknown as Record<string, unknown>;

beforeEach(() => {
  vi.resetModules();
  piAuth.mockReset();
  clearCookies();
  delete w.Pi;
  delete w.__TEC_PI_READY;
  delete w.__TEC_PI_ERROR;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('reading the session in the browser', () => {
  it('isPiBrowser is true only when window.Pi.authenticate is a function', async () => {
    const { isPiBrowser } = await import('@/lib-client/pi/pi-auth');
    expect(isPiBrowser()).toBe(false);
    w.Pi = { authenticate: 'nope' };
    expect(isPiBrowser()).toBe(false);
    w.Pi = { authenticate: () => Promise.resolve({}) };
    expect(isPiBrowser()).toBe(true);
  });

  it('getAccessToken reads tec_access_token, whole value, and null when absent', async () => {
    const { getAccessToken, getRefreshToken } = await import('@/lib-client/pi/pi-auth');
    expect(getAccessToken()).toBeNull();
    document.cookie = 'tec_access_token=a.b=c; path=/';
    expect(getAccessToken()).toBe('a.b=c');
    // The refresh token is HttpOnly: the browser never sees it.
    expect(getRefreshToken()).toBeNull();
  });

  it('getStoredUser parses tec_user, and a malformed cookie reads as no user', async () => {
    const { getStoredUser } = await import('@/lib-client/pi/pi-auth');
    expect(getStoredUser()).toBeNull();
    document.cookie = `tec_user=${encodeURIComponent(JSON.stringify({ id: 'u1', piUsername: 'maya' }))}; path=/`;
    expect(getStoredUser()).toEqual({ id: 'u1', piUsername: 'maya' });
    document.cookie = 'tec_user=%7Bnot-json; path=/';
    expect(getStoredUser()).toBeNull();
  });

  it('logout asks the server to clear the session, and a network error does not throw', async () => {
    stubFetch(() => json({}));
    const { logout } = await import('@/lib-client/pi/pi-auth');
    await logout();
    expect(calls.map((c) => [c.url, c.init?.method])).toEqual([['/api/auth/logout', 'POST']]);

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(logout()).resolves.toBeUndefined();
    err.mockRestore();
  });
});

describe('fetchWithAuth', () => {
  it('passes a non-401 answer through, with the session cookies and JSON header', async () => {
    stubFetch(() => json({ ok: 1 }, 200));
    const { fetchWithAuth } = await import('@/lib-client/pi/pi-auth');
    const res = await fetchWithAuth('/api/bff/x', { headers: { 'x-a': '1' } });
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init?.credentials).toBe('include');
    expect(calls[0]!.init?.headers).toEqual({ 'Content-Type': 'application/json', 'x-a': '1' });
  });

  it('on a 401, refreshes once and retries the request', async () => {
    let first = true;
    stubFetch((url) => {
      if (url === '/api/auth/refresh') return json({ token: 'new' });
      if (first) { first = false; return json({}, 401); }
      return json({ ok: 1 }, 200);
    });
    const { fetchWithAuth } = await import('@/lib-client/pi/pi-auth');
    const res = await fetchWithAuth('/api/bff/x', { method: 'POST', body: '{"a":1}', headers: { 'x-a': '1' } });
    expect(res.status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual(['/api/bff/x', '/api/auth/refresh', '/api/bff/x']);
    // The retry is the same request: method, body, credentials, and the merged headers
    // (the JSON default plus the caller's) — not the caller's options alone (GPT review, #77).
    const [req1, , retry] = calls;
    expect(retry!.init?.method).toBe('POST');
    expect(retry!.init?.body).toBe('{"a":1}');
    expect(retry!.init?.credentials).toBe('include');
    expect(retry!.init?.headers).toEqual(req1!.init?.headers);
    expect(retry!.init?.headers).toEqual({ 'Content-Type': 'application/json', 'x-a': '1' });
  });

  it('on a 401 whose refresh gives no token, returns the 401 and does not retry', async () => {
    stubFetch((url) => (url === '/api/auth/refresh' ? json({}, 503) : json({}, 401)));
    const { fetchWithAuth } = await import('@/lib-client/pi/pi-auth');
    const res = await fetchWithAuth('/api/bff/x');
    expect(res.status).toBe(401);
    expect(calls.map((c) => c.url)).toEqual(['/api/bff/x', '/api/auth/refresh']);
  });
});

describe('resolvePendingPayment', () => {
  it('posts the id through the app route with the CSRF header, and returns the action', async () => {
    document.cookie = 'tec_csrf=csrf-1; path=/';
    stubFetch(() => json({ action: 'completed' }));
    const { resolvePendingPayment } = await import('@/lib-client/pi/pi-auth');
    await expect(resolvePendingPayment('pi-1')).resolves.toEqual({ action: 'completed' });
    expect(calls[0]!.url).toBe('/api/payment/resolve-incomplete');
    expect((calls[0]!.init?.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-1');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ pi_payment_id: 'pi-1' });
  });

  it('a refused answer reads as null (reported, not thrown)', async () => {
    stubFetch(() => json({}, 500));
    const { resolvePendingPayment } = await import('@/lib-client/pi/pi-auth');
    await expect(resolvePendingPayment('pi-1')).resolves.toBeNull();
  });
});

describe('waitForPiSDK', () => {
  it('resolves at once when the SDK is ready, rejects at once when it failed to load', async () => {
    const { waitForPiSDK } = await import('@/lib-client/pi/pi-auth');
    w.Pi = {}; w.__TEC_PI_READY = true;
    await expect(waitForPiSDK(10)).resolves.toBeUndefined();
    w.__TEC_PI_ERROR = true;
    await expect(waitForPiSDK(10)).rejects.toThrow(/failed to load/);
  });

  it('waits for tec-pi-ready, and tec-pi-error rejects with the init message', async () => {
    const { waitForPiSDK } = await import('@/lib-client/pi/pi-auth');
    const ok = waitForPiSDK(1000);
    window.dispatchEvent(new Event('tec-pi-ready'));
    await expect(ok).resolves.toBeUndefined();

    const bad = waitForPiSDK(1000);
    window.dispatchEvent(new Event('tec-pi-error'));
    await expect(bad).rejects.toThrow(/initialization failed/);
  });

  it('times out when neither event comes', async () => {
    vi.useFakeTimers();
    const { waitForPiSDK } = await import('@/lib-client/pi/pi-auth');
    const p = waitForPiSDK(50);
    const done = expect(p).rejects.toThrow(/failed to load/);
    await vi.advanceTimersByTimeAsync(60);
    await done;
  });
});

describe('loginWithPi', () => {
  const user = { id: 'u1', piId: 'p1', piUsername: 'maya', role: 'USER', subscriptionPlan: 'FREE', createdAt: '2026-01-01T00:00:00.000Z' };
  const ready = () => { w.Pi = { authenticate: () => Promise.resolve({}) }; w.__TEC_PI_READY = true; };

  it('outside Pi Browser, refuses before any call', async () => {
    stubFetch(() => json({}));
    const { loginWithPi } = await import('@/lib-client/pi/pi-auth');
    await expect(loginWithPi()).rejects.toThrow(/Pi Browser/);
    expect(calls).toHaveLength(0);
    expect(piAuth).not.toHaveBeenCalled();
  });

  it('signs in through the PAL, sends the Pi token to pi-login, and returns no tokens to the page', async () => {
    ready();
    piAuth.mockResolvedValue({ accessToken: 'pi-tok', user: { uid: 'p1', username: 'maya' } });
    stubFetch(() => json({ success: true, isNewUser: false, user }));
    const { loginWithPi } = await import('@/lib-client/pi/pi-auth');
    const out = await loginWithPi();
    expect(piAuth).toHaveBeenCalledWith(['username', 'payments'], expect.any(Function));
    expect(calls.map((c) => c.url)).toEqual(['/api/auth/pi-login']);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ accessToken: 'pi-tok' });
    expect(out.user).toEqual(user);
    expect(out.tokens).toEqual({ accessToken: '', refreshToken: '' });
  });

  it('a refused pi-login throws the save message', async () => {
    ready();
    piAuth.mockResolvedValue({ accessToken: 'pi-tok' });
    stubFetch(() => json({}, 500));
    const { loginWithPi } = await import('@/lib-client/pi/pi-auth');
    await expect(loginWithPi()).rejects.toThrow(/Failed to save/);
  });

  it('an incomplete payment met during sign-in is resolved AFTER pi-login, with the CSRF header', async () => {
    ready();
    piAuth.mockImplementation(async (_scopes: string[], onIncomplete: (p: unknown) => void) => {
      onIncomplete({ identifier: 'pi-pay-9' });
      return { accessToken: 'pi-tok' };
    });
    stubFetch((url) => {
      if (url === '/api/auth/pi-login') { document.cookie = 'tec_csrf=csrf-9; path=/'; return json({ success: true, user }); }
      return json({ action: 'completed' });
    });
    const { loginWithPi } = await import('@/lib-client/pi/pi-auth');
    await loginWithPi();
    await vi.waitFor(() => expect(calls.map((c) => c.url)).toEqual(['/api/auth/pi-login', '/api/payment/resolve-incomplete']));
    const resolve = calls[1]!;
    expect(JSON.parse(String(resolve.init?.body))).toEqual({ pi_payment_id: 'pi-pay-9' });
    expect((resolve.init?.headers as Record<string, string>)['x-csrf-token']).toBe('csrf-9');
  });

  it('when the backend cannot resolve it, the payment is cancelled', async () => {
    ready();
    piAuth.mockImplementation(async (_s: string[], onIncomplete: (p: unknown) => void) => {
      onIncomplete({ identifier: 'pi-pay-7' });
      return { accessToken: 'pi-tok' };
    });
    stubFetch((url) => {
      if (url === '/api/auth/pi-login') return json({ success: true, user });
      if (url === '/api/payment/resolve-incomplete') return json({}, 502);
      return json({});
    });
    const { loginWithPi } = await import('@/lib-client/pi/pi-auth');
    await loginWithPi();
    await vi.waitFor(() => expect(calls.map((c) => c.url)).toEqual([
      '/api/auth/pi-login', '/api/payment/resolve-incomplete', '/api/payment/cancel',
    ]));
    expect(JSON.parse(String(calls[2]!.init?.body))).toEqual({ pi_payment_id: 'pi-pay-7' });
  });

  it('a sign-in that never answers times out with the auth-timeout message', async () => {
    ready();
    vi.stubEnv('NEXT_PUBLIC_PI_AUTH_TIMEOUT', '30');
    piAuth.mockImplementation(() => new Promise(() => {}));
    stubFetch(() => json({}));
    const { loginWithPi } = await import('@/lib-client/pi/pi-auth');
    await expect(loginWithPi()).rejects.toThrow(/timed out/);
    expect(calls).toHaveLength(0);
    vi.unstubAllEnvs();
  });
});
