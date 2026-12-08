# API Changes — PT-11a3

The resumable upload precondition on the emulator, first part: ADR-0161's
gate (RP1), RP1b, RP2, WF2 and WF3. Production readiness, part 2. **No
HTTP API change**: no route, request, response, stored value, audit
entry, application permission or migration changes. Besides their unit
tests, only `tests/storage/first-deployment.gcs.test.ts` runs the
checks, in CI's `storage` job; no entry, image or job runs them yet. The
repository keeps no OpenAPI file; this summary is the change record.

Package interfaces:

- `google-cloud-storage.ts` exports `sessionUri(uploadUrl, location)`,
  the adapter's session rule moved out of `createGoogleCloudStorageViews`
  unchanged: a `Location` at the upload URL's origin and path, with an
  `upload_id`, no credentials and no fragment, or
  `STORAGE_UNEXPECTED_ANSWER`. The adapter and the probe both call it;
  the folder's `index.ts` does not export it.
- `@app/storage/google-cloud-storage/probe`: `GoogleCloudStorageProbe`
  gains
  - `putWithWrongMd5(key)`, a create-only write of three bytes with
    another three's MD5, answered with its status;
  - `whenRefused(key)`, a create-only write of 8 MiB, streamed,
    answered with its status and `whole`, whether the request had read
    its whole body when the answer's headers came;
  - `startResumable(key)`, a resumable start as the adapter's, answered
    with `status` (`200` or `412`), `location` (whether the session
    rule took the `Location`) and `session`, a frozen empty object that
    names nothing, or `null`;
  - `sendChunk(session, data, last)`, a chunk from where the session's
    kept bytes end, the last with the object's size and MD5, answered
    with its status and `kept`, the bytes its `Range` names, or `null`;
  - `cancelOpenSessions()`, one `DELETE` to each session neither
    finished nor cancelled, answered with `cancelled` and
    `uncancelled` counts, the latter also counting each start whose
    `Location` the session rule refused, which is sent nothing; it
    never throws.

  Each refuses a key outside the run's prefix, and `sendChunk` a
  session it did not open, before anything is sent. No check of this
  PR sends `sendChunk`; RP3 to RP6b (PT-11a3b) will. The subpath also
  exports the types `ChunkAnswer`, `ResumableSession` and
  `ResumableStart`.
- `apps/ops/src/first-deployment/checks.ts`: `WF2`, `WF3`, `RP1`,
  `RP1b` and `RP2`; RP1 and RP1b send the staging sink's client's
  calls, which the run already gives each check; `CL1` gains the facts
  `cancelled` and `uncancelled`; `FIRST_DEPLOYMENT_CHECKS` lists
  twelve, CL0 first, the new five before CL1.
- `apps/ops/src/first-deployment/runner.ts` re-exports the adapter's
  `GOOGLE_CLOUD_STORAGE_CHUNK_QUANTUM_BYTES` for the checks' parts.

Guards: the stored-bytes guard admits the checks' two new reads by
their text, and the construction guard asserts that `sessionUri` is
named in the adapter and the probe alone, exported by neither
`index.ts`. No `CHANGELOG.md` entry, as for the other PT milestones.
Still 12 checks.
