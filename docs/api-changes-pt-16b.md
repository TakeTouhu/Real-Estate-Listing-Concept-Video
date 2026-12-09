# API Changes — PT-16b

Defects recorded by the composition plan, composition and the final
validation (ADR-0244). Production readiness, part 2. No migration,
dependency, setting or customer-visible text. No route changes.

## HTTP

No route or answer changes. Nothing in the web app reads or names the
table.

## Database

No schema change. Once a pass runs, the composition plan, composition
and the final validation insert into `work_defects` (migration 39,
ADR-0243) through its one repository, one row per step, subject,
family and code.

## Internal API

- `@app/domain`: `offerWorkDefect(recorder, scope, defect)`, which
  offers a caught defect to a recorder in its own write and swallows
  anything the recorder throws, keeping nothing of it.
- `CompositionPlanRunnerDeps`, `DeliverableCompositionDeps` and
  `DeliverableValidationDeps` take an optional
  `recorder: WorkDefectRecorder`. Without one, nothing is recorded and
  every runner behaves as before. With one, `runOnce` records its
  step's defects (ADR-0244 Decision 1); outcomes, counts and reports
  are unchanged.
- `ProductionWorkerDeps` (`apps/worker/src/production/assembly.ts`)
  requires `recorder`; a missing one is refused with
  `CONFIGURATION_ERROR`, "The production worker needs recorder",
  before anything is built.
- The development pipeline's assembly builds
  `createWorkDefectRepository(prisma)` and gives it to the three
  runners.

## Logs and exit codes

No change. A failed record writes no line.

## Tests and CI

The three runners' tests, the production assembly's test and the
repository's static test (ADR-0244, "Tests"). No new CI check.

Not applicable: the architecture and sequence diagrams (no step runs
in production yet, and the record is one more write in the catch the
sequence already has), OpenAPI (no route changes), the ER diagram (no
schema change), `CHANGELOG.md` (no entry for this plan's PRs).
