# ADR-0211 — A photo whose image processing fails has its original deleted

Status: Accepted (PT-2d, 2026-12-02). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). It builds the
owner's answer to Owner call 2(b), recorded in ADR-0207. No migration.
ADR-0196, ADR-0197, ADR-0200, ADR-0201 and ADR-0207 are not edited.

## Context

Before PT-2d a `FAILED` photo kept its `original.bin`, not counted
(Q7, ADR-0198 Decision 5). ADR-0196 Decision 4 states the bound: one
photo's retries overwrite its own original, while each new `FAILED`
photo adds one of up to 25 MiB, bounded only by the per-account
`UPLOAD` limit. A customer can make files fail on purpose.

The owner answered Owner call 2(b) yes on 2026-12-02 (ADR-0207): when
image processing fails, the original is deleted and the upload panel
sends its kept file again through a new link; after a scanner outage,
which no customer can cause, the original is kept; neither counts.

## Decision 1 — What "processing failed" is, in code

`AssetService.completeUpload` is the only writer of a photo's
`FAILED`, through `fail`, from two places:

- **Processing failed:** `ImageProcessor.process` rejects. The reason
  is `IMAGE_NOT_PROCESSED_REASON`, "Image could not be processed". The
  original is deleted.
- **Scanner outage:** the scanner throws or answers anything but
  `CLEAN` or `INFECTED` (ADR-0163). The reason is
  `SCAN_NOT_COMPLETED_REASON`, "Malware scan could not be completed".
  The original is kept.

The two strings are the ones written before PT-2d, now named
constants. A size, type or dimension refusal is `REJECTED`, already
deleted by ADR-0196. A storage error while writing the derivatives
throws and leaves the photo `PROCESSING`, not `FAILED` (unchanged).

A rejection by the processor is taken as the image's whatever its
cause. The production processor runs in the web process: `sharp`, in
`SharpImageProcessor`, wired by `apps/web/src/lib/adapters.ts`, so an
outage of another service cannot cause one. A rare
transient failure there costs the customer a second send of the file
the panel still holds, not the photo.

## Decision 2 — Status first, then the original, as PT-2b does

`fail` writes `FAILED` first. Only where it won its write and the
image could not be processed, it deletes the original through the same
helper and key as a refusal (ADR-0196 Decision 1). A write that loses
to a deletion request deletes nothing.

- **A failed delete still returns the `FAILED` photo**, never a 500
  (ADR-0196 Decision 2). One `ERROR` line gives the constant message
  "A failed photo's original could not be deleted", the code
  `ORIGINAL_NOT_DELETED` and the asset's id: never the key, never the
  storage error.
- **The audit entry** `asset.failed` becomes `{ reason,
  originalDeleted }`, the outcome of the delete (ADR-0196 Decision 3).
  After a scanner outage it stays `{ reason }`.

## Decision 3 — How a later reader knows the original is gone

No new column, as PT-2b added none. The row says it: `FAILED` with
the reason `IMAGE_NOT_PROCESSED_REASON`. Its `storageKey` still names
`original.bin`, as a refused photo's does, so a reconciliation can
find a leftover. The audit entry says whether the delete succeeded.
The domain's `mustSendAgain(asset)` reads the row. The reason's text
is therefore a stored state marker: it is never reworded without a
backfill of the rows that carry it.

## Decision 4 — Trying again is a new upload

- **Completion is refused.** `completeUpload` of such a photo answers
  `VALIDATION_FAILED` with `SEND_AGAIN_MESSAGE` before the plan, the
  place, the cap or the store is read, and changes nothing. It holds
  even where the delete failed, so an original meant to be gone is
  never processed again. Like the status refusal before it, it is not
  an audited `asset.upload_refused`: for an organization with no plan,
  the retry route still refuses and audits the missing plan.
- **Retry is unchanged.** `retryUpload` moves `FAILED` back to
  `PENDING_UPLOAD`, admitted against the cap by the declared size
  (ADR-0200), deletes any original, and signs a new link (ADR-0197
  Decision 4). A leftover goes there. Deleting an absent object
  succeeds in every store.
- **The completion's answer gains `sendAgain`**, true for such a
  photo. The panel's Retry then asks the retry route and sends the
  kept file. After a scanner outage the panel still checks the stored
  bytes again, sending nothing, as before.
- **Photos failed by an earlier build** with this reason kept their
  original. Their completion is now refused too, and a retry deletes
  the original before it signs. No backfill deletes the others.

## Decision 5 — Neither counts

Q7, as built: the usage read counts a `FAILED` row 0 (ADR-0198
Decision 5). Nothing changes here. The database test holds it for both
causes.

## Risks

- **`storage.objects.delete`** (ADR-0196, Risks): the web identity
  now uses it on every processing failure too. Without it each such
  original stays, logged and audited as not deleted, and is never
  processed again.
- **A delete with no time limit** sits on one more answer path. No
  limit is set here; a deadline goes to the owner (`TODO.md`,
  "Decide how long a put, a delete...").
- **A retry from elsewhere between the status and the delete.**
  `fail` writes `FAILED`, then deletes `original.bin`. In that gap a
  second tab or a direct call can retry, sign a link for the same key
  and store a new file, which the late delete removes. The panel's own
  Retry cannot, as it appears only once the completion has answered.
  It is recoverable: the next completion answers "Uploaded object was
  not found in storage", nothing is charged, and a further Retry sends
  the file again. If instead a slow delete lands after that second
  completion, the photo is `READY` with its kept original gone and
  still counted: extra storage counted, the photo still works from its
  derivatives, and nothing leaks or is charged. Both need a second
  retry inside the gap. A refused upload has no such gap, as a
  `REJECTED` or `QUARANTINED` photo cannot be retried.
- **Rolling back past PT-2d** keeps the original of each photo that
  fails processing again, uncounted, the bound Owner call 2(b) closed
  (`TODO.md`, "Name the releases production must not roll back
  past").

## Consequences

- ADR-0196 Decision 4's bound now applies to a scanner outage only.
- Leftovers, from a failed delete or a crash between the status and
  the delete, go to the operator reconciliation of `TODO.md` ("Open
  in PT-2b"): it is to walk these `FAILED` rows too.
- Not decided here: physical deletion and restore (ADR-0207, Owner
  call 1), and the bucket's soft delete and versioning (ADR-0196).
