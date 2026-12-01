# ADR-0201 — A photo's completion is admitted against the storage cap

Status: Accepted (PT-3b2, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). A launch-gate
milestone of PT-1 to PT-5. No migration.

## Context

ADR-0200 admitted the upload link and a `FAILED` photo's retry under
the organization's row lock, and handed three things to PT-3b2 ("Not
decided here"): completing a `FAILED` photo (CTO call C7), the photo's
final size at `READY` (the CTO's decision 3, which withdrew O6), and
the completion's backstop for bytes larger than declared (CTO call
C6). ADR-0197 left the same backstop to this milestone. ADR-0198
defines usage: an in-progress row counts its declared size, a `FAILED`
row 0, a `READY` row original + normalized + thumbnail, and a
`REJECTED` row with a thumbnail key as `READY` (the analysis review's
rejection, until Owner call 2(a)).

A link admits a photo by its declared size. The normalized copy is a
re-encoded JPEG of up to 2560 px, so a small original can end much
larger (the critique's K2). Without a check at `READY`, an organization
near 0% could end at a multiple of its cap.

## Decision 1 — Bytes past the declared size, before the first write

When the photo's row has a declared size and the stored bytes are more
than it, the photo is `REJECTED` with "The file is larger than the size
declared when its upload started" (CTO call C6), through the existing
rejection: the status first, then its original deleted (Q17,
ADR-0196), then `asset.rejected` with `{ reason, originalDeleted }`.

It runs right after the bytes are read and before the first
conditional write, from `PENDING_UPLOAD` or `FAILED`. So no row is
written `UPLOADED` holding more bytes than it declared, and a `FAILED`
row's admission (Decision 2) never reaches a size above its declared
one. It is the same path, audit and answer as the size and type
rejections, which follow the first write. A declared size is at most
25 MiB, so the 25 MiB check after the first write is now reached only
by a row with no declared size, from before PT-2a; a larger file with a
declared size is answered with this text instead.

## Decision 2 — Completing a FAILED photo (CTO call C7)

A `FAILED` photo counts 0, and its completion makes it `UPLOADED`,
which counts its declared size. So its first write goes through
`updateIfCurrentWithinCap` (ADR-0200), admitted by the larger of its
declared size and its bytes. After Decision 1 that is its declared size
where it has one, and its bytes where it has none (the critique's T12:
the bytes are in hand, so no 25 MiB stand-in is needed, unlike the
retry's). The cap is read once the plan is found, before the bytes are
read, for every completion: a plan the catalog does not hold is
`INTERNAL_ERROR` there too.

Refused, the answer is PT-3b1's: `VALIDATION_FAILED` (422),
`details.reason` `STORAGE_FULL`, `STORAGE_FULL_UPLOAD_MESSAGE`, and
`asset.upload_refused` with `{ reason, propertyId, declaredSizeBytes }`
on the `media_asset`. The row stays `FAILED`, nothing is processed, and
its original stays, uncounted (ADR-0196 Decision 4, Owner call 2(b)).
A row that moved on while the call waited is the lost race (`null`),
as before. A `PENDING_UPLOAD` photo's first write is unchanged: it
already counts.

## Decision 3 — The final size, admitted at READY

`MediaAssetRepository.readyWithinCap(ready, capBytes)` is the
`PROCESSING` to `READY` write. It runs as ADR-0200's capped writes do:
one READ COMMITTED transaction locks the organization's row
`FOR NO KEY UPDATE`; a row no longer `PROCESSING`, or whose deletion
is requested, is the lost race (`null`) before any sum; then it refuses
when

```text
usage without this photo's row + original + normalized + thumbnail > cap
```

The three sizes are what `countedPhotoBytes` counts for the `READY`
row. Equal to the cap is admitted, as `admitsUpload` rules (Q3).

**Without this row, by its id.** The usage read takes an optional
photo id, and the statement then adds `AND a."id" <> $id` to its photo
part. That leaves out exactly what the statement counts for the row,
whatever it is: its declared size, or 0 where it has none, where its
deletion is requested, or where its Property is deleted. Subtracting
the declared size instead would state those conditions a second time,
outside the one statement, and drift silently when Owner call 2 changes
the rule. Only this write asks for the exclusion; with no id the
statement's text is unchanged, byte for byte (the fragment is added at
the end of a line, and a test holds it), so PT-3a2's measured plan
stands for every other caller. The added filter was not measured on
PT-3a2's seed. The in-memory readers skip the row by the same id.

## Decision 4 — A photo refused at READY

- It becomes `REJECTED` through the same rejection, from its
  `PROCESSING` snapshot, so with **no thumbnail key**. ADR-0198's
  branch for review rejections (a thumbnail key) never counts it: it
  counts 0 (the CTO's decision 4).
- Its reason is the constant "The processed photo would take the
  organization past its storage limit, so it was not kept." English,
  like the rest of the UI, and worded after
  `STORAGE_FULL_UPLOAD_MESSAGE`, with no figure: the CTO's call (C17).
- Its two derivatives are discarded through
  `discardUnreferencedDerivatives`, once the status is written. That
  method's authority grows by one case: besides a durable deletion
  request, an upload's `REJECTED` with no thumbnail key. Both are
  terminal: completion and retry start only from `PENDING_UPLOAD` or
  `FAILED`, and an analysis, the review's way to a `REJECTED` row, needs
  a `READY` photo, so no later writer can claim these keys. A key the
  row names is still never deleted.
- Its original is deleted after the status (Q17, CTO call C12). Once
  its `REJECTED` status is written, a failed delete of either kind is
  logged, never a 500: the original's with `ORIGINAL_NOT_DELETED`
  (ADR-0196), a derivative's with the new constant
  `DERIVATIVE_NOT_DELETED`, each with the asset's id and no key. C12
  named the original; treating the derivatives alike is this ADR's
  call. Their keys follow from the id, so a reconciliation can find
  them (`TODO.md`).
- It is audited as `asset.rejected` (Q13) with
  `{ reason, originalDeleted, code: "STORAGE_FULL" }`: the CTO's
  "reason STORAGE_FULL", beside the text. No usage or cap figure is in
  it (T11).
- `completeUpload` answers the `REJECTED` photo, as the other
  rejections do: `200` with `status` and `failureReason`. The upload
  panel already shows a rejection's reason on its file, with no Retry.

If the rejection's own write loses, because a deletion won in the
meantime, the derivatives go as when the `READY` write loses, and the
caller gets the lost-lifecycle refusal. That path keeps today's answer
to a failed derivative delete, `INTERNAL_ERROR`, and writes no
`asset.rejected`.

## Decision 5 — The owner's open calls

Owner calls 1 and 2 are unanswered. This milestone builds the interim
that fails closed: a photo rejected in analysis review still counts as
`READY`, and a `FAILED` photo counts 0 and keeps its original. The
admission at the link (ADR-0200) is unchanged: it is the reservation
that stops requests in parallel from passing together.

## Not decided here

- **The Property's 20 places** are still counted outside the lock
  (ADR-0165).
- **The video start's block** (PT-4) and the notices (PT-5c).
- **The upload panel's Retry** after a refused `FAILED` completion asks
  for a new link, which is admitted by the declared size, and sends the
  kept file again. Re-checking the stored bytes instead would be a
  panel change; none is made.
- **A bound on the lock's wait** stays the owner's (`TODO.md`).

## Consequences

- A photo never takes usage past the cap. Usage passes 100% only
  through videos already admitted (Q16).
- Each photo's completion takes the organization's lock once more, at
  `READY`, and a `FAILED` photo's twice. One organization's completions
  wait on its links and retries, and on one another, for one usage
  read each (not measured).
- A file well within its declared size can still be refused at
  `READY` when its processed copies do not fit; the customer sees the
  reason on that photo.
- **Who reads that reason** (the CTO's call when PT-3b2 merged). It is
  the photo's `failureReason`, which the Property page shows to every
  member with `property.view` on that Property: `VIEWER` by default,
  and a `BILLING` member only if granted `property.view`. That is wider
  than C14's audience for the Full notice (`OWNER`, `ADMIN` and holders
  of `asset.upload`). It stays so: the text names no figure, which is
  what Q10 keeps from members, decision 3 asks for a constant text,
  and C14 chose its audience as the people the notice stops, not as a
  secret. Every other rejection reason is shown the same way.

## Risks

- **Rolling the app back past PT-3b2** lets completions take usage past
  the cap again, by a multiple. PT-10's release procedure and G2's
  rollout are to name it (`TODO.md`).
- **A derivative left by a failed delete** is stored, uncounted and
  named by no row; only the log line and the id find it until a
  reconciliation exists.
