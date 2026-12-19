/**
 * Pi's access token follows the CURRENT handshake only.
 *
 * The payment service checks the payer with this token (Tec-core-backend #589),
 * so a payment must never carry a token from an earlier or superseded handshake.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

beforeEach(() => {
  vi.resetModules();
  authenticate.mockReset();
  delete (window as { __TEC_PI_FOREIGN_SESSION?: boolean }).__TEC_PI_FOREIGN_SESSION;
});

describe('piSession access token lifecycle', () => {
  it('a current handshake with no token clears a token an earlier handshake left', async () => {
    const warmUp = deferred();
    const tap = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise).mockReturnValueOnce(tap.promise);
    const s = await load();
    s.warm();
    const tapDone = s.ensureAuth({ fresh: true });
    warmUp.resolve({ accessToken: 'old-token' });
    await tick();
    tap.resolve({});
    await expect(tapDone).resolves.toBe(true);
    expect(s.accessToken).toBeNull();
  });

  it('a current handshake whose token is not a non-empty string clears the old one', async () => {
    for (const bad of ['', 42, null, { v: 'x' }]) {
      vi.resetModules();
      authenticate.mockReset();
      const warmUp = deferred();
      const tap = deferred();
      authenticate.mockReturnValueOnce(warmUp.promise).mockReturnValueOnce(tap.promise);
      const s = await load();
      s.warm();
      const tapDone = s.ensureAuth({ fresh: true });
      warmUp.resolve({ accessToken: 'old-token' });
      await tick();
      tap.resolve({ accessToken: bad });
      await tapDone;
      expect(s.accessToken).toBeNull();
    }
  });

  it('a superseded warm-up that answers late does not overwrite the tap\'s token', async () => {
    const warmUp = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise).mockResolvedValueOnce({ accessToken: 'tap-token' });
    const s = await load();
    s.warm();
    await s.ensureAuth({ fresh: true });
    warmUp.resolve({ accessToken: 'late-warm-up-token' });
    await tick();
    expect(s.accessToken).toBe('tap-token');
  });

  it('a superseded warm-up that answers late with no token does not clear the tap\'s token', async () => {
    const warmUp = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise).mockResolvedValueOnce({ accessToken: 'tap-token' });
    const s = await load();
    s.warm();
    await s.ensureAuth({ fresh: true });
    warmUp.resolve({});
    await tick();
    expect(s.accessToken).toBe('tap-token');
  });

  it('a single handshake keeps its token', async () => {
    authenticate.mockResolvedValue({ accessToken: 'pi-at' });
    const s = await load();
    await s.ensureAuth();
    expect(s.accessToken).toBe('pi-at');
  });
  it('a superseded warm-up that answers late does not change the Pi user', async () => {
    const warmUp = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise)
      .mockResolvedValueOnce({ accessToken: 'tap-token', user: { username: 'tap-user' } });
    const s = await load();
    s.warm();
    await s.ensureAuth({ fresh: true });
    warmUp.resolve({ accessToken: 'late', user: { username: 'late-user' } });
    await tick();
    expect(s.username).toBe('tap-user');
  });

  it('a superseded warm-up that answers late does not mark the page signed in after the tap failed', async () => {
    const warmUp = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise).mockRejectedValueOnce(new Error('tap failed'));
    const s = await load();
    s.warm();
    await expect(s.ensureAuth({ fresh: true })).resolves.toBe(false);
    warmUp.resolve({ accessToken: 'late', user: { username: 'late-user' } });
    await tick();
    expect(s.isAuthenticated).toBe(false);
    expect(s.accessToken).toBeNull();
    expect(s.username).toBeNull();
  });

  it('a current handshake with no username clears the old one', async () => {
    const warmUp = deferred();
    const tap = deferred();
    authenticate.mockReturnValueOnce(warmUp.promise).mockReturnValueOnce(tap.promise);
    const s = await load();
    s.warm();
    const tapDone = s.ensureAuth({ fresh: true });
    warmUp.resolve({ accessToken: 'a', user: { username: 'old-user' } });
    await tick();
    tap.resolve({ accessToken: 'b' });
    await tapDone;
    expect(s.username).toBeNull();
    expect(s.accessToken).toBe('b');
  });
});
