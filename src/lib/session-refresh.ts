import { jwtVerify } from 'jose';

/**
 * Server-side session refresh — C-123 §4, for every app made from the template.
 *
 * ── Why this exists (TEC-AUDIT-0029, 12 Nov 2026) ───────────────────────────
 * Template apps never kept a refresh token, and their /api/auth/refresh sent the
 * ACCESS token where auth-service expects the REFRESH token. A session therefore
 * lasted exactly as long as its access token, and nothing could renew it — which
 * also made the access token's lifetime impossible to shorten (ADR-001 says 24 h)
 * without signing every Pioneer out daily.
 *
 * ── The rules it keeps ───────────────────────────────────────────────────────
 * - The refresh happens HERE, on the server, never from the browser (§4: browser
 *   refresh is not durable — LAW 1).
 * - SINGLE-FLIGHT per refresh token: refresh tokens are single-use, and an app fires
 *   several BFF calls at once; each racing to spend the same token would burn the
 *   session ("Refresh token already used").
 * - The rotated cookies ride the SAME response (§4), with the creation attributes
 *   (§2 rule 2): the access token as the sign-in set it (shared domain when
 *   configured), the refresh token HttpOnly and HOST-ONLY. Host-only matters: the
 *   Hub keeps its own refresh token host-only too, so no two holders ever share one
 *   single-use token — whichever spent it first would kill the other's session.
 * - A failed refresh degrades QUIETLY (§4 forbids logout on refresh failure): the
 *   request continues with the token it had, and the route answers as it would.
 *   A refresh token the backend REJECTS is dropped, so it is not retried on every
 *   request.
 */

export const REFRESH_COOKIE = 'tec_refresh_token';
export const ACCESS_COOKIE  = 'tec_access_token';

/** Renew this long before expiry, so a request never reaches the backend with a token
 *  that expires on the way. */
export const REFRESH_AHEAD_SECONDS = 120;

export const ACCESS_MAX_AGE  = 60 * 60 * 24;
export const REFRESH_MAX_AGE = 60 * 60 * 24 * 7;

/** The requests a refresh is attempted for: the BFF and the session check. Never a page
 *  navigation — a page can answer with a redirect, and LAW 2 drops cookies on a 3xx,
 *  which would burn the single-use token. */
export const refreshesOn = (pathname: string): boolean =>
  pathname.startsWith('/api/bff/') || pathname === '/api/auth/me';

/** The account auth-service signed the new tokens for. A refresh can MOVE a session from
 *  a duplicate account to the oldest one (auth.service.ts refreshTokens), so this may
 *  differ from the account the cookies were issued for. */
export interface RotatedUser { id: string; piUsername?: string }
export interface Rotated { token: string; refreshToken: string; user?: RotatedUser }
export type RefreshOutcome = Rotated | 'rejected' | 'unavailable';

/** True when the access token is expired or about to be. A token that does not verify
 *  for any other reason is NOT refreshed here — the route refuses it (P6). */
export async function needsRefresh(
  token: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!token) return true;
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
      currentDate: new Date(nowSeconds * 1000),
    });
    return typeof payload.exp === 'number' && payload.exp - nowSeconds < REFRESH_AHEAD_SECONDS;
  } catch (err) {
    return (err as { code?: string })?.code === 'ERR_JWT_EXPIRED';
  }
}

const inflight = new Map<string, Promise<RefreshOutcome>>();

/** Spends the refresh token at the gateway, once per token however many requests ask. */
export function refreshAtGateway(
  refreshToken: string,
  gateway: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RefreshOutcome> {
  const existing = inflight.get(refreshToken);
  if (existing) return existing;

  const attempt = (async (): Promise<RefreshOutcome> => {
    try {
      const res = await fetchImpl(`${gateway.replace(/\/$/, '')}/api/v1/auth/refresh`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${refreshToken}` },
        cache:   'no-store',
        signal:  AbortSignal.timeout(8000),
      });
      if (res.status === 401 || res.status === 403) return 'rejected';
      if (!res.ok) return 'unavailable';
      const data  = await res.json().catch(() => ({})) as Record<string, any>;
      const token = data.token ?? data.accessToken ?? data.data?.token ?? data.data?.accessToken ?? null;
      if (typeof token !== 'string' || !token) return 'unavailable';
      // Refresh tokens are single-use: a 200 has already spent the old one. An answer
      // without a new one is not a rotation (auth-service always sends both), so it is
      // treated as an outage rather than a success that strands the spent cookie.
      const next = data.refreshToken ?? data.data?.refreshToken ?? null;
      if (typeof next !== 'string' || !next) return 'unavailable';
      const u = (data.user ?? data.data?.user) as Record<string, unknown> | undefined;
      const user: RotatedUser | undefined = u && typeof u.id === 'string' && u.id
        ? { id: u.id, ...(typeof u.piUsername === 'string' ? { piUsername: u.piUsername } : {}) }
        : undefined;
      return user ? { token, refreshToken: next, user } : { token, refreshToken: next };
    } catch {
      return 'unavailable';
    }
  })();

  inflight.set(refreshToken, attempt);
  // Kept for a few seconds so a straggler reuses the result instead of spending the
  // (now rotated) token again.
  attempt.finally(() => { setTimeout(() => inflight.delete(refreshToken), 5000); });
  return attempt;
}

/** For tests only. */
export const _resetInflight = (): void => { inflight.clear(); };

interface CookieWriter {
  set(name: string, value: string, opts: Record<string, unknown>): unknown;
}

/**
 * Writes the rotated cookies with the attributes their creation used (C-123 §2).
 *
 * A session is the token AND `tec_user` + `tec_csrf` (C-123: "refresh renews the token
 * with tec_user + tec_csrf"). Renewing the token alone once left a half session a day
 * later: the name cookie expired while the token lived on, and every screen said "Not
 * signed in". The companions are re-issued exactly as they are — never invented: one
 * that has already lapsed stays lapsed.
 */
export function writeRotated(
  cookies: CookieWriter,
  rotated: Rotated,
  accessDomain: string | undefined,
  read: (name: string) => string | undefined = () => undefined,
): void {
  const base = { secure: true, sameSite: 'none' as const, partitioned: true, path: '/' };
  const session = { ...base, httpOnly: false, domain: accessDomain, maxAge: ACCESS_MAX_AGE };
  cookies.set(ACCESS_COOKIE, rotated.token, session);
  for (const name of ['tec_user', 'tec_csrf'] as const) {
    const raw   = read(name);
    const value = name === 'tec_user' ? userCookieAfter(raw, rotated.user) : raw;
    if (value) cookies.set(name, value, session);
  }
  cookies.set(REFRESH_COOKIE, rotated.refreshToken, { ...base, httpOnly: true, maxAge: REFRESH_MAX_AGE });
}

/**
 * `tec_user` after a rotation. When auth-service moved the session to another account,
 * the cookie's `id` follows it (and `piUsername` when sent), so getUserId() and
 * /api/auth/me read the account the new token is for; every other field is kept. A
 * cookie that has lapsed stays lapsed, and one that does not parse is re-issued as is.
 */
export function userCookieAfter(raw: string | undefined, user: RotatedUser | undefined): string | undefined {
  const value = onceEncoded(raw);
  if (!value || !user) return value;
  try {
    const current = JSON.parse(value) as Record<string, unknown>;
    if (!current || typeof current !== 'object' || current.id === user.id) return value;
    return JSON.stringify({ ...current, id: user.id, ...(user.piUsername ? { piUsername: user.piUsername } : {}) });
  } catch {
    return value;
  }
}

/** `tec_user` as the browser must hold it: JSON, which `cookies.set` encodes once. A copy
 *  written before 2026-10-10 was encoded twice; re-issuing that unchanged would renew a
 *  cookie getStoredUser() cannot read. */
export function onceEncoded(value: string | undefined): string | undefined {
  if (!value || value.startsWith('{')) return value;
  try {
    const decoded = decodeURIComponent(value);
    JSON.parse(decoded);
    return decoded;
  } catch {
    return value;
  }
}

/**
 * A refresh rejection is NEVER grounds to delete the refresh cookie. Refresh tokens are
 * single-use, and the single-flight above only works inside one Edge isolate: two
 * requests can send the same token; one rotates it (its response sets R2), the other
 * gets 401. No age or count proves that a rejected request's cookie is still the
 * browser's newest one (a request can sit in transit after R2 was delivered), and any
 * Max-Age=0 sent for it can wipe R2. So a rejection only leaves a marker: which token,
 * when. A marked token is not sent to the gateway again while the marker lives
 * (REJECTED_MAX_AGE), so a dead token costs at most one gateway call per window. The
 * refresh cookie itself is only replaced by a rotation or a new sign-in, or removed by
 * logout, or ends at its own Max-Age.
 */
export const REJECTED_COOKIE = 'tec_refresh_rejected';
export const REJECTED_MAX_AGE = 60 * 10;

export async function tokenFingerprint(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** True when the marker names this very token (rejected within REJECTED_MAX_AGE). */
export async function isMarkedRejected(marker: string | undefined, refreshToken: string): Promise<boolean> {
  if (!marker) return false;
  const [fp, at] = marker.split('.');
  if (!fp || !Number.isFinite(Number(at))) return false;
  return fp === (await tokenFingerprint(refreshToken));
}

export async function markRejected(
  cookies: CookieWriter, refreshToken: string, nowSeconds = Math.floor(Date.now() / 1000),
): Promise<void> {
  cookies.set(REJECTED_COOKIE, `${await tokenFingerprint(refreshToken)}.${nowSeconds}`, {
    secure: true, sameSite: 'none', partitioned: true, path: '/', httpOnly: true, maxAge: REJECTED_MAX_AGE,
  });
}

export function clearRejected(cookies: CookieWriter): void {
  cookies.set(REJECTED_COOKIE, '', { secure: true, sameSite: 'none', partitioned: true, path: '/', httpOnly: true, maxAge: 0 });
}

/** Drops a refresh token the backend rejected — host-only, exactly as it was created. */
export function dropRefresh(cookies: CookieWriter): void {
  cookies.set(REFRESH_COOKIE, '', { secure: true, sameSite: 'none', partitioned: true, path: '/', httpOnly: true, maxAge: 0 });
}
