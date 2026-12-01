# API Changes — PT-3a

Caps and the usage figure, with no enforcement yet (ADR-0198).
Production readiness, part 2, a launch-gate milestone. **No
migration**, no setting, no route and no response shape change.

## What changes

- **No HTTP change.** No route reads the figure, refuses on it or shows
  it. Refusing uploads is PT-3b1's and PT-3b2's, refusing a video start
  PT-4's, the figure PT-5a's and the notices PT-5c's.
- **`@app/domain`, pricing.** `CustomerPlan.includedStorageBytes`:
  50e9, 200e9 and 500e9 bytes for Standard, Premium and Enterprise
  (ADR-0053 Decision 4, Q14, Q15); `STORAGE_BYTES_PER_GB` is 10^9.
- **`@app/domain`, storage quota (new).** `storageStanding(usage, cap)`
  answers `UNDER`, `WARN_80`, `WARN_90` or `FULL`;
  `admitsUpload(usage, declared, cap)` answers whether a photo fits;
  `storageUsageFromSum(bigint)` and `countedPhotoBytes(photo, status)`
  serve the two readers; `StorageUsageReader` is the port.
  `storageStanding`, `admitsUpload` and `storageUsageFromSum` throw
  `INTERNAL_ERROR` on a byte count they cannot trust;
  `countedPhotoBytes` validates nothing.
- **`@app/database`.** `createStorageUsageReader(db)` reads one
  organization's usage in one statement (ADR-0198 Decision 1).
- **`@app/domain/testing`.** `InMemoryStorageUsageReader`, and
  `InMemoryMediaAssetRepository.rowsOf(organizationId)`, test-only.
- **Owner calls 1 and 2 are unanswered.** A photo rejected in analysis
  review counts as `READY`; a `FAILED` photo counts 0 (ADR-0198
  Decision 5).

## Tests

- `packages/domain/src/pricing/customer-pricing.test.ts`: each plan's
  cap in bytes, and the catalog held to ADR-0053 Decision 4's table as
  the ADR file states it.
- `packages/domain/src/storage-quota/quota.test.ts`: the standing at
  0, 79.99%, a byte below 80%, 80%, 89.99%, 90%, 99.99%, 100% and past
  it; integer comparison on a small cap; an upload exactly to the cap
  and a byte over; every invalid count failing closed; what each photo
  status counts.
- `packages/domain/src/testing/in-memory-storage-usage.test.ts`: the
  in-memory reader's sum, a deleted Property, another organization and
  a row filed under another organization than its Property's.
- `tests/integration/storage-usage.db.test.ts`, on PostgreSQL: each
  photo status, both kinds of `REJECTED`, a requested deletion, a
  deleted Property's `READY` photo and an archived one's, NULL sizes
  (Q12), two delivered jobs on one project counting the newer one's
  current version only, an old version, a Clean Master and a scene
  output not counted, tenant isolation through photos and through
  `video_projects`, a photo and a project filed under another
  organization than their Property's counting for neither, and a sum
  past 2^31.
