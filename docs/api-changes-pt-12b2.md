# API Changes — PT-12b2

Cancelling an invitation is limited per account (ADR-0233). Production
readiness, part 2. **No migration and no dependency; one new optional
setting and one customer-visible text.** ADR-0233, merged in PT-12b1,
records the product owner's answer to Q3 of 2026-12-09; this PR adds no
ADR. With it, all three actions ADR-0233 names are limited.

## HTTP

| Route | Change |
| --- | --- |
| `POST /api/organizations/[organizationId]/invitations/[invitationId]/cancel` | Counted per signed-in account after the origin check and the sign-in, before the membership service looks up the invitation or checks `member.manage`. A request past the limit, 50 per day by default, failed ones included, answers 303 to the members page with `?error=cancel-limited&retry=N`, N the whole minutes to wait, rounded up; the service is not called, so nothing is cancelled or audited. A limiter error answers 303 with the members page's existing `?error=cancel-failed`, cancels nothing, and is logged once by its code alone. |

A cross-site post and no sign-in are answered before the count and are
not counted. A request the service then refuses (`gone`,
`may-not-cancel`) is counted, as every RD-8 limit counts a failed
request. Nothing gives a hit back. The count is the account's,
whichever organization it names, and on a policy of its own: cancelling
spends no sending, and sending spends no cancelling.

## Page

The members page shows `cancel-limited` as "Too many invitation
cancellations. Try again in N minutes.", or "in N hours." above 120
minutes, rounded up. An address whose `retry` is missing or not 1 to
99,999 shows "Too many invitation cancellations. Try again later.", as
`limited` does for sending (ADR-0172 Decision 2, through ADR-0173
Decision 7 and ADR-0233 Decision 4). `cancel-failed` keeps its text
and ignores `retry`.

## Environment

| Setting | Default | Meaning |
| --- | --- | --- |
| `RATE_LIMIT_INVITATION_CANCEL` | `50/86400` | Invitation cancellations per signed-in account, `count/seconds`, checked as the other limits are (ADR-0170); sending one's value, copied |

The browser test refuses it from the shell, as it does every limit.
Infra sets none, so the default runs.

## Internal API

| Change | Where |
| --- | --- |
| `RateLimitedAction` and `AccountAction` gain `INVITATION_CANCEL`; `refusalText` reads its waits above 120 minutes in hours | `apps/web/src/lib/rate-limit.ts` |
| New policy `invitation-cancel.user` | `@app/domain` `rate-limit/policies.ts` |
| New setting in `RATE_LIMIT_SETTINGS`, `RATE_LIMIT_DEFAULTS` and the schema | `@app/shared` `env.ts` |
| New `countInvitationCancel`, beside `countInvitation`, which is unchanged; `MEMBERS_ERRORS` gains `cancel-limited`; `membersErrorText` names its wait | `apps/web/src/lib/members.ts` |
| The cancel route counts before `cancelMemberInvitation` | `apps/web/src/app/api/organizations/[organizationId]/invitations/[invitationId]/cancel/route.ts` |

## Logs

`warn` `{ code: "RATE_LIMITED", action: "INVITATION_CANCEL",
dimension: "user" }` per refusal. A limiter failure is one `error`
line, "An invitation cancellation could not be counted", with `code`
alone: the `AppError`'s code, else `UNEXPECTED`. Neither names an
address, IP, subject, user, organization or invitation. Refusals are
not audited.

## Tests and CI

`tests/api/invitation-routes.test.ts` gains the limit: 50 cancellations
a day pass, failed ones counted, and the next answers `cancel-limited`
with `retry=1440`, cancelling and auditing nothing; the wait rounds
up to whole minutes, and the window's end lets the account through
again; sending still
works; no count before the origin or the sign-in; an invitation not
found counted, on the action's own policy alone; another account has
its own count; a limiter that fails answers `cancel-failed`, logged
once by its code, and cancels nothing. The members page's test shows
the refusal with its wait in minutes and hours, the text without one,
and `cancel-failed` ignoring `retry`. The setting, policy and text
tests gain the new entry. No new CI check.

Migration: none. The counter table's CHECK takes the new policy name.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component), OpenAPI (the
route answers a form's 303, stated here), `CHANGELOG.md` (no entry for
this plan's PRs), an ADR (ADR-0233 already decides this limit).
