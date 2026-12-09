# API Changes — PT-14a1

The worker's environment schema and start check (ADR-0237). Production
readiness, part 2. **No migration, no dependency, no setting and no
customer-visible text.** Nothing calls the start check yet: PT-14a2
points the worker's `main.ts` at it.

## HTTP

No route or answer changes.

## Internal API

| Change | Where |
| --- | --- |
| `workerEnvSchema`, `WorkerEnv`, `loadWorkerEnv`, `WorkerEnvResult`, `WORKER_ENV_VARIABLES`, `WorkerEnvVariable`, `TRUST_WIDENING_SETTINGS` | `@app/shared` `worker-env.ts` |
| `cloudStorageIssues`, `databaseAddressIssues`, `EnvIssue`: the storage pair's and the production address's rules, moved out of the web app's schema, which runs them as before | `@app/shared` `env.ts` |
| `checkWorkerStart`, `workerStartProblems`, `WORKER_START_PROBLEMS`, `PRODUCTION_ROUTES` (empty), `WORKER_DISCLOSURE_DIRECTORY`, `reportWorkerStartRefusal`, `WORKER_EXIT_CODES`, `setWorkerExitCode` | `apps/worker/src/production/start-check.ts` |
| `disclosureLayersAreReviewed`, the composer's check of every disclosure image | `@app/storage` `managed-output/ffmpeg-composer.ts` |
| A subpath, `@app/storage/disclosure-check`, exporting that check alone | `packages/storage/package.json`, `tsconfig.base.json` |

`@app/storage`'s index does not export the new check.

## Logs

One line, when the start check refuses (from PT-14a2 on): message
`worker start refused`, at error level, with `problems` (closed codes)
and `variables` (names of refused settings). No value, error text or
stack.

## Exit codes

0 done, 2 arguments refused, 3 a pass stopped, 4 not started. A
refused start sets 4.

## Tests and CI

`packages/shared/src/worker-env.test.ts`,
`apps/worker/src/production/start-check.test.ts` and two new tests in
`packages/shared/src/env.test.ts`, run in `verify`. No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component runs; the
worker's node changes in PT-14a3), OpenAPI (no route changes),
`CHANGELOG.md` (no entry for this plan's PRs).
