# API Changes — PT-12b1b

Composing a storyboard is limited per account (ADR-0233). Production
readiness, part 2. **No migration and no dependency; one new optional
setting and one customer-visible text.** ADR-0233, merged in PT-12b1,
records the product owner's answer to Q3 of 2026-12-09; this PR adds no
ADR. Invitation cancel (PT-12b2) is not built here.

## HTTP

| Route | Change |
| --- | --- |
| `POST /api/video-projects/[projectId]/storyboard` | Counted per signed-in account after the origin check, the sign-in and the body (`organizationId`, `minSceneSeconds`, `maxSceneSeconds`), before the service looks up the project or checks `video.generate`. A request past the limit, 30 per hour by default, failed ones included, answers 429 with `Retry-After`, `Cache-Control: no-store` and the error envelope `RATE_LIMITED`, "Too many storyboard requests. Try again in N minutes.", `details.retryAfterSeconds`; the service is not called, so nothing is composed or audited. A limiter error answers the route's own 500, `INTERNAL_ERROR`, "Unexpected error", and composes nothing. |

The wait reads "in N hours." above 120 minutes, rounded up, which the
default never reaches. A cross-site post, no sign-in and a body the
route cannot read are answered before the count and are not counted. A
request the service then refuses is counted, as every RD-8 limit
counts a failed request. Reading a storyboard is not counted. Nothing
gives a hit back. The count is the account's, whichever organization
it names.

## Page

The project page's compose panel shows a 429's own message, which
names the wait, as the review page shows an analysis refusal
(ADR-0173 Decision 7). Before, it showed "The storyboard could not be
composed. Try again." for any status it did not name, which would have
hidden the wait (`TODO.md`, "Open in PT-12b1b", the CTO's call of
2026-12-09).

## Environment

| Setting | Default | Meaning |
| --- | --- | --- |
| `RATE_LIMIT_STORYBOARD_COMPOSE` | `30/3600` | Storyboard compositions per signed-in account, `count/seconds`, checked as the other limits are (ADR-0170); a video start's value, copied |

The browser test refuses it from the shell, as it does every limit.
Infra sets none, so the default runs.

## Internal API

| Change | Where |
| --- | --- |
| `RateLimitedAction` and `AccountAction` gain `STORYBOARD_COMPOSE`; `refusalText` reads its waits above 120 minutes in hours | `apps/web/src/lib/rate-limit.ts` |
| New policy `storyboard-compose.user` | `@app/domain` `rate-limit/policies.ts` |
| New setting in `RATE_LIMIT_SETTINGS`, `RATE_LIMIT_DEFAULTS` and the schema | `@app/shared` `env.ts` |
| `mapComposeError` returns a 429's message | `apps/web/src/lib/project-errors.ts` |
| The compose route becomes an eighth caller of `limitJsonRequest` (ADR-0177 Decision 3, ADR-0233 Decision 6) | `apps/web/src/app/api/video-projects/[projectId]/storyboard/route.ts` |

## Logs

`warn` `{ code: "RATE_LIMITED", action: "STORYBOARD_COMPOSE",
dimension: "user" }` per refusal. A limiter failure is the request's
failure line under `POST /api/video-projects/[projectId]/storyboard`,
with the error name `RateLimiterUnavailable` and the original's
filtered code. Neither names an address, IP, subject, user, project or
prompt. Refusals are not audited.

## Tests and CI

`tests/api/storyboard-routes.test.ts` gains the limit: the default
lets requests through and then refuses with the wait, composing
nothing; another account has its own count; the window's end lets the
member through; reading is not counted; no count before the origin,
the sign-in or the body; a project not found and a member without the
permission counted, on the action's own policy alone; a limiter that
fails closed with the route's own 500, logged by its code.
`tests/api/content-reach-routes.test.ts` runs compose on an in-memory
limiter. The setting, policy and text tests, the compose error
mapper's test and the compose panel's test gain the new entry. No new
CI check.

Migration: none. The counter table's CHECK takes the new policy name.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component), OpenAPI (the
429 is RD-8's shape, stated here), `CHANGELOG.md` (no entry for this
plan's PRs), an ADR (ADR-0233 already decides this limit).
