// ─────────────────────────────────────────────────────────────────────────────
// ONE reading of "is this person on Pro here?" — for the server resolver AND for
// every screen. Pure (no fetch, no server import), so a Pro card, the settings
// page and the cancel button read the answer the same way the server does.
//
// Before this (TEC-AUDIT-0044, 14 Nov 2026) each app parsed the answer by hand,
// in two different ways: the settings page ignored expiry, the Pro card counted
// a missing `isActive` as active. They agreed only because commerce always sends
// `plan: 'FREE'` when there is nothing to show — a change there would have made
// two screens of one app disagree about whether someone paid.
//
// Two shapes reach a reader:
//   commerce's envelope  { success, data: { subscription: { plan, isActive,
//                          isExpired, current_period_end, daysRemaining, … } } }
//   this app's route     { pro, plan, isExpired, daysRemaining, … }   (flat)
// The rule is commerce's, read FAIL-CLOSED (P6): Pro only when the plan is paid,
// `isActive` is exactly true, `isExpired` is exactly false, and its period end is
// present and not past (null = open-ended). Anything missing, unknown or
// malformed reads FREE.
// ─────────────────────────────────────────────────────────────────────────────

export interface ProState {
  pro:              boolean;           // live entitlement (paid + active + not expired)
  plan:             string;            // 'FREE' | 'PRO' | 'ENTERPRISE'
  isExpired:        boolean;
  daysRemaining:    number | null;     // whole days left in the period, if any
  currentPeriodEnd: string | null;     // ISO, if any
  /**
   * True when this Pro is NOT this app's own purchase — the Founding gift that
   * covers every app, or a Pro bought before the per-app split. There is nothing
   * here to cancel, so <CancelProButton /> hides. Passed through as commerce says it.
   */
  legacy:           boolean;
  /** True for the every-app gift (the Founding Pioneers' Pro) — a card can say so. */
  gift:             boolean;
  /** True on a Testnet host: nothing is granted there, so nothing is shown. */
  testnet:          boolean;
}

export const FREE_STATE: ProState = {
  pro: false, plan: 'FREE', isExpired: false, daysRemaining: null,
  currentPeriodEnd: null, legacy: false, gift: false, testnet: false,
};

const DAY_MS = 86_400_000;
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Epoch ms of an ISO 8601 instant, or NaN. The shape alone is not enough: `new Date()`
 * rolls an impossible day over ('2027-02-30' becomes 2 March) and takes 24:00, so the
 * date and the hour are checked against the calendar first (GPT review round 2, #74).
 */
function isoInstantMs(raw: string): number {
  const m = ISO_INSTANT.exec(raw);
  if (!m) return NaN;
  const n = (i: number): number => Number(m[i] ?? 0);
  const y = n(1), mo = n(2), d = n(3), h = n(4);
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  // Date itself rejects month 0/13, day 0/32, minute or second 60 and a bad offset;
  // it rolls day 29-31 past the month's end over and takes hour 24, so those two are checked.
  const valid = d <= daysInMonth && h <= 23;
  return valid ? new Date(raw).getTime() : NaN;
}

export function readProState(body: unknown, now: number = Date.now()): ProState {
  if (!body || typeof body !== 'object') return FREE_STATE;
  const root = ((body as Record<string, unknown>).data ?? body) as Record<string, unknown>;
  const s    = ((root && typeof root === 'object' ? (root.subscription ?? root) : null) ?? {}) as Record<string, unknown>;
  if (typeof s !== 'object') return FREE_STATE;

  const plan      = String(s.plan ?? s.tier ?? 'FREE').toUpperCase();
  const paid      = plan === 'PRO' || plan === 'ENTERPRISE';
  const isExpired = s.isExpired === true;
  // Live only on an explicit `isExpired: false`: commerce always sends the boolean,
  // so a missing or non-boolean one is a body nobody sends (GPT review, Tec-Epic #68).
  const notExpired = s.isExpired === false;
  const testnet   = s.testnet === true;
  // The period end must be PRESENT. `null` is commerce's open-ended Pro (livePaid in
  // subscription.service.ts treats it as live); an ISO string is checked against now;
  // a missing key, a number or a malformed string reads FREE.
  const endKey    = (['current_period_end', 'currentPeriodEnd', 'expires_at'] as const).find((k) => k in s);
  const endRaw    = endKey ? s[endKey] : undefined;
  // Only ISO 8601 with a time and a zone, as commerce's JSON dates and this app's
  // route send it. `new Date()` also accepts legacy forms ('Dec 31, 2027') and
  // zone-less local times; those read FREE (GPT review, tec-template-base #74).
  const endMs     = typeof endRaw === 'string' ? isoInstantMs(endRaw) : NaN;
  const endLive   = endKey !== undefined
    && (endRaw === null || (Number.isFinite(endMs) && endMs > now));

  // The flat shape carries the server's own verdict in `pro`; the envelope carries
  // commerce's `isActive`. Either must be exactly true — never inferred from the plan.
  const asserted  = typeof s.pro === 'boolean' ? s.pro === true : s.isActive === true;
  const pro       = paid && asserted && notExpired && endLive && !testnet;

  const days = typeof s.daysRemaining === 'number'
    ? s.daysRemaining
    : Number.isFinite(endMs) ? Math.max(0, Math.ceil((endMs - now) / DAY_MS)) : null;

  return {
    pro,
    plan:             paid ? plan : 'FREE',
    isExpired,
    daysRemaining:    paid ? days : null,
    currentPeriodEnd: typeof endRaw === 'string' ? endRaw : null,
    legacy:           s.legacy === true,
    gift:             s.gift === true,
    testnet,
  };
}
