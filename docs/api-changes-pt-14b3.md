# API Changes — PT-14b3

The six lease and retry settings (ADR-0242). Production readiness,
part 2. No migration, no dependency and no customer-visible text. No
route changes.

## HTTP

No route or answer changes.

## Settings

The worker's schema gains six settings, each required where the
configured `NODE_ENV` is production, with no default, read from
decimal digits alone: `MEDIA_VALIDATION_LEASE_MS`,
`MEDIA_VALIDATION_RETRY_DELAY_MS`, `COMPOSITION_LEASE_MS`,
`COMPOSITION_RETRY_DELAY_MS`, `DELIVERABLE_VALIDATION_LEASE_MS` and
`DELIVERABLE_VALIDATION_RETRY_DELAY_MS`. The web app's schema is
unchanged. No production value is written in the repository, whose
tests use fixtures; the owner's answer to Q2 is set where the worker's
job is declared.

## Internal API

- `@app/shared`: `WORKER_WORK_SETTINGS` and `WorkerWorkSetting`;
  `WORKER_REQUIRED_NUMBERS` gains the six; `WorkerEnv` gains them, as
  numbers.
- `apps/worker/src/production/start-check.ts`: `WORKER_START_PROBLEMS`
  gains `WORK_VALUES_INVALID`; `WorkerStartRefusal` gains an optional
  `workSettings`; `WorkerStartWorkValue` and `WorkerStartWork`;
  `WorkerStartAccepted` gains `work`, which `acceptedWorkerStart`
  fills and `checkWorkerStart` returns.
- `apps/worker/src/production/context.ts`: the comment above
  `WORKER_STEP_CEILINGS` reworded; no code changes.
- `assembleProductionWorker` is unchanged.

## Logs and exit codes

A refused start's line gains `workSettings`, the names of the lease
and retry settings their runners' validators refuse, only when
`WORK_VALUES_INVALID` is among its problems. No new message; exit code
4 as before.

## Tests and CI

`worker-env.test.ts`, `start-check.test.ts` and `assembly.test.ts`
gain the tests ADR-0242 lists; `store.test.ts` and `main.test.ts` add
the six settings to their complete production environments. Run in
`verify`. No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture and sequence diagrams (nothing runs
differently), OpenAPI (no route changes), `CHANGELOG.md` (no entry for
this plan's PRs).
