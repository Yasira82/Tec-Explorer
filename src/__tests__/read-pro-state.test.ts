/**
 * The one reading of "is this person on Pro here?" (TEC-AUDIT-0044). Every case
 * below is a shape commerce really returns — copied from
 * tec-commerce-service/src/modules/subscription/app-subscription.service.ts
 * getStatus/gift/legacy — wrapped in the envelope its controller sends, plus the
 * flat shape this app's own route answers. A reader tested against a shape nobody
 * sends is how Pro once stayed locked for every paying user (pro-status.ts).
 */
import { describe, it, expect } from 'vitest';
import { readProState, FREE_STATE } from '@/lib/subscription/read-pro-state';

const NOW = Date.parse('2026-11-14T12:00:00Z');
const IN_10_DAYS = '2026-11-24T12:00:00.000Z';
const YESTERDAY  = '2026-11-13T12:00:00.000Z';
const env = (subscription: Record<string, unknown>) => ({ success: true, data: { subscription } });

describe("commerce's real answers", () => {
  it("this app's own live Pro", () => {
    const s = readProState(env({ app: 'dx', plan: 'PRO', status: 'ACTIVE', isActive: true, isExpired: false,
      daysRemaining: 10, current_period_end: IN_10_DAYS, cancelled_at: null }), NOW);
    expect(s).toMatchObject({ pro: true, plan: 'PRO', daysRemaining: 10, legacy: false, gift: false });
  });

  it('the every-app gift: Pro, nothing here to cancel (legacy), and for an admin it can be', () => {
    const gift = { app: 'dx', plan: 'PRO', status: 'ACTIVE', isActive: true, isExpired: false,
      daysRemaining: 10, current_period_end: IN_10_DAYS, cancelled_at: null, gift: true };
    expect(readProState(env({ ...gift, legacy: true }), NOW)).toMatchObject({ pro: true, gift: true, legacy: true });
    expect(readProState(env({ ...gift, legacy: false }), NOW)).toMatchObject({ pro: true, gift: true, legacy: false });
  });

  it('a pre-split Hub Pro still honoured here (legacy)', () => {
    expect(readProState(env({ app: 'dx', plan: 'ENTERPRISE', status: 'ACTIVE', isActive: true, isExpired: false,
      daysRemaining: 3, current_period_end: IN_10_DAYS, cancelled_at: null, legacy: true }), NOW))
      .toMatchObject({ pro: true, plan: 'ENTERPRISE', legacy: true });
  });

  it('cancelled, expired, gift switched off, never bought → FREE', () => {
    for (const sub of [
      { app: 'dx', plan: 'FREE', status: 'CANCELLED', isActive: false, isExpired: false, daysRemaining: null, current_period_end: null, cancelled_at: YESTERDAY },
      { app: 'dx', plan: 'FREE', status: 'EXPIRED', isActive: false, isExpired: true, daysRemaining: 0, current_period_end: YESTERDAY, cancelled_at: null },
      { app: 'dx', plan: 'FREE', status: 'ACTIVE', isActive: false, isExpired: false, daysRemaining: null, current_period_end: null, cancelled_at: null },
    ]) expect(readProState(env(sub), NOW)).toMatchObject({ pro: false, plan: 'FREE', daysRemaining: null });
  });
});

describe('fail closed (P6) — where the hand-written readers disagreed', () => {
  it('a paid plan WITHOUT isActive is not Pro (one reader counted a missing isActive as active)', () => {
    expect(readProState(env({ plan: 'PRO', isExpired: false, current_period_end: IN_10_DAYS }), NOW).pro).toBe(false);
    expect(readProState(env({ plan: 'PRO', isActive: false, current_period_end: IN_10_DAYS }), NOW).pro).toBe(false);
  });

  it('a paid, active plan whose period has ended is not Pro (the other reader never looked)', () => {
    expect(readProState(env({ plan: 'PRO', status: 'ACTIVE', isActive: true, isExpired: false, current_period_end: YESTERDAY }), NOW).pro).toBe(false);
    expect(readProState(env({ plan: 'PRO', status: 'ACTIVE', isActive: true, isExpired: true }), NOW).pro).toBe(false);
  });

  it('`status: ACTIVE` alone grants nothing — commerce says ACTIVE for a never-bought FREE row', () => {
    expect(readProState(env({ plan: 'FREE', status: 'ACTIVE', isActive: false }), NOW).pro).toBe(false);
  });

  it('an unknown plan, an error body, nothing at all → FREE', () => {
    expect(readProState(env({ plan: 'GOLD', isActive: true }), NOW)).toEqual(FREE_STATE);
    for (const junk of [{ error: 'Unauthorized' }, null, undefined, 'x', 42, { data: null }]) {
      expect(readProState(junk, NOW).pro).toBe(false);
    }
  });
});

describe("this app's flat route", () => {
  it("reads the server's verdict, and still refuses an expired or Testnet one", () => {
    expect(readProState({ pro: true, plan: 'PRO', isExpired: false, daysRemaining: 5, currentPeriodEnd: IN_10_DAYS }, NOW))
      .toMatchObject({ pro: true, daysRemaining: 5 });
    expect(readProState({ pro: false, plan: 'FREE', isExpired: false, daysRemaining: null }, NOW).pro).toBe(false);
    expect(readProState({ pro: true, plan: 'PRO', isExpired: true }, NOW).pro).toBe(false);
    expect(readProState({ pro: false, plan: 'FREE', isExpired: false, daysRemaining: null, testnet: true }, NOW))
      .toMatchObject({ pro: false, testnet: true });
  });

  it('days left come from the period end when commerce leaves them out', () => {
    expect(readProState(env({ plan: 'PRO', isActive: true, current_period_end: IN_10_DAYS }), NOW).daysRemaining).toBe(10);
  });
});

describe('missing or malformed expiry data reads FREE (GPT review, Tec-Epic #68)', () => {
  // commerce's getStatus ALWAYS sends `isExpired` (a boolean) and the
  // `current_period_end` key (an ISO date, or null for an open-ended Pro —
  // subscription.service.ts livePaid treats null as live). Anything else is a body
  // nobody sends, so it must not unlock Pro.
  const live = { plan: 'PRO', status: 'ACTIVE', isActive: true, isExpired: false, current_period_end: IN_10_DAYS };
  const without = (k: string) => { const o: Record<string, unknown> = { ...live }; delete o[k]; return o; };

  it('a live Pro with every field is still Pro', () => {
    expect(readProState(env(live), NOW).pro).toBe(true);
  });

  it('an open-ended Pro (end is null, as commerce sends it) is Pro', () => {
    expect(readProState(env({ ...live, current_period_end: null }), NOW).pro).toBe(true);
    expect(readProState({ pro: true, plan: 'PRO', isExpired: false, currentPeriodEnd: null }, NOW).pro).toBe(true);
  });

  it('no isExpired, or one that is not exactly false → FREE', () => {
    expect(readProState(env(without('isExpired')), NOW).pro).toBe(false);
    for (const bad of [null, 'false', 0, undefined]) {
      expect(readProState(env({ ...live, isExpired: bad }), NOW).pro).toBe(false);
    }
  });

  it('no period end key at all → FREE', () => {
    expect(readProState(env(without('current_period_end')), NOW).pro).toBe(false);
    expect(readProState(env({ plan: 'PRO', isActive: true }), NOW).pro).toBe(false);
    expect(readProState({ pro: true, plan: 'PRO', isExpired: false }, NOW).pro).toBe(false);
  });

  it('a period end that is not an ISO string → FREE', () => {
    for (const bad of [Date.parse(IN_10_DAYS), 'soon', '', {}, true]) {
      expect(readProState(env({ ...live, current_period_end: bad }), NOW).pro).toBe(false);
    }
  });

  it('a future date JavaScript can parse but that is not ISO 8601 → FREE (GPT review, #74)', () => {
    for (const bad of ['Dec 31, 2027', 'Fri, 31 Dec 2027 00:00:00 GMT', '2027-12-31', '2027/12/31 10:00', '2027-12-31 10:00:00', '2027-12-31T10:00:00']) {
      expect(new Date(bad).getTime()).toBeGreaterThan(NOW);           // the trap: it parses
      expect(readProState(env({ ...live, current_period_end: bad }), NOW).pro).toBe(false);
      expect(readProState({ pro: true, plan: 'PRO', isExpired: false, currentPeriodEnd: bad }, NOW).pro).toBe(false);
    }
  });

  it('the ISO forms commerce and the route send are read (Z, offset, with or without ms)', () => {
    for (const ok of ['2026-11-24T12:00:00.000Z', '2026-11-24T12:00:00Z', '2026-11-24T14:00:00+02:00', '2028-02-29T10:00:00Z', '2026-12-31T23:59:59.999Z']) {
      expect(readProState(env({ ...live, current_period_end: ok }), NOW).pro).toBe(true);
    }
  });

  it('an ISO-shaped string that is not a real moment → FREE', () => {
    for (const bad of ['2027-13-40T99:99:99Z', '2027-02-30T10:00:00Z', '2027-04-31T10:00:00Z',
      '2027-02-29T10:00:00Z', '2027-06-15T24:00:00Z', '2027-06-15T10:60:00Z', '2027-06-15T10:00:60Z',
      '2027-06-15T10:00:00+24:00', '2027-06-15T10:00:00+02:60']) {
      expect(readProState(env({ ...live, current_period_end: bad }), NOW).pro).toBe(false);
    }
  });
});
