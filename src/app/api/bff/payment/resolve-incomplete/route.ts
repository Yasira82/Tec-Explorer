import { NextRequest, NextResponse } from 'next/server';
import { gatewayFetch } from '@/lib/gateway-fetch';
import { cookieDomainFor } from '@/lib/cookie-domain';
import {
  ACCESS_COOKIE, REFRESH_COOKIE, REJECTED_COOKIE, refreshAtGateway, writeRotated, isMarkedRejected, markRejected,
  type RefreshOutcome,
} from '@/lib/session-refresh';

// Resolves an incomplete Pi payment (Pi SDK onIncompletePaymentFound).
// CSRF enforced ONCE in middleware. Auto-refreshes an expired access token so
// a stuck "Pending Payment Found" can always clear.
const GW = process.env.API_GATEWAY_URL ?? '';

const resolve = (token: string, pi_payment_id: string) =>
  gatewayFetch(`${GW}/api/payment/resolve-incomplete?pi_payment_id=${encodeURIComponent(pi_payment_id)}`, {
    method:  'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization:  `Bearer ${token}`,
      ...(process.env.INTERNAL_SECRET && { 'x-internal-key': process.env.INTERNAL_SECRET }),
    },
    body: JSON.stringify({ pi_payment_id }),
  });

export async function POST(req: NextRequest) {
  if (!GW) return NextResponse.json({ error: 'Service unavailable' }, { status: 503 });

  let token = req.cookies.get(ACCESS_COOKIE)?.value;
  if (!token) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const body          = await req.json().catch(() => ({}));
  const pi_payment_id = body?.pi_payment_id as string | undefined;
  if (!pi_payment_id) return NextResponse.json({ error: 'pi_payment_id required' }, { status: 400 });

  let res = await resolve(token, pi_payment_id);

  // A 401 here means the access token was refused although the middleware did not renew
  // it (e.g. revoked). Renew once with the SAME helper the middleware uses: Bearer
  // refresh token (auth-service reads only Authorization), single-flight per token, and
  // the rotated cookies written back on this response — a refresh token is single-use,
  // so spending it without storing the new one would leave the browser a dead token.
  // A rejection never deletes the refresh cookie (lost race, see REJECTED_COOKIE).
  let rotated: Exclude<RefreshOutcome, 'rejected' | 'unavailable'> | null = null;
  let rejected = false;
  if (res.status === 401) {
    const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
    const marked = await isMarkedRejected(req.cookies.get(REJECTED_COOKIE)?.value, refreshToken ?? '');
    if (refreshToken && !marked) {
      const out = await refreshAtGateway(refreshToken, GW);
      if (out === 'rejected') rejected = true;
      else if (out !== 'unavailable') {
        rotated = out;
        token = out.token;
        res = await resolve(token, pi_payment_id);
      }
    }
  }

  const data     = await res.json().catch(() => ({}));
  const response = NextResponse.json(data, { status: res.status });

  if (rotated) {
    const domain = cookieDomainFor(
      req.nextUrl.hostname,
      process.env.COOKIE_DOMAIN ?? process.env.NEXT_PUBLIC_SSO_DOMAIN ?? undefined,
    );
    writeRotated(response.cookies, rotated, domain, (name) => req.cookies.get(name)?.value);
  } else if (rejected) {
    await markRejected(response.cookies, req.cookies.get(REFRESH_COOKIE)?.value ?? '');
  }
  return response;
}
