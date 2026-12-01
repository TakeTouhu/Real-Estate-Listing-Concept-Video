# API Changes — PT-3b2

A photo's completion admitted against the storage cap (ADR-0201):
completing a `FAILED` photo, the final size at `READY`, and the
backstop for bytes larger than declared. Production readiness, part 2,
a launch-gate milestone. No migration and no setting.

## What changes

All in `POST /api/assets/{assetId}/complete`; the route is unchanged.

- **Bytes larger than declared.** Answered `200` with the photo
  `REJECTED`, `failureReason` "The file is larger than the size
  declared when its upload started", before any other check of the
  bytes, whatever the space. Its original is deleted. A row with no
  declared size, from before PT-2a, still meets the 25 MiB limit.
- **A `FAILED` photo past the cap.** `422`, `VALIDATION_FAILED`,
  `details.reason` `STORAGE_FULL`, the message of PT-3b1. Admitted by
  its declared size, or its bytes where it has none. The row stays
  `FAILED` and the bytes are not processed.
- **Past the cap at `READY`.** When usage without the photo plus its
  original, normalized copy and thumbnail would pass the cap, answered
  `200` with the photo `REJECTED`, no thumbnail key, `failureReason`
  "The processed photo would take the organization past its storage
  limit, so it was not kept." Its three files are deleted, and it
  counts nothing. Equal to the cap is admitted.
- **No figure in any answer.** Neither the usage nor the cap is sent.
- **Audit.** A refused `FAILED` completion writes `asset.upload_refused`
  with exactly `{ reason: "STORAGE_FULL", propertyId,
  declaredSizeBytes }` on the `media_asset`. A photo refused at `READY`
  writes `asset.rejected` with `{ reason, originalDeleted, code:
  "STORAGE_FULL" }`; one rejected for its size, `{ reason,
  originalDeleted }`.
- **Log.** A derivative of a photo refused at `READY` that could not be
  deleted is logged with `DERIVATIVE_NOT_DELETED` and the asset's id.
- **Unchanged.** The upload link, the retry, the storage `PUT`, every
  other route and the upload panel, which shows a rejection's reason on
  its file.
- **Domain.** `MediaAssetRepository.readyWithinCap`;
  `StorageUsageReader.usageOf` takes an optional photo id to leave out;
  `STORAGE_FULL_READY_REASON`, `LARGER_THAN_DECLARED_REASON` and
  `DERIVATIVE_NOT_DELETED`.

## Tests

- `packages/domain/src/property/property.test.ts`: bytes past the
  declared size rejected before any write, from pending and from
  `FAILED` at a full cap; a `FAILED` completion refused one byte past
  the cap and left as it was, then completed exactly at the cap; one
  with no declared size admitted by its bytes; `READY` exactly at the
  cap admitted without its own declared size, one byte past rejected
  with no thumbnail key, its files deleted, audited and uncounted; a
  derivative whose delete fails is logged. One older test now sends a
  file within its declared size. Review fixes add: a `FAILED`
  completion's first write admitted exactly at the cap, its `READY`
  then refused; a `READY` write whose deletion was requested answered
  as the lost race before any sum; the repository's own in-memory
  reader leaving the row out; a refusal at `READY` whose `REJECTED`
  write loses to a deletion, its derivatives deleted, the lost race
  answered and no `asset.rejected` written.
- `tests/integration/storage-admission.db.test.ts`, on PostgreSQL: the
  `READY` write admitted only because its own declared size is left
  out, and refused one byte more, writing nothing; a refused photo
  rejected with no thumbnail key and uncounted; two `READY` writes
  raced near the cap with the moved `contend` helper, one admitted. No
  new timer. Review fixes add: a `READY` write whose deletion was
  requested is the lost race, not full; the usage statement's text
  with no photo left out has no added line, and with one adds the
  filter at the end of a line.
- `tests/api/property-reach-routes.test.ts`: the route answers a
  `FAILED` completion past the cap `422` with `details.reason`
  `STORAGE_FULL` and the message, no figure, audited on the
  `media_asset`; and a photo refused at `READY` `200` with `status`
  `REJECTED` and the constant reason, no figure.
