# API Changes — PT-2a

The sizes a photo keeps (ADR-0195). Production readiness, part 2, the
second launch-gate milestone. **One migration** (36,
`00000000000036_media_asset_byte_facts`); no setting, audit action or
response shape changes.

## What changes

- **`POST /api/properties/{propertyId}/assets/upload-url`** refuses a
  `sizeBytes` that is not a safe positive integer, such as `1.5` or
  `9007199254740992` (2^53), with its existing answer: HTTP 422,
  `VALIDATION_FAILED`, "organizationId, filename, and sizeBytes are
  required". It already refused 0, a negative number, a string and a
  missing value. As before, the body is checked before the per-account
  `UPLOAD` limit counts, so such a request is not counted.
- **The size asked for is stored** as the photo's `declaredSizeBytes`
  when its row is made, and never changed after.
- **Completion keeps two more sizes**: `originalSizeBytes`, the
  uploaded object's size, from its first step on, and
  `thumbnailSizeBytes` at `READY`. `sizeBytes` is unchanged: the
  original's size at `UPLOADED`, the normalized copy's from `READY` on.
- **No response carries the new sizes.** The link, completion and retry
  routes answer exactly as before.
- **Unchanged:** the 25 MiB limit and where it is checked, the storage
  `PUT` (its 32 MiB cap and its refusal of an empty body), retry,
  download, the plan gate (ADR-0194) and every audit entry. Nothing
  counts the sizes yet (PT-3a).

## Tests

- `packages/domain/src/property/property.test.ts`, "the sizes a photo
  keeps": the link stores the declared size; `READY` keeps the
  original's and thumbnail's sizes with `sizeBytes` still the
  normalized copy's; a photo rejected after upload keeps its original's
  size and no thumbnail's; an empty object keeps NULL; a failure, a
  retry, a second file and a write naming another declared size leave
  the declared size as it was; 1.5, 0, -1, NaN, Infinity and 2^53 are
  refused with no row and no link.
- `tests/api/property-reach-routes.test.ts`, "the upload link's declared
  size": the route refuses 1.5, 0, -1, 2^53, a string and null, signing
  nothing and making no row, and stores a whole number.
- `tests/integration/media-asset-byte-facts.db.test.ts`: the three
  columns round-trip through the Prisma repository; `updateIfCurrent`
  does not write the declared size; each CHECK refuses 0 and -1 and
  accepts NULL and 1.
- The migration tripwires count 37 folders and name migration 36 as
  the newest; ADR-0193's rules judge migration 36.
