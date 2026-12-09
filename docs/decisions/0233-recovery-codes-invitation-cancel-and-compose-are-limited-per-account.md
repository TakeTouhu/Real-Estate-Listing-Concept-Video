# ADR-0233 — Recovery codes, invitation cancel and compose are limited per account

Status: Accepted (PT-12b1, 2026-12-09). The CTO's decisions for PT-12
to PT-13c of 2026-12-09, call C-8, and the product owner's answer to
Q3 of the same day. A milestone of production readiness, part 2,
approved by the product owner on 2026-11-26. It partly reverses
ADR-0173 Decision 10 for three signed-in actions. PT-12b1 builds the
first; PT-12b1b and PT-12b2 build the other two under this ADR and add
none. No migration; CI still runs 13 checks.

Builds on: ADR-0054 ("MFA recovery" among the areas to rate-limit),
ADR-0065 (MFA and recovery codes), ADR-0169 (count first; a limiter
that fails refuses), ADR-0170 (the settings' form), ADR-0171 Decision 8
(a limiter error is not shown as its text), ADR-0173 (RD-8's limits per
account), ADR-0174 (the origin check) and ADR-0177 (a failure logged by
its code).

## Context

ADR-0173 Decision 10 left three signed-in actions unlimited because
none reserves a Unit, calls a provider or sends an email: replacing the
MFA recovery codes (`POST /api/mfa/recovery-codes`), cancelling an
invitation and composing a storyboard. `TODO.md` ("Open in RD-8")
lists them by name. Each writes rows and audit entries without bound,
and compose becomes a paid moderation call once a vendor is chosen
(T7). The product owner kept RD-8's limits per account only (PO-1,
2026-11-26).

## Decision 1 — The owner's answer of 2026-12-09 (Q3)

On 2026-12-09 at 01:41:52Z the product owner answered card 1 with the
recommended defaults ("全部おすすめで"). For Q3, each value is copied
from a limit already approved or told:

| Action | Default | Copied from | Text | PR |
| --- | --- | --- | --- | --- |
| Replace recovery codes | 5 per 15 minutes | sign-in, `5/900` | "Too many recovery code changes." | PT-12b1 |
| Compose a storyboard | 30 per hour | video start, `30/3600` | "Too many storyboard requests." | PT-12b1b |
| Cancel an invitation | 50 per day | sending one, `50/86400` | "Too many invitation cancellations." | PT-12b2 |

Each text is followed by the existing "Try again in N minutes." (or
hours, Decision 5). Each account has its own count, so a larger team
may do more. Pending invitations never pass an organization's seats,
at most 30 on the largest plan, so 50 cancels a day can withdraw them
all. 5 per 15 minutes does not stop a member replacing codes that have
leaked. The alternatives the owner did not take: compose 300 per hour,
cancel 1,000 per day, no limit on recovery codes.

## Decision 2 — RD-8's kind, exactly (C-8)

- **One policy per action**, never shared with another:
  `mfa-recovery-codes.user`, `storyboard-compose.user`,
  `invitation-cancel.user`. Replacing codes spends no sign-in or wrong
  code attempt; cancelling spends no sending; compose spends no start.
- **Per account**: the signed-in user's id is the subject, on the
  signed-in limiter client (ADR-0173 Decisions 1 and 6).
- **A plain window**: no cooldown; every request that reaches the hit
  counts, a failed one included; nothing gives a hit back (ADR-0173
  Decision 3).
- **No migration**: the counter table's CHECK takes any `a.b` name
  (ADR-0173 Decision 5).

## Decision 3 — Where the hit sits

In the route, after the origin, the session and the request's shape,
before the service (ADR-0173 Decision 4):

| Route | Policy | Hit | PR |
| --- | --- | --- | --- |
| `POST /api/mfa/recovery-codes` | `mfa-recovery-codes.user` | in `mfaRoute`'s handler | b1 |
| `POST .../storyboard` | `storyboard-compose.user` | before the service | b1b |
| invitation cancel | `invitation-cancel.user` | after session, before the service | b2 |

The recovery-codes route reads no body. `mfaRoute` checks the origin,
a full sign-in (not one owing a code or set-up) and the MFA key before
its handler runs, so none of those refusals counts; a signed-in account
without MFA on is counted and then refused by the service, as any
failed request is. The CTO's calls on both are in `TODO.md`, "Open
in PT-12b1".

## Decision 4 — The answers

- **Recovery codes and compose** are JSON routes: 429 through
  `limitJsonRequest`, `Retry-After` in whole seconds,
  `Cache-Control: no-store` and `details.retryAfterSeconds`
  (ADR-0173 Decision 7). The security page's MFA panel already shows a
  refusal's message, so no page changes for b1.
- **Cancel** is a form: a 303 to the members page with a new error code
  `cancel-limited` and `retry=N` in minutes, as sending's refusal is
  answered. Built in PT-12b2.

## Decision 5 — Waits above 120 minutes read in hours

All three actions join ADR-0173 Decision 8's list. At the default,
replacing codes never waits more than 15 minutes; a raised setting may.

## Decision 6 — A limiter that fails refuses, in the route's own words

As ADR-0173 Decision 9: recovery codes and compose answer their own
500 envelope, "Unexpected error", never the limiter's text; cancel
answers the members page's existing `cancel-failed`. Nothing is
replaced, composed or cancelled. The failure is logged once by its
code: for the JSON routes, the request's failure line names the route,
`RateLimiterUnavailable` and the original's filtered code
(ADR-0177); for cancel, a line by its code alone. The recovery-codes
route becomes a seventh caller of `limitJsonRequest`, which ADR-0177
Decision 3 counted as six.

## Decision 7 — The settings

`count/seconds` as ADR-0170 reads them, changeable by setting; infra
sets none, so the defaults run. Each PR adds only its own:

| Setting | Default | PR |
| --- | --- | --- |
| `RATE_LIMIT_MFA_RECOVERY_CODES` | `5/900` | b1 |
| `RATE_LIMIT_STORYBOARD_COMPOSE` | `30/3600` | b1b |
| `RATE_LIMIT_INVITATION_CANCEL` | `50/86400` | b2 |

## Considered and not done

- **Sharing sign-in's or the code step's policy.** A replacement would
  spend a sign-in attempt, and a sign-in a replacement (C-8).
- **A cooldown**, or giving the hit back on success: ADR-0173
  Decision 3.
- **An `OWNER` exemption** from the cancel limit: a new rule, not
  asked for.
- **Limiting `POST /api/mfa/disable`**: ADR-0171 Decision 4 stands.

## Consequences

- Replacing recovery codes past five in 15 minutes waits; codes shown
  earlier keep working. Each refusal logs one `RATE_LIMITED` line by
  action and dimension; refusals are not audited.
- While the limiter cannot answer, no one can replace recovery codes;
  signing in with a recovery code is not affected by this limit.

## Tests

`tests/api/mfa-routes.test.ts`, on the in-memory store: five
replacements pass and the sixth answers 429 with `Retry-After: 900`,
the text and no replacement or audit entry; another account has its
own count; the window's end lets the member through; a sign-in owing a
code or set-up, no sign-in and a missing MFA key are not counted; an
account that never turned MFA on is counted once, on
`mfa-recovery-codes.user`, and refused by the service; a limiter
that fails, with a plain error or an `AppError`, answers the route's
own 500, logged by the route and its code, and the earlier codes still
sign in. `packages/shared/src/env.test.ts`,
`packages/domain/src/rate-limit/policies.test.ts` and
`apps/web/src/lib/rate-limit.test.ts` hold the setting, the policy and
the text. The origin check's test already holds that a cross-site post
counts nothing.
