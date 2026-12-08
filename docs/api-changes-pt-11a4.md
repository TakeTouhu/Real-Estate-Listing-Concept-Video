# API Changes — PT-11a4

Streamed reads and least privilege on the emulator: SR1 to SR4, LP1 and
LP2, the part of the CTO's PT-11a4 row before its named seam. The token
checks TK1 to TK4, the token facts in `access-token.ts` and the
stand-in's email path move to PT-11a4b (`docs/migration-notes.md`).
Production readiness, part 2. **No HTTP API change**: no route,
request, response, stored value, audit entry, application permission
or migration changes. Besides their unit tests, only
`tests/storage/first-deployment.gcs.test.ts` runs the checks, in CI's
`storage` job; no entry, image or job runs them yet. The repository
keeps no OpenAPI file; this summary is the change record.

Package interfaces:

- `@app/storage/google-cloud-storage/probe`: `GoogleCloudStorageProbe`
  gains four functions, C-3's names:
  - `testPermissions()`, the bucket's IAM permission test asking
    `BUCKET_PERMISSIONS` (64 names, below) and nothing else, answered
    with its status and, on a `200`, the names it holds; a name not
    asked, a name twice or a body not of that shape is
    `STORAGE_UNEXPECTED_ANSWER`;
  - `bucketMetadata()`, the bucket's metadata read, answered with its
    status, the code `statusFailure` reads it as (`null` for a `2xx`)
    and a refusal's first reason as `insufficientPermissions`,
    `forbidden` or `other`; it returns every status;
  - `fieldsOf(key)`, the adapter's size question
    (`fields=size,generation,contentEncoding`), read by the adapter's
    own `storedObjectOf`, answered with the size, the generation and
    how many keys the answer named beyond the three asked, never their
    names;
  - `readPinned(key, generation, range)`, the object read pinned to a
    generation, whole (`null`) or a range, as the adapter's streamed
    read asks it (`accept-encoding: identity`, no decoding), answered
    with its status, its bytes for a `200` or `206`, and the numbers
    its `Content-Range` and `Content-Length` name. A generation that
    is not a decimal above 0, or a range that is not two counts in
    order, is refused before anything is sent. The range argument is
    an addition to C-3's `readPinned(key, generation)`, for SR4.

  The two that take a key refuse one outside the run's prefix before
  anything is sent. The three questions (`testPermissions`,
  `bucketMetadata`, `fieldsOf`) are given the question's limit; the
  read moves an object's bytes and is given none, as the adapter's
  (C-16). `testPermissions`, `fieldsOf` and `readPinned` throw
  `STORAGE_FORBIDDEN`, `STORAGE_RATE_LIMITED` or `STORAGE_UNAVAILABLE`
  for `401`, `403`, `429` and any `5xx`, by the probe's rule;
  `fieldsOf` throws for any status but `200`. New exports:
  `BUCKET_PERMISSIONS` and the types `BucketPermission`,
  `ObjectFields`, `PinnedRead` and `RefusalReason`.
- `BUCKET_PERMISSIONS` lists every permission of Google's Cloud Storage
  IAM permissions page (read 2026-12-08) in its bucket, object,
  folder, managed folder, Rapid Cache, object enrichments,
  long-running operations and multipart upload tables, but
  `storage.buckets.create` and `storage.buckets.list`, which it
  describes as a project's. The HMAC key and Storage Intelligence
  tables, which it places at a project, folder or organization, are not
  asked.
- `@app/storage/google-cloud-storage`'s module (not its `index.ts`):
  `GENERATION` and `storedObjectOf` are exported for the probe, as
  `statusFailure` and `sessionUri` were.
- `apps/ops/src/first-deployment/runner.ts` re-exports
  `BUCKET_PERMISSIONS` for the checks, as it re-exports the chunk
  quantum, so `runner.ts` stays the one production file of the folder
  that names the probe's subpath (`checks.test.ts` imports it too).
- `apps/ops/src/first-deployment/checks.ts`: `LP1`, `LP2`, `SR1`,
  `SR2`, `SR3`, `SR4`, `WEB_OBJECT_PERMISSIONS` (the four of
  `infra/policy/iam.json`'s `vtvWebObjects`) and `STREAMED_BYTES`
  (6 MiB). `FIRST_DEPLOYMENT_CHECKS` lists twenty-three: LP1 and LP2
  after CL0, SR1 to SR4 after RP6b and before CL1.

One guard list grows: `clean-master-shape.test.ts` lists each read the
checks make, and gains SR2's `context.storage.readObject(key, null)`,
a read of the run's own store, whose keys the runner holds to the
run's prefix. No `CHANGELOG.md` entry, as for the other PT milestones.
CI still runs 12 checks.
