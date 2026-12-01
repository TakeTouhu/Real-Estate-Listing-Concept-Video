# ADR-0195 — A photo keeps its declared, original and thumbnail sizes

Status: Accepted (PT-2a, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). The second of the
launch-gate milestones PT-1 to PT-5. Migration 36,
`00000000000036_media_asset_byte_facts`.

## Context

The storage cap (ADR-0053 Decision 4) needs each photo's bytes. The
product owner's answers of 2026-11-27, recorded in ADR-0194 Decision 4,
say what counts: an original while stored (Q4), a thumbnail (Q5,
tentative), a photo in progress by its declared size (Q7), and a photo
from before the quota by its normalized size only (Q12).

Before PT-2a a photo's row kept one size, `sizeBytes`: the original's at
`UPLOADED`, overwritten by the normalized copy's at `READY`. The size an
upload link was asked for was checked against 25 MiB and dropped. The
original's size was lost at `READY` and the thumbnail's never written.

## Decision 1 — Three columns, nullable

`media_assets` gains `declaredSizeBytes`, `originalSizeBytes` and
`thumbnailSizeBytes`, each `INTEGER NULL` with a CHECK that a value is
above 0. NULL passes the CHECK. No upper bound is in the CHECK: the
25 MiB limit stays in the service, and `INTEGER` holds any file the
32 MiB storage `PUT` accepts.

- **Declared**: the size the upload link was asked for, written when
  the row is made and never after. `updateIfCurrent` leaves it out of
  the columns it writes, as it leaves out `deletionRequestedAt`, and
  the in-memory repository carries it over from the stored row.
- **Original**: the uploaded object's size, written with `sizeBytes` at
  `UPLOADED` and kept through `READY`, a rejection or a failure. An
  empty object has none and keeps NULL; the storage `PUT` refuses an
  empty body, so only another writer could leave one.
- **Thumbnail**: the thumbnail's size, written at `READY`.
- **`sizeBytes` keeps its meaning**, so nothing that reads it changes.

A retried link keeps all three. A completion after a retry writes the
new original's size. A photo rejected in analysis review keeps its
sizes: the review's write changes only the status, which leaves PT-3a
able to count such a photo as `READY` until Owner call 2(a) is
answered (the CTO's decision 4).

## Decision 2 — A declared size is a safe positive integer

CTO call C13. `POST /api/properties/{id}/assets/upload-url` refuses a
`sizeBytes` that is not a safe positive integer (1.5, 2^53) with its
existing answer, as it already refused 0, a negative number and a
string. `AssetService.requestUpload` refuses the same values with
`VALIDATION_FAILED`, after the plan (ADR-0194) and before the size
limit, so no row is made and no link signed.

## Decision 3 — Rows from before keep NULL

The migration writes no data. Every existing row keeps NULL in all
three columns, which counts as 0: a `READY` photo from before counts
its normalized size only (Q12), and an in-progress one counts nothing
until it completes. A row the previous build makes during a rolling
deploy has no declared size either. A completion the previous build
handles during that deploy, whichever build made the row, writes
neither the original's nor the thumbnail's size. If it takes the photo
to `READY`, that photo keeps NULL in both for good and counts its
normalized size only, an undercount like Q12's. If it leaves the photo
`FAILED`, a later completion by the new build writes both sizes
(Decision 1); until then the photo counts as a `FAILED` row does,
which PT-3a decides. There is no production data yet
(the CTO's Q12 note), so this is development data and the length of a
rollout; `TODO.md` holds the item.

## Not decided here

- **Nothing counts the sizes yet.** The usage read, the caps and the
  standing rule are PT-3a's; refusing an upload over the cap is
  PT-3b1's and PT-3b2's.
- **Owner calls 1 and 2** stay pending. PT-2a stores the sizes of every
  photo whatever its status; which of them count is PT-3a's, under the
  fail-closed behaviour the CTO's decisions name.
- **The storage `PUT`** still reads no row. Holding a body to its
  declared size is PT-2c's (the CTO's decision 1(b)).

## Consequences

- Migration 36 is the first that ADR-0193's rules judge: no explicit
  transaction, and a "Safe with the previous build" line in its
  `docs/migration-notes.md` section. The previous build survives it:
  it neither reads nor writes the new columns, and Prisma names the
  columns it selects and writes.
- Dropping thumbnails from the count (Q5 is tentative) changes the
  usage query only; the column stays.
- Every migration tripwire now counts 37 folders and names migration
  36 as the newest.
