# API Changes — PT-11a3b

The resumable steps on the emulator: RP3, RP4, RP5, RP6 and RP6b, the
part of the CTO's PT-11a3 row that PT-11a3 left out by the CTO's split
of 2026-12-08. Production readiness, part 2. WF2 and WF3, this PR's
named seam, move to PT-11a3c (`docs/migration-notes.md`, PT-11a3b).
**No HTTP API change**: no route, request, response, stored value,
audit entry, application permission or migration changes. Besides their
unit tests, only `tests/storage/first-deployment.gcs.test.ts` runs the
checks, in CI's `storage` job; no entry, image or job runs them yet.
The repository keeps no OpenAPI file; this summary is the change
record.

Package interfaces:

- `@app/storage/google-cloud-storage/probe`: `GoogleCloudStorageProbe`
  gains three steps on a session it opened, each taking no key:
  - `sendLastWithWrongMd5(session, data)`, `data` sent as the last
    chunk, as `sendChunk` sends one, with the MD5 of every byte kept,
    these and one byte more, never theirs; answered as a chunk is;
  - `queryStatus(session)`, an empty `PUT` with `Content-Range:
    bytes */*` and no byte, given `GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS`,
    answered as a chunk is; a `200` or `201` finishes the session;
  - `cancel(session)`, one `DELETE` to the session, let go before it is
    sent, given the same limit, answered with its status; a session
    finished or let go before is refused before anything is sent.

  Each refuses a session the probe did not open before anything is
  sent, and throws for `401`, `403`, `429` and any `5xx` by
  `sendChunk`'s own rule (the unit tests send `503` to the status
  query and the cancel). `sendChunk`'s requests and answers are
  unchanged;
  `cancelOpenSessions` sends the same `DELETE` and skips a session
  `cancel` let go.
- `apps/ops/src/first-deployment/checks.ts`: `RP3`, `RP4`, `RP5`,
  `RP6` and `RP6b`; `FIRST_DEPLOYMENT_CHECKS` lists fifteen, CL0
  first, the new five after RP2 and before CL1.

No guard changes: the checks read the store through `exists` alone, and
`checks.ts` names no probe path. No `CHANGELOG.md` entry, as for the
other PT milestones. Still 12 checks.
