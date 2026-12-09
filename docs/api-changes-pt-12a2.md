# API Changes — PT-12a2

Uploads left unfinished are ended on the next upload request.
Production readiness, part 2. **No route, request or response shape
changes**, and no migration. ADR-0232 records the CTO's calls C-2 to
C-7 and the product owner's answers to Q1 and Q2 of 2026-12-09.

## What a member sees

- A photo left `UPLOADED` or `SCANNING` for more than 15 minutes reads
  `FAILED` · "Malware scan could not be completed", an existing text.
- A photo left `PENDING_UPLOAD` for more than 15 minutes reads
  `FAILED` · "Upload did not finish", a **new text** (the owner's
  Q2). It is stored as the photo's `failureReason` and shown where a
  reason is shown today.
- Either keeps any file it has, frees its place and counts no
  storage. One whose file came completes from it, Complete scanning
  it again; one whose file never came is sent again through Retry's
  new link. Complete and Retry work through the API, or the upload
  panel's Retry in the same browser session; after a reload the page
  offers Delete, as for any `FAILED` photo. Delete works.
- This happens at the next upload link, completion or retry by anyone
  in the organization, never when a page is viewed. A `PROCESSING`
  photo is not ended.
- A member whose own upload is still running at that age gets the
  existing refusal, `VALIDATION_FAILED`, "This asset changed or
  deletion was requested while the operation was in progress", once.

## Requests

`POST` of an upload link, of a completion and of a retry (the routes
of `requestUpload`, `completeUpload` and `retryUpload`) first end the
organization's stale photos, after their authorization; nothing they
end reaches their response. A failure of that write answers as any
internal failure of the request. No other request writes it.

## Audit and log

One `asset.failed` entry per photo ended, `actorUserId` `null`,
metadata `{ reason, abandonedFrom }`, in the same transaction as the
photo's `FAILED`. Then one `WARNING` line per photo, code
`UPLOAD_ABANDONED` and the asset's id alone.

## Setting

`UPLOAD_ABANDONED_AFTER_SECONDS`: plain digits from 600 to 999,999,
default 900 (the owner's 15 minutes). A value out of form or range
refuses the start, by a message that repeats no value. `.env.example`
lists it. No infrastructure change: the deployment takes the default.
The browser test refuses a value from the shell, as it refuses the
rate limits.

## The repository

- `MediaAssetRepository.abandonStale(organizationId, ageSeconds)`
  answers the photos it ended, `{ assetId, abandonedFrom }`, in id
  order; PostgreSQL and the in-memory twin (linked by `abandonWith`).
- `@app/domain` exports `UPLOAD_NOT_FINISHED_REASON`,
  `UPLOAD_ABANDONED`, `ABANDONED_UPLOAD_REASONS`,
  `isAbandonedUploadState`, `abandonedUploadAudit` and the types
  `AbandonedUpload` and `AbandonedUploadState`; `AssetServiceDeps`
  takes `abandonAfterSeconds`.

## Tests

`packages/domain/src/property/property.test.ts` (ADR-0232, "Tests"),
`packages/shared/src/env.test.ts` and
`tests/e2e/support/environment.test.ts`. The browser tests run the
statement on every upload, ending nothing; the database tests, the
first committed tests to check what it ends, are PT-12a3's.

## CI

No workflow change. Still 13 checks. No `CHANGELOG.md` entry, as for
the other PT milestones.
