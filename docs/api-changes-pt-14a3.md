# API Changes — PT-14a3

The production worker's assembly (ADR-0239). Production readiness,
part 2. **No migration, no dependency, no setting and no
customer-visible text.** Nothing calls the assembly yet: the one-pass
command is PT-15a's.

## HTTP

No route or answer changes.

## Internal API

| Change | Where |
| --- | --- |
| `assembleProductionWorker`, `ProductionWorker`, `ProductionWorkerDeps`, `WorkerWorkValues`, `WorkerWorkValue`: the eight provider-neutral steps (maintenance, K, L, media validation, F, I, J, G) built on one worker store, every value its runners are built with given, with no default (the pass size is the pass's); a missing dependency or work value refused by name with `CONFIGURATION_ERROR` before anything is built | `apps/worker/src/production/assembly.ts` |
| `WORKER_STEPS`, `WorkerStep`, `workerContext`: the eight steps in order, and a transition context `worker.<step>` | `apps/worker/src/production/context.ts` |
| `PRODUCTION_COMPOSE_PROGRAM` (`/usr/bin/ffmpeg`) | `packages/storage/src/managed-output/ffmpeg-composer.ts`, exported by `@app/storage` |
| `PRODUCTION_PROBE_PROGRAM` (`/usr/bin/ffprobe`) | `packages/storage/src/managed-output/ffprobe.ts`, exported by `@app/storage` |

The development pipeline is unchanged: it keeps the bare program
names.

## Logs and exit codes

None added.

## Tests and CI

New, run in `verify`: `apps/worker/src/production/assembly.test.ts`.
The dormancy tests of K, L, media validation, F, I, J, G and the
managed-output seam admit `apps/worker/src/production/assembly.ts`
for the constructors it uses, each by name. `ffmpeg-composer.test.ts`
and `ffprobe.test.ts` pin the two paths. The reconciliation guard and
the production folder's guard are the follow-up PT-14a3b's (ADR-0239
Decision 4). No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), a sequence diagram (nothing runs; PT-15a's pass has one),
OpenAPI (no route changes), `CHANGELOG.md` (no entry for this plan's
PRs). The architecture diagram's worker node and the worker's row in
`docs/architecture.md` name the assembly.
