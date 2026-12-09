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
`updatedAt` of the row they last read or won, the rejection,
quarantine and failure writes included. A request that loses answers
the existing refusal, `VALIDATION_FAILED`, "This asset changed or
deletion was requested while the operation was in progress", and
deletes nothing. Nothing abandons a row yet (PT-12a2), but two races
change today. Retry writes a `PENDING_UPLOAD` photo again at the
same status, so a Complete or a second Retry that read that pending
row before the Retry's write now answers this refusal, where before
it went on from its old snapshot. And a Complete or a Retry that read
a `FAILED` photo now answers it if another attempt took that photo
and failed it again in the meantime. Every other answer is
unchanged.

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
