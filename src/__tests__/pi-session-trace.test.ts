/**
 * The sign-in trace (/pi-test) shows the CURRENT handshake's outcome: a superseded
 * warm-up that settles late must not overwrite it with its own ok or error.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readTrace, SIGNIN_TRACE, type SignInTrace } from '../lib/pioneer/arrival-trace';

const authenticate = vi.fn();
vi.mock('../lib/pi/PiRuntime', () => ({
  PiRuntime: {
    isAvailable:  () => true,
    authenticate: (...a: unknown[]) => authenticate(...a),
  },
}));

const load = async () => (await import('../lib/pi/pi-session')).piSession;
const tick = () => new Promise((r) => setTimeout(r, 0));
const deferred = () => {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const trace = () => readTrace<SignInTrace>(SIGNIN_TRACE)?.result;

beforeEach(() => {
  vi.resetModules();
  authenticate.mockReset();
  sessionStorage.clear();
  delete (window as { __TEC_PI_FOREIGN_SESSION?: boolean }).__TEC_PI_FOREIGN_SESSION;
});

describe('piSession sign-in trace follows the current handshake', () => {
  it('a late warm-up success does not overwrite the tap\'s error', async () => {
    const warmUp = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise).mockRejectedValueOnce(new Error('tap failed'));
    const s = await load();
    s.warm();
    await s.ensureAuth({ fresh: true });
    expect(trace()).toBe('error');
    warmUp.resolve({ accessToken: 'late' });
    await tick();
    expect(trace()).toBe('error');
  });

  it('a late warm-up error does not overwrite the tap\'s ok', async () => {
    const warmUp = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise).mockResolvedValueOnce({ accessToken: 'tap' });
    const s = await load();
    s.warm();
    await s.ensureAuth({ fresh: true });
    expect(trace()).toBe('ok');
    warmUp.reject(new Error('late failure'));
    await tick();
    expect(trace()).toBe('ok');
  });

  it('the current handshake still writes its own ok and error', async () => {
    authenticate.mockResolvedValueOnce({ accessToken: 't' });
    const s = await load();
    await s.ensureAuth();
    expect(trace()).toBe('ok');
    vi.resetModules();
    sessionStorage.clear();
    authenticate.mockReset();
    authenticate.mockRejectedValueOnce(new Error('no'));
    const s2 = await load();
    await s2.ensureAuth();
    expect(trace()).toBe('error');
  });
});
