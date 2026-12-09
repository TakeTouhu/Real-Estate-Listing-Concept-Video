# API Changes — PT-12a1

Upload lifecycle writes check the row's time stamp. Production
readiness, part 2. **No HTTP API change**: no route, request,
response, stored value, audit entry, application permission or
setting changes, and no migration. ADR-0231 records the CTO's call
C-1 of 2026-12-09.

## The repository

- `MediaAssetRepository.updateIfCurrent` takes an optional third
  argument, `expectedUpdatedAt`. Given, the write matches the row's
  `updatedAt` as well as its status, so a write made from an old
  snapshot loses once another attempt has written the row, even at the
  same status. Omitted, the write is as before; analysis review's
  `READY` to `REJECTED` write omits it.
- `updateIfCurrentWithinCap` takes `expectedUpdatedAt` after the
  expected status, and `readyWithinCap` after the row; both require
  it. Under the organization's lock, a row whose stamp moved on is the
  lost race, `null`, before any sum (ADR-0200).
- The PostgreSQL repository and the in-memory twin both compare it, to
  the millisecond.

## The upload path

`completeUpload` and `retryUpload` pass, on every lifecycle write, the
`updatedAt` of the row they last read or won, the rejection, quarantine
and failure writes included. A request that loses answers the existing
refusal, `VALIDATION_FAILED`, "This asset changed or deletion was
requested while the operation was in progress", and deletes no original.
Nothing abandons a row yet (PT-12a2), but other attempts can already
write a photo while a request on it runs, back to the status that
request read: a Retry writes it at `PENDING_UPLOAD` again, and a
Complete can end it at `FAILED` again. A request whose photo another
attempt wrote between its read and its next write now answers this
refusal at that write, even when the row is back at the status it read,
where before it went on from its old snapshot. The one exception is
another attempt's write in the same millisecond as the write before it,
which leaves the stamp unchanged (ADR-0231 Decision 3). A request whose
photo no other attempt wrote in between answers as before.

## Tests

`tests/integration/lifecycle-stamp.db.test.ts` (the `database` job):
a stale stamp loses in each of the three writes, before any sum where
admitted, and the current one wins; an old request still scanning,
after its photo ended `FAILED` and was tried again by Complete or by
Retry with new bytes, loses whether its scan ends `CLEAN` or
`INFECTED`, and the new attempt quarantines the file and deletes its
original. `packages/domain/src/property/property.test.ts`: the twin's
compare, every write of the upload path passing the stamp of the row
as it stands, and a Retry inside a pending photo's Complete making the
Complete answer the refusal. Existing callers in the tests pass the stamp where
the signature requires it.

## CI

No workflow change. Still 13 checks. No `CHANGELOG.md` entry, as for
the other PT milestones.

Not here: the setting, the abandonment and the owner's age, states
and text (PT-12a2), and its database tests (PT-12a3).
