# ADR-0200 — The storage cap is admitted under the organization's lock at the upload link

Status: Accepted (PT-3b1, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). A launch-gate
milestone of PT-1 to PT-5. No migration.

## Context

ADR-0053 Decision 4 blocks new uploads at 100% of the plan's storage.
The product owner's Q3 (ADR-0194 Decision 4) refuses an upload when
usage plus its declared size passes the cap. ADR-0198 built the usage
read, the caps and `admitsUpload`, and refused nothing. ADR-0199 gave
the read an index, measured at 102 to 175 ms through Prisma on a large
organization.

A check made by reading the sum and then writing lets two requests near
the cap pass together. The CTO chose option A for the launch gates
(CTO call C2): the organization's row locked, the sum, the write, in
one transaction. The CTO's split gives PT-3b1 the upload link and a
`FAILED` photo's retry; PT-3b2 the rest.

## Decision 1 — Two locked writes

`MediaAssetRepository` gains two methods:

- `createWithinCap(input, capBytes)`, which `requestUpload` uses in
  place of `create`.
- `updateIfCurrentWithinCap(asset, expectedStatus, admittedBytes,
  capBytes)`, which `retryUpload` uses for a `FAILED` photo in place of
  `updateIfCurrent`.

Each runs one READ COMMITTED transaction:

1. `SELECT 1 FROM "organizations" WHERE "id" = $1 FOR NO KEY UPDATE`.
   For `updateIfCurrentWithinCap` only: the photo's row is then checked
   for `expectedStatus` and no deletion request, and a row that moved
   on, such as by a second retry of the same photo that waited on the
   lock, is the lost race (`null`) before any sum. Summed, the first
   retry's bytes would answer it `STORAGE_FULL` instead.
2. The usage read of ADR-0198, through the transaction client.
3. `admitsUpload(usage, bytes, cap)`; if false, `STORAGE_FULL` and
   nothing is written.
4. The write: the repository's own `create` or `updateIfCurrent`, built
   on the transaction's client, as the review transaction builds them.

A second request waits at step 1 and, at READ COMMITTED, sums with the
first one's row committed: the same pattern as the invitations' seats
(ADR-0135). `FOR NO KEY UPDATE` leaves the `KEY SHARE` that a foreign
key takes free, so an audit entry or a Property of the same
organization is written without waiting. No advisory lock is taken, so
the cost admission's lock order is untouched. A conditional update
that loses its race answers `null`, as `updateIfCurrent` does, and its
transaction commits nothing.

The in-memory repository runs its capped writes one at a time on a
promise chain and sums its own photos, or what an
`InMemoryStorageUsageReader` handed to it counts.

## Decision 2 — The plan and the cap are read first

The lock covers only the sum and the write (the CTO's NIT for PT-3b1).
`assertPlan` now returns the subscription it found. The cap is the
catalog's `includedStorageBytes` for its plan (ADR-0198 Decision 2),
read before the transaction; a plan the catalog does not hold is
`INTERNAL_ERROR`. The order of `requestUpload` is unchanged up to the
write: permission, reach, plan (`NO_PLAN` first, ADR-0194), declared
size, the Property's places, then the locked write.

## Decision 3 — Which writes are admitted

- **The upload link**, by its declared size (Q3, Q7).
- **A `FAILED` photo's retry**, by its declared size. A `FAILED` photo
  counts 0 (ADR-0198 Decision 5) and the retry makes it
  `PENDING_UPLOAD`, which counts its declared size.
- **A `PENDING_UPLOAD` photo's retry** is never refused for space: it
  already counts, and the retry adds nothing.

A `FAILED` photo with no declared size, from before PT-2a, is checked
against 25 MiB (`maxFileSizeBytes`), the most its link can store and
still complete; the plan names no figure for it, and the CTO confirmed
this one. The 25 MiB is checked,
not held: the retried row still has no declared size, so it counts 0
while in progress (ADR-0198 Decision 1) and is counted only once
`READY`, when its normalized copy and thumbnail may take it past
25 MiB.

## Decision 4 — The refusal

`VALIDATION_FAILED` (422) with `details.reason` `STORAGE_FULL` and the
message "This photo would take the organization past its storage limit,
so it was not uploaded." No usage figure is in the answer: a member who
uploads may not see it (Q10). The refusal itself still tells that
member the space left is below the size declared, so near the cap a few
requests can narrow it down (inferred), bounded by the `UPLOAD` limit,
the audit trail and the Property's places (`TODO.md`). No sentence
about deleting photos, since no customer can delete one before PT-3c.

The refusal is audited as `asset.upload_refused` (Q13, CTO call C5),
after the refused transaction has returned, having written nothing. Its
metadata is exactly `{ reason, propertyId, declaredSizeBytes }`, with
no usage or cap bytes, because `audit.view` is grantable (the CTO's NIT
T11). `declaredSizeBytes` is the size the request named: NULL for a
retried row from before PT-2a. The link's refusal names the Property;
the retry's names the photo. Both are bounded by the per-account
`UPLOAD` limit, which the route counts first.

## Decision 5 — The upload panel asks for links one at a time

The panel asked for every chosen file's link at once. It now asks for
each once the one before has answered, on a promise chain with no
timer, so files chosen together do not all wait on one organization's
lock (the CTO's NIT for PT-3b1). The sending and the checks may still
overlap. A refused link shows the server's message on that file, with
no Retry, since no photo was made.

## Decision 6 — No pool size and no transaction limit are set

Prisma's defaults apply: its interactive transaction's wait for a
connection and its time limit (inferred: 2 s and 5 s), and its pool.
Twenty links asked at once of PT-3a2's large organization, measured
locally, all wrote, the last after 3.1 s in each of two runs
(`docs/migration-notes.md`, "PT-3b1"). No limit was hit, so no new
deadline goes to the owner. The bound on the read's time and the
lock's wait stays the owner's (`TODO.md`, "Open in PT-3a2").

## Decision 7 — Owner calls 1 and 2 are unanswered

The usage read is ADR-0198's: a photo rejected in analysis review
counts as `READY`, so the organization's next upload near the cap is
refused (the CTO's decision 4, tested on PostgreSQL); a `FAILED` photo
counts 0.

## Not decided here

Built in PT-3b2, not here:

- **Completing a `FAILED` photo** (`asset-service.ts`, the first CAS of
  `completeUpload`), still admitted without the lock. It is to be
  admitted by the larger of its declared size and its bytes (CTO call
  C7).
- **Admission at `READY`** (the CTO's decision 3): the photo's final
  size, original + normalized + thumbnail, under the lock.
- **The completion backstop** for an original larger than declared
  (CTO call C6).

Also open:

- **The Property's 20 places** are still counted outside the lock
  (ADR-0165). The plan made closing that race optional; it is not in
  this milestone.
- **The video start's block** (PT-4) and the notices (PT-5c).

## Consequences

- An organization at its cap gets no new upload link and no retry of a
  `FAILED` photo through `POST /retry`; another organization is
  unaffected. The panel's Retry of a `FAILED` photo does not call it:
  it re-runs the completion, which is admitted in PT-3b2.
- One organization's links and `FAILED` retries are serialized for the
  length of the usage read. Its audit entries, Properties and other
  rows that only refer to it are not; an invitation, which takes the
  same lock (ADR-0135), and an update of the organization's own row
  wait for the usage read.

## Risks

- **Rolling the app back past PT-3b1** reopens uploads past the cap.
  PT-10's release procedure and G2's rollout are to name it (`TODO.md`).
- **A slower read lengthens every wait.** The first read after a cold
  start took 671 ms in PT-3a2; were twenty links at once to wait on
  reads that slow, they would pass Prisma's limits (inferred), and the
  calls past them fail as `INTERNAL_ERROR`, writing nothing.
- **A smaller host reaches a limit sooner.** Prisma's default pool
  scales with the host's CPUs, so on a smaller web host the 2 s wait
  for a connection is the first limit reached (inferred); this feeds
  the owner's bound (`TODO.md`, "Open in PT-3a2").
- **Until PT-3b2**, completing a `FAILED` photo and a photo's final
  size can still take usage past the cap.
