# API Changes — PT-15b1

The worker's bundle, built in its own stage (ADR-0246). Production
readiness, part 2. No migration, setting, number or customer-visible
text. No route changes. No new package version: `esbuild` 0.28.1, the
version `@app/ops` pins, is now also a dev dependency of `@app/worker`.

## HTTP

No route or answer changes.

## Database

No schema change; nothing new is read or written.

## Internal API

- `@app/storage/managed-output-steps` (new subpath,
  `packages/storage/src/managed-output-steps/index.ts`): re-exports
  `FfprobeMediaProbe`, `FfprobeCleanMasterInspector`,
  `PRODUCTION_PROBE_PROGRAM`, `createDefaultProcessRunner`, the types
  `ProcessRunInput`, `ProcessRunOutcome` and `ProcessRunner`,
  `PRODUCTION_COMPOSE_PROGRAM`, `createFfmpegDeliverableComposer`,
  `S3ManagedOutputMediaValidator`, `nodeManagedOutputTempFileFactory`,
  `createCleanMasterStore`,
  `createDeliverableCompositionSourceMaterializer` and
  `createDeliverableOutputPublisher`, unchanged.
- `@app/storage/production-refusal` (new subpath,
  `packages/storage/src/production-refusal/index.ts`): re-exports
  `assertNotProduction`, `NonProductionAdapterError` and the type
  `ProductionGuardOptions`, unchanged.
- `apps/worker/src/production/assembly.ts` and `pass.ts` import from
  the first, `store.ts` from the second, where each imported from the
  package's root. Nothing they do changes.

## Build and CI

| Where | Change |
|---|---|
| `apps/worker/Dockerfile` | A `bundle` stage on `media-test`, before the runtime stage, which is unchanged: two build refusals, the bundle, the client's folder in `/out`, the text check, one bare run |
| `.github/workflows/ci.yml` | `worker-image`: "Build the worker's bundle" (`--target bundle`, nothing pushed); still 13 checks |
| `apps/worker/package.json`, `pnpm-lock.yaml` | `esbuild` 0.28.1 as a dev dependency |
| `packages/storage/package.json`, `tsconfig.base.json` | The two subpaths |

## Logs and exit codes

None change. The stage's run of the bundle with no argument writes the
start file's existing line, `worker arguments refused`, exit code 2.

## Tests

`tests/container-images.test.ts`, the production folder's guard, the
managed-output guard's admission of the new subpath for the word
`ffprobe` alone, and the worker's four tests that named the storage
root (ADR-0246, "Tests"). No new CI check.

Not applicable: OpenAPI (no route changes), the ER diagram (no schema
change), the sequence diagram (no request or step changes; the stage's
order is ADR-0246 Decision 3), `CHANGELOG.md` (no entry for this
plan's PRs). The architecture document's worker image row gets an
italic amendment; its diagram's worker node does not name the image's
build and is unchanged.
