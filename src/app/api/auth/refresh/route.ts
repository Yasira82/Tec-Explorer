import { NextRequest, NextResponse } from 'next/server';
import { cookieDomainFor } from '@/lib/cookie-domain';
import {
  REFRESH_COOKIE, REJECTED_COOKIE, refreshAtGateway, writeRotated, isMarkedRejected, markRejected, clearRejected,
} from '@/lib/session-refresh';

// Refreshes the session on request. CSRF enforced in middleware.
//
// It used to send the ACCESS token where auth-service expects the REFRESH token, so it
// never succeeded (TEC-AUDIT-0029). It now spends the HttpOnly refresh cookie through the
// same single-flight helper the middleware uses — one rule, one place (C-123 §4) — and
// renews the access token with tec_user + tec_csrf on THIS response.
// Every refresh rejection carries this code. The browser must NOT sign out on it: the
// rejection can be a lost race with a parallel rotation, and a sign-out response landing
// after the winner's would delete the rotated refresh cookie (#67, GPT round 2 P1).
// Nothing here can prove a token is truly dead, so only an explicit logout clears it.
const REJECTED_BODY = { error: 'Refresh token rejected', code: 'REFRESH_REJECTED' } as const;

export async function POST(req: NextRequest) {
  const refresh = req.cookies.get(REFRESH_COOKIE)?.value;
  const gateway = process.env.API_GATEWAY_URL;
  if (!refresh) return NextResponse.json({ error: 'No refresh token' }, { status: 401 });
  // No gateway configured is an outage, not a refusal: 503, so the browser keeps the session.
  if (!gateway) return NextResponse.json({ error: 'Refresh unavailable' }, { status: 503 });

  // A rejection never deletes the refresh cookie: it can be a lost race with a parallel
  // rotation (see REJECTED_COOKIE in session-refresh.ts). It is marked, not retried.
  const marker = req.cookies.get(REJECTED_COOKIE)?.value;
  if (await isMarkedRejected(marker, refresh)) {
    return NextResponse.json(REJECTED_BODY, { status: 401 });
  }
  const out = await refreshAtGateway(refresh, gateway);
  if (out === 'rejected') {
    const res = NextResponse.json(REJECTED_BODY, { status: 401 });
    await markRejected(res.cookies, refresh);
    return res;
  }
  if (out === 'unavailable') return NextResponse.json({ error: 'Refresh unavailable' }, { status: 503 });

  const res = NextResponse.json({ token: out.token }, { status: 200 });
  const domain = cookieDomainFor(
    req.nextUrl.hostname,
    process.env.COOKIE_DOMAIN ?? process.env.NEXT_PUBLIC_SSO_DOMAIN ?? undefined,
  );
  writeRotated(res.cookies, out, domain, (name) => req.cookies.get(name)?.value);
  if (marker) clearRejected(res.cookies);
  return res;
}
