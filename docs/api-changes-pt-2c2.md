# API Changes — PT-2c2

One upload link, one write (ADR-0197). Production readiness, part 2:
the second half of PT-2c, the CTO's decision 1; PT-2c1 added the
storage port's create-only write. **No migration**, no setting and no
new route.

## What changes

- **`PUT /api/storage/upload?token=…`** stores the body only for a
  photo that waits for it: a row with the link's key, `PENDING_UPLOAD`,
  no deletion requested, and a Property not deleted. Any other case
  (`READY`, `REJECTED`, `QUARANTINED`, `FAILED`, `DELETION_PENDING`, a
  deleted Property, no row) answers `401` with the body an expired link
  gets: `{ "error": { "code": "UNAUTHENTICATED", "message": "Invalid or
  expired upload token" } }`. Nothing is stored.
- **A body larger than the declared size** (the `sizeBytes` the link
  was asked for) answers the existing `413`,
  `{ "error": { "code": "VALIDATION_FAILED" } }`, and stores nothing. A
  row from before PT-2a, with no declared size, keeps the 32 MiB cap.
- **An object already stored at the link's key** answers `409`,
  `{ "error": { "code": "VALIDATION_FAILED" } }`, and is kept
  unchanged. A link writes once.
- **A failure to read the row or store the bytes** answers `500` with
  the error envelope, `{ "error": { "code": "INTERNAL_ERROR",
  "message": "Unexpected error", "requestId": …, "details": {} } }`,
  logged with that request id. Before, it was the framework's own
  `500`.
- **Unchanged:** the token check and its `401`s, an empty body (`422`),
  the 32 MiB cap (`413`), and the success answer
  `{ "ok": true, "bytes": n }`.
- **`POST /api/assets/{assetId}/retry`** deletes the photo's stored
  `original.bin`, if any, before it signs the new link, so the new link
  can write. Its answer is unchanged. If the delete fails, no link is
  signed and the route answers `500`: "Unexpected error" on Cloud
  Storage, the store's own internal-error message on the development
  shared folder. A later retry is allowed.
- **The upload panel** is unchanged. A `PUT` refused with `409`, `401`
  or `413` shows "Upload failed with status N" and offers Retry, which
  asks for a new link for the same photo.
- **Audit:** none added. The link and the completion are audited as
  before; a refused `PUT` is not (CTO call C5).

## Tests

- `tests/api/storage-routes.test.ts`, "one link, one write", through
  the route with the real `AssetService`: a second `PUT` while pending
  (`409`); a `PUT` after `READY`, after `REJECTED`, after `QUARANTINED`,
  after `DELETION_PENDING`, to a deleted Property and with no row
  (`401`, as an expired link); a body larger than declared (`413`). Each
  leaves the stored object as it was. A retried link writes. A failure
  answers the error envelope's `500`.
- `packages/domain/src/property/property.test.ts`: the retry deletes
  the original once its CAS has won and before it signs; a retry
  refused at its status check, and one that passes it and loses its
  CAS, delete and sign nothing; a failed delete signs nothing. A row
  with deletion requested but still `PENDING_UPLOAD` takes no bytes; a
  row with no declared size keeps only the route's cap.
- `apps/web/src/app/properties/[propertyId]/upload-panel.test.tsx`: a
  `409` shows its status and Retry asks a new link.
- `tests/integration/media-asset-byte-facts.db.test.ts`: the lookup by
  key, within the organization only, on PostgreSQL.
