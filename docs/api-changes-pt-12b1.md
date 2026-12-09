# API Changes — PT-12b1

Replacing recovery codes is limited per account (ADR-0233). Production
readiness, part 2. **No migration and no dependency; one new optional
setting and one customer-visible text.** ADR-0233 records the product
owner's answer to Q3 of 2026-12-09 for all three PT-12b actions;
compose (PT-12b1b) and invitation cancel (PT-12b2) are not built here.

## HTTP

| Route | Change |
| --- | --- |
| `POST /api/mfa/recovery-codes` | Counted per signed-in account after the origin check, the sign-in and the MFA key, before the codes are replaced. The sixth request of one account within 15 minutes, by default, failed ones included, answers 429 with `Retry-After`, `Cache-Control: no-store` and the error envelope `RATE_LIMITED`, "Too many recovery code changes. Try again in N minutes.", `details.retryAfterSeconds`; no code is replaced and no audit entry is written. A limiter error answers the route's own 500, `INTERNAL_ERROR`, "Unexpected error", and replaces nothing. |

The wait reads "in N hours." above 120 minutes, rounded up, which the
default never reaches. A cross-site post, a sign-in that owes a code or
set-up, no sign-in and a missing MFA key are answered before the count
and are not counted. Nothing gives a hit back. The security page's MFA
panel already shows a refusal's message, so no page changes.

## Environment

| Setting | Default | Meaning |
| --- | --- | --- |
| `RATE_LIMIT_MFA_RECOVERY_CODES` | `5/900` | Recovery code replacements per signed-in account, `count/seconds`, checked as the other limits are (ADR-0170); sign-in's value, copied |

The browser test refuses it from the shell, as it does every limit.
Infra sets none, so the default runs.

## Internal API

| Change | Where |
| --- | --- |
| `RateLimitedAction` and `AccountAction` gain `MFA_RECOVERY_CODES`; `refusalText` reads its waits above 120 minutes in hours | `apps/web/src/lib/rate-limit.ts` |
| New policy `mfa-recovery-codes.user` | `@app/domain` `rate-limit/policies.ts` |
| New setting in `RATE_LIMIT_SETTINGS`, `RATE_LIMIT_DEFAULTS` and the schema | `@app/shared` `env.ts` |

## Logs

`warn` `{ code: "RATE_LIMITED", action: "MFA_RECOVERY_CODES",
dimension: "user" }` per refusal. A limiter failure is the request's
failure line under `POST /api/mfa/recovery-codes`, with the error name
`RateLimiterUnavailable` and the original's filtered code. Neither
names an address, IP, subject, user or recovery code. Refusals are not
audited.

## Tests and CI

`tests/api/mfa-routes.test.ts` gains the limit: five pass and the sixth
is refused with the wait, replacing nothing; a count per account; the
window's end; no count before the sign-in or the MFA key; an account
that never turned MFA on counted once, on its own policy, and refused
by the service; a limiter
that fails closed with the route's own 500, logged by its code. The
setting, policy and text tests gain the new entry. No new CI check.

Migration: none. The counter table's CHECK takes the new policy name.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component), OpenAPI (the
429 is RD-8's shape, stated here), `CHANGELOG.md` (no entry for this
plan's PRs).
