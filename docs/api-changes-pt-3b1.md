# API Changes — PT-3b1

The storage cap admitted under the organization's lock at the upload
link and at a failed photo's retry (ADR-0200). Production readiness,
part 2, a launch-gate milestone. No migration and no setting.

## What changes

- **`POST /api/properties/{propertyId}/assets/upload-url`.** Refused
  when the organization's usage plus `sizeBytes` would pass its plan's
  cap: `422`, `VALIDATION_FAILED`, `details.reason` `STORAGE_FULL`,
  message "This photo would take the organization past its storage
  limit, so it was not uploaded." No row is made and no link signed.
  The route still refuses a malformed `sizeBytes` before the service is
  reached; the service then checks `NO_PLAN`, the size, the 25 MiB
  limit and the Property's 20 places first, in that order.
- **`POST /api/assets/{assetId}/retry`.** The same refusal for a
  `FAILED` photo, by its declared size (25 MiB for a row from before
  PT-2a, which has none, checked but not held). The row is left as it
  was. A `PENDING_UPLOAD` photo's retry is never refused for space.
  The upload panel's Retry of a `FAILED` photo does not call this
  route: it re-runs `POST /api/assets/{assetId}/complete`, which is
  admitted in PT-3b2.
- **No figure in any answer.** Neither the usage nor the cap is sent.
- **Audit.** Each refusal writes `asset.upload_refused` with metadata
  exactly `{ reason: "STORAGE_FULL", propertyId, declaredSizeBytes }`;
  `resourceType` `property` for a link, `media_asset` for a retry.
- **Unchanged.** `POST /api/assets/{assetId}/complete`, the storage
  `PUT` and every other route. Completing a `FAILED` photo and the
  admission at `READY` are PT-3b2's.
- **Upload panel.** It asks for each chosen file's link once the one
  before has answered, and shows a refusal's message on its file. The
  `PUT`s and checks may overlap.
- **Domain.** `MediaAssetRepository.createWithinCap` and
  `updateIfCurrentWithinCap`, the `STORAGE_FULL` constant and
  `STORAGE_FULL_UPLOAD_MESSAGE`. `InMemoryMediaAssetRepository` gains
  `measureUsageWith(reader)` for tests.

## Tests

- `packages/domain/src/property/property.test.ts`: a file up to the
  cap passes and one byte past is refused, with no row and no link; two
  links raced, one written; a `FAILED` retry refused and admitted; a row
  with no declared size admitted by 25 MiB; a pending retry never
  refused; `NO_PLAN` before the cap.
- `tests/api/property-reach-routes.test.ts`: the link's answer and
  audit at the cap; a pending photo's retry still served; another
  organization links while this one is full.
- `tests/integration/storage-admission.db.test.ts`, on PostgreSQL: a
  link and a `FAILED` retry raced near the cap write one row; the lock
  leaves an audit entry and a Property insert unblocked, and is taken
  while another transaction's audit entry is open; another
  organization's figure is not counted; a photo rejected in analysis
  review still counts and the next upload is refused.
- `tests/integration/support/contend.ts`: `until` and `contend` moved
  unchanged from `invitations.db.test.ts`, which imports them; no new
  timer.
- `tests/integration/storage-usage-large.db.test.ts`, opt-in: twenty
  links at once on the large organization, timed.
- `upload-panel.test.tsx`: links asked one at a time; the refusal shown.
