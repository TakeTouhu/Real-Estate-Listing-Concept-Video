# API Changes — PT-11a2

The first storage checks of the first-deployment suite, on the
emulator. Production readiness, part 2. **No HTTP API change**: no
route, request, response, stored value, audit entry, application
permission or migration changes. No entry, script, image or CI step
names the checks: besides their unit tests (`checks.test.ts`, which
runs CL1, LP3, PT1 and WF1 on an in-memory store), only
`tests/storage/first-deployment.gcs.test.ts` runs them. The repository
keeps no OpenAPI file; this summary is the change record.

Package interfaces:

- `@app/storage/google-cloud-storage/probe`: `GoogleCloudStorageProbe`
  gains `countUnderRoot()`, the count of objects listed under
  `g1-checks/`, and `runKeys()`, the keys listed under the run's own
  prefix, a name outside it refused as `STORAGE_UNEXPECTED_ANSWER`.
  Neither takes an argument.
- `google-cloud-storage.ts` exports `statusFailure` for the probe; the
  folder's `index.ts` does not.
- `apps/ops/src/first-deployment/runner.ts`: `CheckContext` gains
  `bucket`, which the worker's object client requires of a request.
- `apps/ops/src/first-deployment/checks.ts` (new): `CL0`, `LP3`,
  `LP4`, `PT1`, `PT2`, `WF1`, `CL1` and `FIRST_DEPLOYMENT_CHECKS`,
  the seven in that order.

Guards: the ops guard lists `checks.ts`, and the stored-bytes guard
admits its four reads by their text. No `CHANGELOG.md` entry, as for
the other PT milestones. Still 12 checks.
