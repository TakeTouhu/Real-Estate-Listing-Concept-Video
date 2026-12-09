# API Changes — PT-16a

The work-defects table (ADR-0243). Production readiness, part 2. One
migration; no dependency, setting or customer-visible text. No route
changes.

## HTTP

No route or answer changes. Nothing in the web app reads the table.

## Database

Migration 39, `00000000000039_work_defects`: the enums
`WorkDefectStep` and `WorkDefectFamily`, the table `work_defects`
(`id`, `organizationId`, `step`, `subjectId`, `family`, `code`,
`createdAt`), a unique key on `step`, `subjectId`, `family` and
`code`, indexes on `createdAt` and on `organizationId` with
`createdAt`, and `work_defects_code_check`, which holds each family to
its own closed codes. See `docs/migration-notes.md`, section PT-16a.

## Internal API

- `@app/domain`: `WORK_DEFECT_STEPS`, `WORK_DEFECT_FAMILIES`,
  `WORK_DEFECT_CODES`, `isWorkDefectRecord`, `assertWorkDefectRecord`;
  the types `WorkDefect`, `WorkDefectStep`, `WorkDefectFamily`,
  `WorkDefectRecord` and the port `WorkDefectRecorder`.
- `@app/database`: `createWorkDefectRepository(prisma)`, whose
  `record` inserts once and refuses a record of open values with
  `VALIDATION_FAILED`. Nothing calls it yet (PT-16b).

## Logs and exit codes

No change.

## Tests and CI

A unit test of the lists, a static test of the table's one writer and
`tests/integration/work-defects.db.test.ts`, run by `test:db` in the
`database` job. The upgrade rehearsal gains the seed
`tests/migrations/seed/00000000000039.sql` and its `check.sql` line.
The migration tripwires count 40 folders and name migration 39; the
rules test judges it. No new CI check.

Not applicable: the architecture and sequence diagrams (nothing runs
differently), OpenAPI (no route changes), `CHANGELOG.md` (no entry for
this plan's PRs). The ER addition is in `docs/er-diagram.md`.
