# ADR-0244 — Defects recorded by the composition plan, composition and the final validation

Status: Accepted (PT-16b, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, call C-20 with findings F9, F10, S12 and S13,
C-7's "the recorder is required (from PT-16b)", and the CTO's
amendment for PT-16b of the same day. A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26. No
migration; CI still runs 13 checks. Nothing reads a record yet
(PT-16c).

Builds on: ADR-0243 (the work-defects table and its recorder port),
ADR-0050 (composition isolates a defect per candidate), ADR-0080
Decision 5 (the validation sweep does the same), ADR-0082 (the
settlement defect), ADR-0104 (the composition plan runner), ADR-0239
(the production assembly).

Supersedes in part: ADR-0243 Decision 5, whose recorder had no
caller; the three runners now call it. Nothing reads a record, as
that decision says; the read is PT-16c's.

## Context

The composition plan (I), composition (J) and the final validation
(G) each catch a defect per candidate, count it as failed and go on.
I and G keep its code in one pass's report; J keeps a count. Nothing
durable names the row or the code (TODO "Make a composition defect
findable before composition is activated"). ADR-0243 added the table
and `WorkDefectRecorder`, with no caller.

## Decision 1 — Who records what (C-20, F10)

Each runner records under its own step, and the family is the class
of the defect it caught:

| Runner | Step | Families | Subject |
|---|---|---|---|
| `CompositionPlanRunner` (I) | `COMPOSITION_PLAN` | `COMPOSITION_PLAN`, `DELIVERABLE_SETTLEMENT` | the job |
| `DeliverableCompositionRunner` (J) | `COMPOSITION` | `COMPOSITION_EXECUTION`, `DELIVERABLE_SETTLEMENT` | the version |
| `DeliverableValidationRunner` (G) | `DELIVERABLE_VALIDATION` | `DELIVERABLE_VALIDATION`, `DELIVERABLE_SETTLEMENT` | the version |

The organization is the scoped candidate's, never read from the
defect. I records the settlement defect too, as C-20 names it for
all three, though its admission settles nothing today, so the
mapping holds for a path that does not yet raise one. Every code of
a family is recorded (F9): `VALIDATOR_FAILED` too, though it is not
evidence about the media, since a record means a
defect was seen once, at `createdAt`, never that it still holds;
whether the subject is held is read from the subject. A test per
runner holds every family it can record, with its step, subject and
organization; the table does not (ADR-0243).

## Decision 2 — In its own write, after the failed step (C-20)

The record is made in the runner's `runOnce` catch, so any
transaction of the failed step has ended, and by `offerWorkDefect`
(`@app/domain`), which calls the recorder in its own write. G's
`runOne` records nothing: it throws its defect to its caller, as
before. A non-defect error records nothing, and a verdict is not a
defect. Only what a pass works on can be recorded: a version
validation discovery no longer offers, refused for its disclosure or
its Clean Master (ADR-0080 Decisions 4 and 5), and composition work
under a profile or mode the build does not carry (ADR-0077 Decision
4) are never caught, leave no record and stay held as before.

## Decision 3 — A failed record changes nothing (C-20, S13)

`offerWorkDefect` swallows anything the recorder throws or rejects
with, and keeps nothing of it, since a database error can carry the
statement's values. The item still counts as failed and the sweep goes
on; outcomes, counts and reports are what they were without a
recorder. The defect is offered again when its subject is next taken
up: on a later pass (I's job stays where it was, and a defect thrown
inside J's or G's claim rolls the claim back), or a lease or retry
period later. The table's key drops a repeat (ADR-0243 Decision 3), so
a record lost once is made then.

## Decision 4 — Optional in the runners, required in production (S12)

`recorder` is an optional dependency of the three runners, so every
existing construction and test stands, and without one nothing is
recorded. The development assembly builds `createWorkDefectRepository`
from its client and gives it to the three. `ProductionWorkerDeps`
requires `recorder: WorkDefectRecorder`; a missing one is refused by
name before anything is built, as for the other dependencies, and the
assembly gives that one recorder to I, J and G. The production
assembly builds no repository itself: whoever calls it passes one
(PT-15a's pass). No guard needed a new admission: the production
folder and the reconciliation builders are unchanged, and the
repository's static test now names the development assembly as its
one builder.

## Considered and not done

- **Recording in `runOne`.** Its caller is given the defect itself.
- **Logging a failed record.** A line would be a new output path for
  values S13 closes; the defect is offered again when its subject is
  next taken up.
- **The other runners' defects.** They keep their report codes; a
  TODO item leaves them to PT-21 or later.

## Consequences

- `@app/domain` exports `offerWorkDefect`; the three runners' deps
  take an optional `recorder`; `ProductionWorkerDeps` requires one.
- Once a pass runs, a defect of I, J or G leaves one record per step,
  subject, family and code. Nothing reads them until PT-16c.

## Tests

The three runners' tests: each family the runner can record, with
its step, subject and organization, made after the throwing call; a
non-defect error records nothing; a recorder that rejects or throws
leaves the report equal to one with no recorder and none of its text;
I's defect offered again on a second pass; G's `runOne` records
nothing. `apps/worker/src/production/assembly.test.ts`: the recorder
required by type and refused when missing, and the same one given to
I, J and G. `packages/database/src/work-defect-repository.test.ts`:
the development assembly is the repository's one builder.
`apps/worker/src/development-pipeline/assembly.test.ts`: one recorder
built and given to I, J and G.
