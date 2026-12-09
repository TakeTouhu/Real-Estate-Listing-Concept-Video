# ADR-0231 — Upload lifecycle writes check the row's time stamp

Status: Accepted (PT-12a1, 2026-12-09). The CTO's decisions for PT-12
to PT-13c of 2026-12-09, call C-1, on the feasibility review's F1 and
the security review's S1. No owner value is involved: the race is
closed within the CTO's authority. The owner's answers of 2026-12-09
to Q1 to Q6 concern later milestones. A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26. No
migration, route, stored value or audit entry changes, and CI still
runs 13 checks.

Builds on: ADR-0163 (the scan inside the request), ADR-0165 (Retry
completes a `FAILED` photo), ADR-0196 (an upload's quarantined original
is deleted), ADR-0200 and ADR-0201 (writes admitted under the
organization's lock) and ADR-0211 (a scanner outage keeps the
original).

## Context

Each write of the upload path was a compare-and-swap on the row's
status alone: `updateIfCurrent` matched `id`, `organizationId`, the
expected status and `deletionRequestedAt IS NULL`, and the two writes
admitted under the lock read the same through `stillAt`. That was
enough while only the request that owned a row moved it out of
`UPLOADED`, `SCANNING` or `PROCESSING`.

PT-12a2 adds a second writer: a photo left unfinished is to end
`FAILED`, its original kept, while its request may still run. Nothing
bounds a running request (`TODO.md`, "Decide whether a peer that
trickles bytes needs a deadline"), and Cloud Run's answer at 300 s
does not stop the handler (the research for PT-12; inferred). Complete
and Retry both start from `FAILED`, so the photo can then be tried
again and walk back through `UPLOADED` and `SCANNING` while the old
request still holds its snapshot. With the status alone, that old
request's next write wins against the new attempt's row: a `CLEAN`
scan takes it to `PROCESSING` with the old bytes, and an `INFECTED`
one quarantines it and deletes the original, which is then the
member's new upload (S1, F1). Every caller has also just replaced the
entity's `updatedAt` with the clock's, so the stamp cannot travel on
the row it passes.

## Decision 1 — The expected stamp, as its own argument

`updateIfCurrent`, `updateIfCurrentWithinCap` and `readyWithinCap`
take the expected stamp, after the expected status (after the row for
`readyWithinCap`), and put it in the `where` beside the status; the check
under the lock (`stillAt`) reads it too, so a stale stamp is the lost
race, `null`, before any sum. The two admitted writes require it, as
every caller is the upload path; `updateIfCurrent`'s is optional,
because analysis review's `READY` to `REJECTED` write shares it and
no second attempt reaches that state. A write that loses changes
nothing, as before.

## Decision 2 — Every write of the upload path passes it

In `asset-service.ts` each lifecycle write passes the `updatedAt` of
the row the request last read or won: the row it read for the first
write of `completeUpload` and `retryUpload`, then the row each
winning write returned. The rejection, quarantine and failure helpers
take the stamp as their own argument, since the first rejection
(bytes past the declared size) writes from a row whose stamp it has
already replaced. Deletion is unchanged: `requestDeletion` and a
Property's deletion win at any stamp, and every lifecycle write
already loses to them.

## Decision 3 — No migration

`updatedAt` is `timestamp(3)` and Prisma writes it on every update,
so the stamp each write returns is the one the next compares. Two
writes in the same millisecond would share a stamp, but a revival
comes at least the abandonment's age after the old request's last
write, so the two attempts of a revival never do. That bound is the
revival's alone: a Retry of a still-pending photo (Consequences) can
fall in the same millisecond as the write before it, and the request
it races then wins as it did before this change. The compare is an
equality, so a skew between hosts' clocks changes nothing.

## Decision 4 — The in-memory twin compares it too

`InMemoryMediaAssetRepository` refuses a write whose stamp differs
from the stored row's, to the millisecond, in the same three methods.
Its clock does not move by itself, so a test that races two attempts
advances it between their writes.

## Consequences

- A write from an old snapshot loses once another attempt has
  written the row, even at the same status, and its request answers
  the existing refusal, "This asset changed or deletion was requested
  while the operation was in progress". It deletes no original.
- The new attempt carries on: an infected file is still quarantined
  and its original deleted (ADR-0196).
- An old request that loses after an `INFECTED` verdict leaves only
  its `MALWARE_FOUND` warning line: it quarantines nothing and writes
  no `asset.quarantined` entry. In a Complete revival, the quarantine
  and its entry come from the new attempt's own scan of the same file.
  In a Retry revival, Retry has already deleted that file before
  signing the new link, so it is gone without a quarantine entry, and
  the new attempt scans the member's new bytes.
- Nothing abandons a row before PT-12a2, but other attempts already
  write a photo while a request on it runs, and can bring the row back
  to the status that request read: a Retry writes a photo at
  `PENDING_UPLOAD` again, whether it found it pending or failed, and a
  Complete can end it at `FAILED` again (on a scanner outage, for one).
  A request whose photo another attempt wrote between its read and its
  next write now answers the existing refusal above at that write, even
  when the row is back at the status it read, unless that other write
  fell in the same millisecond as the write before it and so left the
  stamp unchanged (Decision 3). Before, its write then matched the
  status and won: a Complete went on with the bytes it had read, and a
  Retry deleted the original and signed a new link. This change is
  intended, as C-1 asks for the check even at the same status; only a
  Retry inside a pending photo's Complete has its own service test. A
  request whose photo no other attempt wrote in between answers as
  before.

## Tests

`tests/integration/lifecycle-stamp.db.test.ts` holds, in PostgreSQL,
that a write with a stale stamp loses in each of the three methods,
before any sum where admitted, while the current stamp wins; and that
an old request still scanning, after its photo ended `FAILED` and was
tried again by Complete or by Retry with new bytes, loses whether its
scan ends `CLEAN` or `INFECTED`, while the new attempt quarantines
the file and deletes its original. `property.test.ts` holds the
twin's compare and that every write of the upload path passes the
stamp of the row as it stands, the rejections, the quarantine and
the failures included, and that a Retry landing inside a pending
photo's Complete makes the Complete answer the refusal.

## Not here

The setting, the abandonment itself in the three upload requests alone
and the owner's age, states and text (PT-12a2; C-2 to C-6, Q1 and Q2),
and its database tests (PT-12a3).
