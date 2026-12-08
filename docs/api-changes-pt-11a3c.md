# API Changes — PT-11a3c

Racing writes on the emulator: WF2 and WF3, the part of the CTO's
PT-11a3 row that PT-11a3 and PT-11a3b left out by the CTO's splits of
2026-12-08. Production readiness, part 2. **No HTTP API change**: no
route, request, response, stored value, audit entry, application
permission or migration changes. Besides their unit tests, only
`tests/storage/first-deployment.gcs.test.ts` runs the checks, in CI's
`storage` job; no entry, image or job runs them yet. The repository
keeps no OpenAPI file; this summary is the change record.

Package interfaces:

- `@app/storage/google-cloud-storage/probe`: `GoogleCloudStorageProbe`
  gains two create-only writes (`ifGenerationMatch=0`) at a key of the
  run, each refusing a key outside the run's prefix before anything is
  sent:
  - `putWithWrongMd5(key)`, three bytes sent with the MD5 of three
    other bytes in `x-goog-hash`, as the worker's write sends its
    file's (ADR-0160), answered with its status;
  - `whenRefused(key)`, `REFUSED_WRITE_BYTES` (8 MiB) streamed with
    no MD5 in 256 KiB pieces (the resumable chunk quantum; the
    worker's create-only write streams its file and sends its MD5),
    answered with its status and `whole`, whether the request had
    read its whole body from its stream when the answer's headers
    came; the body is let go however the write ends.

  Both carry bytes and are given no limit, as the adapter's writes
  (C-16). Both throw `STORAGE_FORBIDDEN`, `STORAGE_RATE_LIMITED` or
  `STORAGE_UNAVAILABLE` for `401`, `403`, `429` and any `5xx`, by the
  rule the CTO's calls of 2026-12-08 kept for the probe's steps; every
  other status is returned. A transport's ending is kept as its code
  alone. Neither opens a session, so `cancelOpenSessions` is unchanged.
  `REFUSED_WRITE_BYTES` is exported by `probe.ts`, not by the subpath's
  `index.ts`.
- `apps/ops/src/first-deployment/checks.ts`: `WF2` and `WF3`;
  `FIRST_DEPLOYMENT_CHECKS` lists seventeen, CL0 first, the new two
  after WF1 and before RP1.

No guard changes: besides the probe, WF2 and WF3 reach the store
through the view's `exists` and `putObjectIfAbsent` alone, and
`checks.ts` names no probe path. No
`CHANGELOG.md` entry, as for the other PT milestones. CI still runs
12 checks.
