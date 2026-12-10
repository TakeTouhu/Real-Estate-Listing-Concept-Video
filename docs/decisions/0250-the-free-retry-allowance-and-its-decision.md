# ADR-0250 — The free-retry allowance and its decision

Status: Accepted (PT-21a1, 2026-12-10). The CTO's decisions for PT-20
and PT-21 of 2026-12-10, calls C-17 to C-19, C-22, C-23 and C-25 with
findings F4, F12, F20 and S1, S3 and S9, which win over the plan's
sections 4.3 to 4.5. A milestone of production readiness, part 2,
approved by the product owner on 2026-11-26. No migration, setting,
dependency or customer-visible text; CI still runs 13 checks.

Builds on: ADR-0052 Decision 5 (the internal service-recovery
budget), ADR-0053 Decision 1 (the plans' included users), ADR-0056
Decisions 2 and 3 (monthly periods, the frozen plan), ADR-0054
Decision 4 (no blind retry of an unknown submission) and ADR-0083
(Transaction K). The owner's questions Q2 and Q3 are open; Decision 4
says what waits on them.

## Context

ADR-0052 Decision 5 lets VTaVision retry its own failures without a
further Unit, up to "base-plan included-user slots × 1" per
organization and renewal period: 3, 10 or 30, never raised by bought
seats and never shown to a customer. Nothing retries a provider
failure today, so Transaction K settles a `FAILED_RETRYABLE` attempt
as it does a terminal one (`TODO.md`, "Build the internal
service-recovery budget"). PT-21 builds the retry in seven PRs; this
one is the pure domain part: the allowance, the closed codes, the
facts and the decision. Nothing counts, writes or runs it yet.

## Decision 1 — The allowance (C-17, F20, S1)

`packages/domain/src/service-retry/`, exported from `@app/domain`.
`serviceRetryAllowance(planKey)` is the catalog's `includedUsers` for
the plan the reservation's Unit period froze, through a total mapping
from `EntitlementPlanKey`, spelled as the schema spells it (`STANDARD`,
`PREMIUM`, `ENTERPRISE`), to the catalog's keys. A test holds the list
to the schema's enum. A key it does not map, the catalog's lower-case
spelling included, throws; nothing is defaulted. It reads no seat,
member, invitation or subscription, never `includedSeats()`. The
period is one calendar month for every plan (ADR-0056 Decision 2).

## Decision 2 — The codes (C-22, C-23)

`SERVICE_RETRY_OUTCOMES`: `RETRIED` and `NOT_RETRIED`.
`SERVICE_RETRY_REASONS`, the closed reasons a `NOT_RETRIED` carries:
`BUDGET_EXHAUSTED`, `REQUEST_LIMIT_REACHED`, `NOT_ADMITTED` (a retry
that cannot be planned or admitted now is declined, never postponed)
and `STEP_FAILED` (the decision's own transaction threw). PT-21a2's
table and defect values take these; no other value is added.

## Decision 3 — The facts and the decision (C-17, C-18, C-19, C-25)

`ServiceRetryFacts` are the rows the persistence layer reads under its
locks, and the two counts of `RETRIED` decisions: the organization's
in the period, and the request's. `isServiceRetryCandidate` is C-18:
an `INITIAL` request `GENERATING`, nothing delivered (the request,
the scene's delivered pointer and the job's deliverable, K's `INITIAL`
shape, all in `requestDelivered`); every attempt ended (one with no
orchestration state has not, as in K's query, so PT-21b1's fragment
reads `IS NULL OR ... NOT IN`) and the newest `FAILED_RETRYABLE` with
a certainty other than `SUBMISSION_UNKNOWN`; scene and job
`GENERATING`; reservation `RESERVED`; Property not `DELETED`; no other
scene of the job that K can fail now; no decision for the newest
attempt; and a period (C-17). `decideServiceRetry` first validates
the limit it is given, so a bad one throws on every call, then
answers, in the plan's order:

1. not a candidate: `NOT_A_CANDIDATE`, write nothing;
2. the request's count at its limit: decline, `REQUEST_LIMIT_REACHED`;
3. the period's count at the allowance: decline, `BUDGET_EXHAUSTED`;
4. otherwise `ADMIT`; PT-21b1 then admits the new attempt, recording
   `RETRIED`, or `NOT_ADMITTED` when the admission refuses.

## Decision 4 — What waits on the owner (Q2, Q3)

The per-request limit is a required input, `serviceRetryRequestLimit`,
a whole number of at least 1, with no default: its value is Q3's, and
its recommended 1 is not written here. PT-21c sets it.

The decision's shape assumes Q2's default: one use of the allowance is
one `RETRIED` decision, a retry of one scene. PT-21b1 counts so, and
nothing runs it until PT-21c, which changes the count if the owner
answers otherwise: were each video to count once, the count and a
fact for a video already counted would change, the comparison not.

Where the plan and the calls are silent, this ADR records the
builder's choices: candidacy inside the pure decision, so the step's
fragment (C-21) has one statement to mirror; the request's limit
before the allowance when both are reached (plan 4.5's order); an
attempt with no certainty is no candidate, as an unknown one; an
archived Property's request is one (C-18 names `DELETED` alone); a
limit of 0 refused, since Decision 5 grants retries and none of Q3's
answers is 0, and Q3's "no per-scene limit" has no value here, so
that answer changes this input in PT-21c; a count that is not a
whole number of at least 0, or a plan key the mapping does not hold,
throws, so the step's second transaction records `STEP_FAILED`
(C-22). The CTO confirmed them on 2026-12-10, in `TODO.md`, "The
free-retry decision's choices where the plan is silent".

## Considered and not done

- **The catalog's lower-case key as the input.** PT-21b1 reads the
  period in SQL, where the value is the schema's; one mapping, tested
  against the schema, leaves no casing to get wrong (S1).
- **A default limit of 1.** Q3 is unanswered; a default would decide
  it in code.
- **A decline for a missing period.** C-17 makes such a reservation no
  candidate, and K settles it as today.
- **The database's maps.** `unit-entitlement-repository.ts`,
  `subscription-repository.ts` and `job-launch-repository.ts` each map
  the schema's keys to the catalog's inside the database package,
  which the domain does not import; the first two are typed against
  Prisma's rows, the third by string. They are left as they are;
  PT-21b1 reads the allowance through this module.

## Consequences

- The exports `docs/api-changes-pt-21a1.md` lists.
- No route, page, log, table or setting changes, and no worker step:
  nothing calls the decision until PT-21b1 and PT-21b2, and nothing
  runs them until PT-21c. Production still has no start. The
  allowance and its counts stay internal (ADR-0052 Decision 5).

## Tests

`packages/domain/src/service-retry/allowance.test.ts`: 3, 10 and 30
per plan and equal to the catalog; the schema's enum mapped in order;
unknown keys refused; the module's code names no seat, member,
invitation or subscription.
`packages/domain/src/service-retry/decision.test.ts`: each candidate
condition; each reason the decision gives (the request's limit, the
allowance); the request's limit and each plan's allowance at their
edges; the order when both are reached; malformed counts, and
malformed limits on a candidate and on a request that is none; no
default limit exported; the four closed reasons listed.
