/**
 * The one way a BFF route calls the API gateway — `fetch` with a deadline
 * (TEC-AUDIT-0033).
 *
 * Before this, 439 of 467 gateway calls across the fleet had none. When the
 * gateway itself was the slow part (the "Backend Offline" freeze, NEW-W) every
 * pending call waited until the platform killed the function, and the screen
 * spun instead of showing "try again". With a deadline the call fails in time,
 * as an error the route's own `catch` already turns into a 5xx.
 *
 * Same signature and result as `fetch`. A caller's own `signal`, if any, still
 * works — whichever fires first aborts. A timeout rejects with a DOMException
 * named `TimeoutError`; `isGatewayTimeout()` tells it apart.
 *
 * The deadline covers the WHOLE call — the headers and the body. `fetch` resolves
 * as soon as the headers arrive; the body is read later, by `res.json()`. The first
 * version cleared its timer at the headers, so a gateway that sent them and then
 * stalled the body hung the route anyway — and every caller reads the body with
 * `.catch(() => ({}))`, so even a late abort there would have looked like an empty
 * success. So the body is read here, inside the deadline: a stall rejects THIS
 * promise, and the route's own `catch` turns it into a 5xx as before. Gateway
 * answers are small JSON; nothing in the fleet streams one.
 */
//
// The deadline sits just PAST the gateway's own: the gateway answers 504 after
// 25 s (main.ts) and its proxy gives up on a service after 15 s, so while the
// gateway is alive its answer always arrives first and nothing it would still
// complete is cut — a payment approve included. This deadline only fires when the
// gateway cannot answer at all. TEC AI's chat waits up to 75 s at the gateway
// (AI_PROXY_TIMEOUT_MS), so an `/ai/` path gets the longer one.
export const GATEWAY_TIMEOUT_MS = 30_000;
export const GATEWAY_AI_TIMEOUT_MS = 90_000;

const deadlineFor = (input: string | URL): number =>
  /\/ai\//.test(String(input)) ? GATEWAY_AI_TIMEOUT_MS : GATEWAY_TIMEOUT_MS;

// Statuses whose Response must have no body (the Response constructor throws otherwise).
const NULL_BODY = new Set([101, 204, 205, 304]);

/**
 * One id per call, from here to the payment audit row (TEC-AUDIT-0064). The gateway keeps an
 * `x-request-id` it is given and passes it on; without one it makes its own, which this side
 * never sees. A caller's own id wins. The shape the caller used for its headers is kept.
 */
function withRequestId(init: RequestInit): { init: RequestInit; requestId: string } {
  const given = new Headers(init.headers).get('x-request-id');
  if (given) return { init, requestId: given };
  const requestId = crypto.randomUUID();
  const h = init.headers;
  const headers: HeadersInit = h instanceof Headers || Array.isArray(h)
    ? [...new Headers(h).entries(), ['x-request-id', requestId]]
    : { ...h, 'x-request-id': requestId };
  return { init: { ...init, headers }, requestId };
}

export async function gatewayFetch(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs: number = deadlineFor(input),
): Promise<Response> {
  // A plain timer (not AbortSignal.timeout) so the deadline is cleared once the
  // call settles and runs on the same clock as everything else, tests included.
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new DOMException(`gateway did not answer in ${timeoutMs} ms`, 'TimeoutError')),
    timeoutMs,
  );
  const { init: sent, requestId } = withRequestId(init);
  const signal = init.signal ? AbortSignal.any([init.signal, deadline.signal]) : deadline.signal;
  try {
    const res = await fetch(input, { ...sent, signal });
    // The id to search the backend logs for. Path only: a query can carry a person's data.
    if (res.status >= 500) console.error('[gateway]', res.status, new URL(String(input), 'http://gw').pathname, requestId);
    // Nothing to read (a 204, or a stand-in without a stream): hand it back as is.
    if (!res.body || NULL_BODY.has(res.status)) return res;
    // Read the body while the deadline still runs (see above), then hand the caller
    // a Response it can read as usual.
    const body = await res.arrayBuffer();
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  } finally {
    clearTimeout(timer);
  }
}

export const isGatewayTimeout = (err: unknown): boolean =>
  err instanceof Error && err.name === 'TimeoutError';
