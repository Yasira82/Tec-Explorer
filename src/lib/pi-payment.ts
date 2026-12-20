// Canonical Pi payment client for a TEC app (ADR-007 dual-mode, ADR-009 contract).
//
// Usage in a buy handler — ALWAYS keep the ADR-007 hub-navigation guard:
//
//   const isHubNavigation = () =>
//     document.referrer.toLowerCase().includes('hub.tecosystem.app');
//
//   if (isHubNavigation() || !(window as any).Pi || !piReady) {
//     redirectToHubPayment(...);   // Mode 1: Hub modal
//     return;
//   }
//   const internalId = await createPaymentRecord(amount, itemId, memo);   // Mode 2
//   if (!internalId) return;
//   const result = await createU2APayment(amount, memo, { item_id: itemId }, internalId);

const getCsrfToken = (): string =>
  typeof document === 'undefined' ? '' :
  document.cookie.match(/(?:^|;\s*)tec_csrf=([^;]*)/)?.[1] ?? '';

const getToken = (): string | null =>
  typeof document === 'undefined' ? null :
  document.cookie.match(/(?:^|;\s*)tec_access_token=([^;]*)/)?.[1] ?? null;

export interface PaymentResult {
  status:     'completed' | 'cancelled' | 'error';
  success:    boolean;
  paymentId?: string;
  txid?:      string;
  message?:   string;
}

// TODO(new app): set your app slug.
const APP_SOURCE = 'explorer';

import { hubPaymentOrigin, isHubReferrer } from '@/lib/pi-network';
import { piSession } from '@/lib/pi/pi-session';
import { PiRuntime } from '@/lib/pi/PiRuntime';

// Resolve the Hub URL defensively (template fix, propagated 2026-11-11): a misconfigured
// env — the literal placeholder `C_HUB_URL`, or an empty string — must NEVER become the
// redirect target; it produced `C_HUB_URL/hub` → 404 (the July 2026 System incident).
const HUB_FALLBACK = 'https://hub.tecosystem.app';
const HUB_URL = (() => {
  const raw = process.env.NEXT_PUBLIC_HUB_URL;
  return raw && /^https?:\/\//i.test(raw) ? raw.replace(/\/+$/, '') : HUB_FALLBACK;
})();

/**
 * ADR-007: true when the user arrived FROM the Hub (Pi session is foreign).
 * Two signals (C-12 §3): the sessionStorage flag persisted by the SSO landing
 * page (the C-123 LAW-2 landing erases the hub referrer via location.replace),
 * with document.referrer as fallback for direct hub→app hops.
 *
 * The referrer test covers BOTH Hub hosts (`isHubReferrer`). It used to name
 * only the Mainnet Hub, so a hop from the Testnet Hub read as standalone and
 * this app called Pi.authenticate() inside a session the Hub owns — which never
 * answers, and shows up only as the 90s payment timeout with the Pi wallet
 * never opening. See pi-network.ts for the full note.
 */
export const isHubNavigation = (): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    if (window.sessionStorage.getItem('__tec_hub_entry') === '1') return true;
  } catch { /* storage unavailable — fall back to referrer */ }
  return isHubReferrer(document.referrer);
};

/** Mode 1 — hand the payment off to the Hub modal. `/hub?pay=1` is LOCKED (C-76/ADR-007). */
export const redirectToHubPayment = (params: {
  amount: number; itemId: string; memo?: string;
}): void => {
  if (typeof window === 'undefined') return;
  const q = new URLSearchParams({
    pay:    '1',
    source: APP_SOURCE,
    amount: String(params.amount),
    // `product_id` is the name the Hub's Mode-1 contract reads (tec-app #257); `item` stays.
    product_id: params.itemId,
    item:   params.itemId,
    // Where the Hub sends the user back — on Cancel AND on success. Omitting it
    // left the Hub defaulting to its OWN /hub, so cancelling a payment that
    // started here dropped the user on the Hub: they never left this app in
    // their mind, and the app never learned the outcome (`/app` is where
    // ?payment_status is read). Always say where home is.
    return_url: `${window.location.origin}/app`,
    ...(params.memo ? { memo: params.memo } : {}),
  });
  window.location.href = `${hubPaymentOrigin(HUB_URL)}/hub?${q.toString()}`;
};

/** Step 1 — create the payment record in tec-payment-service; returns internal id. */
export const createPaymentRecord = async (
  amount: number, itemId: string, memo: string,
): Promise<string | null> => {
  try {
    const token = getToken();
    if (!token) return null;
    const res = await fetch('/api/bff/payment/create', {
      method: 'POST', credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'x-csrf-token': getCsrfToken(),
        Authorization:  `Bearer ${token}`,
      },
      body: JSON.stringify({ amount, memo, metadata: { source: APP_SOURCE, item_id: itemId } }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.data?.payment?.id ?? data?.data?.id ?? data?.id ?? null;
  } catch { return null; }
};

/**
 * Did this tab arrive through a signed handoff — the Hub grid, the campaign,
 * the Quest? The SSO landing records it (sso-callback). Such a tab is the app's
 * own Pi session (a new tab, no referrer), but Pi Browser does not answer the
 * handshake nobody tapped for there: every grid-opened app timed out at Pro,
 * and the same app opened from Pi's own list paid at once (owner, 2026-10-02).
 */
export const enteredByHandoff = (): boolean => {
  if (typeof window === 'undefined') return false;
  try { return window.sessionStorage.getItem('__tec_handoff_entry') === '1'; }
  catch { return false; }
};

/** Step 2 — run the Pi User-to-App payment (Mode 2 / standalone in Pi Browser). */
export const createU2APayment = async (
  amount: number, memo: string, metadata: Record<string, unknown>, internalId: string,
): Promise<PaymentResult> => {
  return new Promise(async (resolve) => {
    if (!PiRuntime.isAvailable()) { resolve({ status: 'error', success: false, message: 'Pi SDK not ready' }); return; }
    if ((window as any).__TEC_PI_FOREIGN_SESSION) { resolve({ status: 'error', success: false, message: 'foreign_session' }); return; }

    let settled = false;
    const done = (result: PaymentResult) => { if (settled) return; settled = true; clearTimeout(timer); resolve(result); };
    const timer = setTimeout(() => done({ status: 'error', success: false, message: PI_WALLET_DID_NOT_OPEN }), 90_000);

    const token = getToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'x-csrf-token': getCsrfToken() };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    // The handshake normally already happened at page load (PiWarmup), so this
    // resolves immediately and the tap goes straight to createPayment. It is a
    // gate, not a second call: if a warm-up is still running this JOINS it —
    // two concurrent Pi.authenticate calls are what Pi Browser answers neither
    // of. See lib/pi/pi-session.ts.
    // In a tab opened through a signed handoff (enteredByHandoff) Pi Browser
    // does not answer the load-time warm-up, and a tap that joined it hung to
    // the 90 s timeout — there the tap starts its own handshake.
    if (!(await piSession.ensureAuth({ fresh: enteredByHandoff() }))) {
      done({ status: 'error', success: false, message: 'Pi auth failed — please try again.' });
      return;
    }

    try {
      PiRuntime.createPayment(
        { amount, memo, metadata: { ...metadata, internalId } },
        {
          onReadyForServerApproval: async (piPaymentId: string) => {
            try {
              const res = await fetch('/api/bff/payment/approve', {
                method: 'POST', credentials: 'include', headers,
                // Pi's token from this app's handshake lets the payment service check
                // that the Pioneer paying is the signed-in account (Tec-core-backend #589).
                body: JSON.stringify({
                  payment_id: internalId, pi_payment_id: piPaymentId,
                  ...(piSession.accessToken ? { pi_access_token: piSession.accessToken } : {}),
                }),
              });
              if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                done({ status: 'error', success: false, message: (err as Record<string, unknown>)?.error as string ?? 'Approve failed' });
              }
            } catch (err) { done({ status: 'error', success: false, message: String(err) }); }
          },
          onReadyForServerCompletion: async (piPaymentId: string, txid: string) => {
            try {
              const res  = await fetch('/api/bff/payment/complete', {
                method: 'POST', credentials: 'include', headers,
                body: JSON.stringify({ payment_id: internalId, transaction_id: txid, pi_payment_id: piPaymentId }),
              });
              const data = await res.json().catch(() => ({}));
              done(res.ok
                ? { status: 'completed', success: true, paymentId: internalId, txid }
                : { status: 'error', success: false, message: (data as Record<string, unknown>)?.error as string ?? 'Complete failed' });
            } catch (err) { done({ status: 'error', success: false, message: String(err) }); }
          },
          onCancel: () => done({ status: 'cancelled', success: false }),
          // The SDK is not guaranteed to hand back a real Error — reading
          // `.message` off `undefined` would throw INSIDE the callback, where
          // nothing catches it, and the payment would hang to the timeout with
          // no message at all.
          onError:  (err?: unknown) => done({
            status: 'error', success: false,
            message: err instanceof Error ? err.message : (err ? String(err) : 'Pi reported an error with no detail.'),
          }),
        },
      );
    } catch (err) {
      done({ status: 'error', success: false, message: err instanceof Error ? err.message : 'Pi payment error — please try again.' });
    }
  });
};

/**
 * Shown when Pi never opened the wallet. After several Pi apps in one Pi
 * Browser session Pi stops answering until the browser restarts (owner,
 * 10 Nov 2026) — this names the one fix a person can do.
 */
export const PI_WALLET_DID_NOT_OPEN =
  'The Pi wallet did not open. Close Pi Browser completely, open it again, and try once more.';
