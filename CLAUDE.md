# TEC Explorer — Claude Code Instructions

> ⚡ **SESSION START:** اقرأ `knowledge-base/C-02___CURRENT_STATE_.md` + **app charter
> `knowledge-base/C-108___EXPLORER_INSTITUTIONAL_CHARTER.md`** من `yasira82/tec-knowledge-base` (branch: `main`).

## What This App Is

**Economic Discovery Infrastructure** for the TEC Federated Platform (C-108). Explorer
makes the Pi economy discoverable — surfacing **Pi-accepting businesses, services, and
opportunities** by location, intent, and relationship context. It answers:

```
"Who near me accepts Pi — and can I trust them?"
```

Explorer bridges supply and demand: discovery → transaction → trust signal →
relationship → retention. It is the merchant-acquisition + real-world bridge for Pi.

Built from `tec-template-base` (Next.js 15 frontend).

**Current Phase: Explorer V1 — the real index is LIVE.** The directory is not a sample:
listings are created, edited and deleted by their owners and stored in the **explorer
module of `tec-identity-service`** (`@Controller('identity/explorer')`), reached only
through `src/lib/explorer/server.ts` → the gateway. Shipped and in production:

- **search** in the database, with an Arabic normalizer applied to the stored text at
  write time and the query at read time (ة/ه · أ/ا · ى/ي · tatweel · Arabic-Indic
  digits · the definite article) — the same function on both sides, which is the whole
  trick;
- **ranking** trust-first: verified → featured → name. Featured sits BELOW verification
  on purpose — visibility is purchasable, trust is not (C-108 §7);
- **self-listing** (owner derived from the session JWT server-side, never the body — P6;
  capped at 5 per owner), **reviews**, **reports**, shop **photos**, and map coordinates;
- **Explorer Business Pro** → `featured`, re-synced to the owner's LIVE commerce
  subscription on every visit, so a lapsed Pro clears itself (P5 — Explorer never stores
  subscription truth);
- a **Zone** verification seam: `zone.badge.issued.v1` / `.revoked.v1` flip a listing's
  badge. **Not KYC** — KYC verifies a person, a listing is an entity (C-120 §3).

> When the backend is unreachable the BFF returns `source:'unavailable'` with **no
> results** and the screen says so. It never falls back to a fixture — a fabricated
> directory is worse than an empty one (C-135 §4).

Deployed (Mainnet) · Pi App ID registered · env set · payment live.

**Still to build:** ranking signals from Analytics (popularity/trend beyond the current
consumer), and Connection trust scores refining the order (C-108 §10).

---

## Pi App Identity

| Field | Value |
|-------|-------|
| **App** | TEC Explorer |
| **Domain** | `https://explorer.tecosystem.app` |
| **Pi App ID** | ✅ Registered (Mainnet) · Vercel `NEXT_PUBLIC_PI_APP_ID` |
| **APP_SOURCE slug** | `explorer` (payment-service resolves `PI_API_KEY_EXPLORER`) |
| **PI_SANDBOX** | `false` (Mainnet) |

---

## Explorer-Specific Rules (C-108)

### The discovery boundary — Explorer indexes + ranks; it does NOT own truth
Explorer **OWNS**: the business listing index, location-aware search + ranking,
category browsing, trust-weighted discovery, and opportunity listings. Explorer does
**NOT OWN**:
- **Business verification** → `tec-kyc-service` (Explorer presents the "Verified" badge, never mints it).
- **Trust scores** → Connection (C-107) — Explorer *ranks with* trust, never *computes* it.
- **Payments** → `tec-payment-service` — the user transacts AT the business, never inside Explorer (§4).
- **Business content truth** → the business self-declares; Explorer indexes public info only.

### Location privacy (C-108 §6)
Location is used for **search only — never stored**. Explicit consent before accessing
device location; manual city/area search is the fallback. No personal user data or
search history stored; analytics are anonymized aggregate only.

### Listing integrity
Self-declaration requires `tec_user` auth. "Verified Business" requires KYC. Public
business info only. Fail closed (P6): identity from the session cookie, never the body.

**Reference of record:** `yasira82/tec-knowledge-base` —
`C-108___EXPLORER_INSTITUTIONAL_CHARTER.md` (charter) + `C-12_Dual_Mode_Payment.md`
(payment anti-regression) + `C-123` (session/cookies) + `C-107` (Connection trust).

---

## Stack

- Next.js 15 App Router + TypeScript strict · React 18
- `@yasser172/tec-ui` (design system) · `@yasser172/tec-auth` · `@yasser172/tec-sdk`
- Vitest (unit) + Playwright (e2e) · Deployment: Vercel

---

## Architecture Rules (non-negotiable)

### CSRF — middleware ONLY (P2 single source of truth)
CSRF is enforced in **`middleware.ts`** and **nowhere else**: a request is trusted
if the double-submit token matches **OR** it is first-party (Origin host === Host /
`*.tecosystem.app`).
- ❌ **NEVER** add a CSRF check inside a route handler (`csrfCookie !== csrfHeader`
  → 403). It 403's legit Mode-2 payments in Pi Browser (drops `sameSite=None`
  cookies). The CI `payment-policy` job fails the build if you do. (KB C-12 §11)
- ✅ A route may *forward* `x-csrf-token` to a downstream call; it must never *validate* it.

### ADR-007 — Dual-mode payment (Pi foreign session)
Every buy handler MUST guard before touching `window.Pi`:
```typescript
const isHubNavigation = () =>
  document.referrer.toLowerCase().includes('hub.tecosystem.app');
if (isHubNavigation() || !(window as any).Pi || !piReady) {
  redirectToHubPayment(...);   // Mode 1: Hub modal → /hub?pay=1&...
  return;
}
// Mode 2: standalone — createPaymentRecord() then createU2APayment() (src/lib/pi-payment.ts)
```

### ADR-009 — Unified payment contract
`amount` is a **number**; gateway path is **`/api/payment/*`** (singular); the only
inter-service header is **`x-internal-key`** + `INTERNAL_SECRET`. Don't re-declare
payment Zod locally — shapes live in `@yasser172/tec-sdk`.

### Two-SDK boundary
```
Client components → src/lib-client/*  (browser state, Pi hooks)
API routes (BFF)  → @yasser172/tec-sdk via /api/bff/*  (server-only)
```

### Auth / cookies (LOCKED)
SSO via Hub cookies `tec_access_token`, `tec_csrf`, `tec_user`. Never localStorage.
Identity is derived from the `tec_user` cookie server-side — **never from the request body**.

---

## What's included

```
middleware.ts                              CSRF (double-submit OR Origin) + page guard
src/app/api/auth/sso-callback/route.ts     Hub SSO landing (open-redirect-safe)
src/app/api/auth/refresh/route.ts          token refresh
src/app/api/bff/payment/{create,approve,complete,resolve-incomplete}/route.ts
src/app/api/bff/items/route.ts             example domain route (copy this pattern)
src/app/api/health/route.ts                health endpoint (C-92/C-96) — fail-safe, public, never 500s
src/lib/pi-payment.ts                      createPaymentRecord + createU2APayment
src/lib/pi/PiRuntime.ts                    PAL — single choke-point for window.Pi.* (R1)
src/lib/pi/PiCircuitBreaker.ts             CLOSED→OPEN→HALF_OPEN (3 fails → 60s)
src/lib/flags.ts                           feature flags (NEXT_PUBLIC_FLAG_*) + useFlag
src/lib/observability/logger.ts            structured JSON logger (log.info/warn/error) — no silent failures (C-96)
src/lib/observability/reportError.ts       Sentry-ready error reporter (single swap-point)
src/app/privacy/page.tsx · terms/page.tsx  Pi Portal legal pages
src/styles/tec-design-tokens.css           import in app/layout.tsx
.github/workflows/ci.yml                   payment-policy + CSRF guard + lint/typecheck/test/build
```

**v2 (production-ready by default):** every new app ships
- `/api/health` — uniform C-92 signal (platform health runtime + observability scrape + SLO/runtime-evidence loop);
- structured `log` + `reportError` — use `log.error`/`reportError` in catch blocks (a silent error handler is an invisible failure, C-96; `reportError` is the one place to wire Sentry per app);
- `PiRuntime` (PAL) + `PiCircuitBreaker` — never call `window.Pi.*` directly; go through PiRuntime so an SDK change is a one-file fix (R1) and flapping is contained;
- `flags.ts` — feature flags from day one (`NEXT_PUBLIC_FLAG_<NAME>`);
- coverage gate — `npm run test:coverage` (add devDep `@vitest/coverage-v8`; 60% floor, raise as the app grows).

---

## Working with the reviewer (GPT) — every PR

GPT reviews as comments on the PR itself. A new session knows only this file, so the
steps live here. **The authority is `tec-knowledge-base` `governance/REVIEW_PROTOCOL.md`
§10**; this is its working copy. `template-sync.json` checks that every app carries it.

1. **Request.** Open the PR as a **Draft** (never merged in that state). Add the label
   `needs-gpt-review` (create it if missing). Post one comment, exactly:
   ```
   ## Review request
   Round: 1/2
   Head SHA: <the full SHA>
   Scope: git diff <base>...<sha>
   Files: <the files>
   Evidence: <checks run and their results, and the mutation check>
   Untested: <what was not tested>
   Acceptance criteria: <the conditions>
   ```
   End every comment you post with:
   ```
   ---
   _Generated by [Claude Code](https://claude.ai/code)_
   ```
2. **Wait.** `subscribe_pr_activity` on the PR, then end the turn. No polling, no sleep. The
   review arrives as a comment from the owner's account that starts with `## GPT review`.
3. **Answer.** Each finding is a claim to verify, not an order. Check that it covers the
   same SHA and files. Reproduce it (run, grep, test). Answer on the PR, finding by
   finding, with the evidence: ✅ correct · ⚠️ partly · ❌ wrong · ❓ could not verify.
   Check its severity too, with §4's categories unchanged: **P0** blocks the merge
   (security, privacy, data loss, a broken invariant; lost money or a wrong payment state is
   one) · **P1** must be fixed or accepted by the owner (wrong behaviour a user sees; an
   outage, unless it is also P0) · **P2** an improvement. Do not agree because GPT is
   confident; do not disagree to look independent.
4. **Rounds.** A fix round only for a P0/P1, or a P2 that blocks acceptance; other P2s go
   to the backlog. After a fix: push, then a new `## Review request` with `Round: 2/2` and
   the new SHA. Two rounds at most; then the owner decides.
5. **Merge** only on the owner's explicit word. Then: mark Ready, squash-merge pinned to
   the reviewed SHA (`PUT …/pulls/{n}/merge` with `sha=`), remove the label, unsubscribe.
6. **Checks.** GitHub Actions is stopped (billing): run the tests, type-check and lint
   locally and write the results under Evidence. Say plainly: local ≠ CI ≠ production.
7. **Replies to the owner:** Egyptian Arabic, short, tables.

---

## New app setup checklist

```
□ package.json: set "name"
□ middleware.ts: adjust PROTECTED_ROUTES
□ sso-callback/route.ts: set ALLOWED_AUDIENCES + DEFAULT_REDIRECT to your domain
□ src/lib/pi-payment.ts + payment/create: set APP_SOURCE slug
□ privacy/page.tsx + terms/page.tsx: set APP / DOMAIN / governing law / contacts
□ Add ADR-007 isHubNavigation() guard to every buy handler
□ .env: API_GATEWAY_URL · INTERNAL_SECRET · SSO_SECRET · NEXT_PUBLIC_PI_APP_ID · PI_SANDBOX=false (prod)
□ Pi Developer Portal: register domain + App ID; set /privacy + /terms URLs
□ Verify a real Pi payment Mode 1 (via Hub) AND Mode 2 (standalone)
```

---

## What NOT To Do

- Do NOT validate CSRF in a route handler — middleware only (CI blocks it)
- Do NOT send `amount` as a string, or use `/payments` / `x-service-secret`
- Do NOT skip the ADR-007 `isHubNavigation()` guard before `window.Pi`
- Do NOT store tokens in localStorage; do NOT derive identity from the body
- Do NOT add `NEXT_PUBLIC_*` for internal service URLs or `INTERNAL_SECRET`
- Do NOT use an open `redirect` param without the same-origin guard (open redirect)

---

## Commit Convention

```
feat(scope):  new feature      fix(payment): payment flow fix (test carefully)
fix(scope):   bug fix          chore(scope): build/config
```

---

## Skills

Available via plugin — invoke automatically when the situation matches:

| Situation | Skill |
|-----------|-------|
| Writing new feature or fixing a bug → use TDD | `/tdd` |
| Bug, regression, or unexpected behavior | `/diagnose` |
| Writing or modifying tests | `/test-guard` |
| Writing or modifying BFF routes, payment handlers, or API contracts | `/clean-code-guard` |
| Updating docs, CLAUDE.md, or knowledge-base entries | `/docs-guard` |
| Planning a new feature or architectural decision | `/grill-with-docs` |
| Breaking down a roadmap item into GitHub Issues | `/to-issues` |
| Session is getting long or context is filling up | `/handoff` |
| Adding pre-commit hooks to this repo | `/setup-pre-commit` |
