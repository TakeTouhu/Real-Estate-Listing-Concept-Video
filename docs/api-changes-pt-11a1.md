# API Changes — PT-11a1

The first-deployment check suite's frame: runner, gate, report and
probe (ADR-0225). Production readiness, part 2. **No HTTP API
change**: no route, request, response, stored value, audit entry,
application permission or migration changes. Nothing runs the suite
yet: no entry, script, image or CI step names it. The repository
keeps no OpenAPI file; this summary is the change record.

Package interfaces:

- `@app/storage`: a new subpath, `@app/storage/google-cloud-storage/
  probe`, exporting `createGoogleCloudStorageProbe`,
  `isFirstDeploymentKey`, `FIRST_DEPLOYMENT_KEY_ROOT` and their types.
  `@app/storage` and `@app/storage/google-cloud-storage` do not export
  them. `tsconfig.base.json` maps the subpath.
- `google-cloud-storage.ts` exports `transportCode`, `escape` and
  `originOf` for the probe; the folder's `index.ts` does not.
- `@app/ops`: a new dependency on `@app/storage` (workspace), and
  `apps/ops/src/first-deployment/` (`gate.ts`, `report.ts`,
  `runner.ts`), whose `runFirstDeploymentChecks(argv, env, deps)`
  nothing calls outside its tests.
- Environment names read by the gate, by nothing yet at run time:
  `FIRST_DEPLOYMENT_CHECK_TARGET`, `GOOGLE_CLOUD_STORAGE_BUCKET`,
  `GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT`, `GOOGLE_CLOUD_STORAGE_ENDPOINT`,
  `NODE_ENV`, `CI`, `GITHUB_ACTIONS`, `CLOUD_RUN_JOB`,
  `CLOUD_RUN_EXECUTION` and the five trust-widening settings.

Guards: three source tests gain the new files by name (ADR-0225
Decision 7). No `CHANGELOG.md` entry, as for the other PT milestones.
Still 12 checks.
