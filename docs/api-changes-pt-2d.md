# API Changes — PT-2d

A photo whose image processing fails has its original deleted
(ADR-0211, Owner call 2(b) of ADR-0207). Production readiness, part 2.
**No migration**, no setting and no new route.

## What changes

- **`POST /api/assets/{assetId}/complete`**, when the image processor
  fails a photo (`FAILED`, `failureReason` "Image could not be
  processed"), now deletes the photo's `original.bin` after writing the
  status. After a scanner outage (`failureReason` "Malware scan could
  not be completed") the original is kept, as before.
- **The answer gains `sendAgain`** (boolean): `true` for a photo whose
  image could not be processed, whose file must be sent again through
  a new link; `false` otherwise. The other fields are unchanged.
- **Completing such a photo again is refused**: `422`
  `VALIDATION_FAILED`, "This photo's file was not kept, so it must be
  sent again through a new upload link.", with nothing written and
  the stored file not read. The refusal is not audited; a retry still
  refuses and audits a missing plan. `POST
  /api/assets/{assetId}/retry` gives the new link, as before.
- **A delete that fails changes no answer.** The photo is still
  returned `FAILED`. The web app logs one `ERROR` line, component
  `assets`, message "A failed photo's original could not be deleted",
  with `code` `ORIGINAL_NOT_DELETED` and the `assetId`: no key, no
  storage error.
- **Audit metadata.** `asset.failed` is `{ reason, originalDeleted }`
  for a processing failure; after a scanner outage it stays
  `{ reason }`.
- **The upload panel's Retry** for a photo answered `sendAgain: true`
  asks the retry route and sends the kept file. After a scanner outage
  it still checks the stored bytes again, sending nothing.
- **Unchanged:** neither kind of `FAILED` photo counts toward storage
  (Q7); a review-rejected photo's files (Owner call 2(a)); the link,
  download and storage `PUT` routes; the plan gate and the cap.
- **Storage permission.** The web identity deletes objects on every
  processing failure too; PT-10's least-privilege accounts must grant
  it `storage.objects.delete` (ADR-0196).

## Tests

- `packages/domain/src/property/property.test.ts`, "a photo whose
  image could not be processed keeps no original": deleted after
  `FAILED` is written and audited; kept after a scanner outage; a
  failed delete still records `FAILED` and logs the code and the id
  with no key; completion refused, even with the original left, until
  a retry's link takes the file. Fixtures that complete a `FAILED`
  photo now fail it by the scanner, the only cause it can be
  completed from.
- `tests/integration/failed-photo-original.db.test.ts`, on
  PostgreSQL: the same four, with the usage read counting 0 for both.
- `packages/storage/src/media-pipeline.integration.test.ts`: with the
  local store and the real image processor, a file the processor
  cannot read loses its original, and a retry's link takes a new one
  to `READY`.
- `tests/api/property-reach-routes.test.ts`: the answer's `sendAgain`
  and the refused completion; the upload panel's test sends the kept
  file through the new link.
