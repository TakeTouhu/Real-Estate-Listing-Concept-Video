# ADR-0196 — An upload's rejected or quarantined original is not kept

Status: Accepted (PT-2b, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). The third of the
launch-gate milestones PT-1 to PT-5. No migration.

## Context

The product owner's answer Q17 of 2026-11-27, recorded in ADR-0194
Decision 4, is that an upload's quarantined or rejected original is
not kept and not counted (tentative). ADR-0194 Decision 5 says Q17 can
change only for files uploaded after the change, and that this ADR is
to say so.

Before PT-2b every upload's `original.bin` stayed in the bucket, a
quarantined file's too (`TODO.md`, "Open in RD-11b"; 4 of 4 in the
lab). Two writers make a photo `REJECTED`: the upload's completion
(`AssetService.completeUpload`, through `reject`; it writes
`QUARANTINED` through `quarantine`) and analysis review's rejection
(`analysis-service.ts`). Q17 was asked about the first.

## Decision 1 — Status first, then the original

The CTO's call C12. Once `reject` or `quarantine` has written its
status, it deletes the photo's original, then audits. The key is built
from the row's organization, Property and id (`buildAssetStorageKey`,
variant `original`), the key every upload link is signed for. This
covers every upload rejection (over the size limit, a type not allowed,
an image too small or too large) and a quarantine by the scanner.

- **A refusal that loses its write deletes nothing.** If a deletion
  was requested meanwhile, the row is no longer this call's; the call
  answers as before, and the original stays with the row.
- **No generation can need the original.** Such a photo never reached
  `READY`: completion starts only from `PENDING_UPLOAD` or `FAILED`,
  and a `READY` photo cannot re-enter the upload (ADR-0029 §6).
  So the concern of `TODO.md`'s physical-deletion item does not apply
  (inferred from the state machine).

## Decision 2 — A failed delete still returns the photo

The CTO's NIT for PT-2b (critique T6). The status is already written,
so a 500 would leave the panel offering a Retry that the server then
refuses ("Only pending or failed uploads can be retried"). The
completion answers as before, with the `REJECTED` or `QUARANTINED`
photo.

- **Logged** at `ERROR`, by the web app's structured logger
  (component `assets`): the constant message "An upload's refused
  original could not be deleted", the code `ORIGINAL_NOT_DELETED` and
  the asset's id. Never the key, which names the organization and the
  Property, nor the storage error, which can carry a key or a
  credential. `ERROR`, because the leftover needs an operator.
- **The leftover** goes to an operator reconciliation command in the
  data-lifecycle plan (`TODO.md`, critique K11). The row still names
  the original (its `storageKey`), so a walk of `REJECTED` and
  `QUARANTINED` rows can find it.

## Decision 3 — The audit says whether the original went

`asset.rejected`'s metadata becomes `{ reason, originalDeleted }`, and
`asset.quarantined`, which had none, gets `{ originalDeleted }`.

The value is the outcome: `true` when the delete succeeded, `false`
when it failed. A constant `true` (the plan's wording) would be false
in exactly the case an operator must find, so the audit records what
happened, which adds no rule. The audit is therefore written after the
delete. It carries no key and no size. A crash between the delete and
the audit leaves the refusal unaudited, as a crash between the status
and the audit already did.

## Decision 4 — What is kept

- **A `READY` photo's original stays**: an original counts while
  stored (Q4).
- **A `FAILED` photo's original stays**, not counted (Q7), until Owner
  call 2(b) is answered. The bound, which corrects the plan's O3: one
  photo's retries overwrite its own `original.bin` (the key does not
  change), while each new `FAILED` photo adds one, of up to 25 MiB,
  bounded only by the per-account `UPLOAD` limit
  (`RATE_LIMIT_UPLOAD`, 1000 a day by default).
- **A photo rejected in analysis review keeps every file** (the CTO's
  decision 4; Owner call 2(a) is pending). That rejection writes the
  status only and deletes nothing.

## Decision 5 — A change to Q17 affects future files only

A deleted original cannot be brought back. If the owner changes Q17,
to keep such originals for a while say, only files uploaded after the
change are affected (ADR-0194 Decision 5, critique K11).

## Not decided here

- **A link written again.** Until PT-2c the storage `PUT` reads no
  row, so within its 600 s the same link can store the object again
  after a rejection, under a `REJECTED` or `QUARANTINED` row that
  counts nothing. PT-2c refuses that `PUT` (the CTO's decision 1(a));
  the residue it leaves is for PT-2c's ADR.
- **Owner call 2**, both parts.
- **The bucket's soft delete and versioning.** With either on, a
  deleted original is still kept, and billed, until its retention
  lapses (`TODO.md`, "Open in RD-3a"); decided with the first
  deployment.

## Risks

- **The web identity's `storage.objects.delete`.** The web account
  has been listed with it since RD-3a (`docs/migration-notes.md`), but
  used it only to discard derivatives after a lost race. It now uses
  it on every quarantine and every upload rejection. PT-10's
  least-privilege accounts must grant it; without it every such
  original stays, logged and audited as not deleted.
- **A delete with no time limit.** The delete sits on the answer path
  of every upload rejection and quarantine, and the adapter gives a
  delete no limit (ADR-0156 Decision 3). A store that never answers
  holds the completion after the status is written, and the panel's
  Retry is then refused. No limit is set here: a deadline goes to the
  owner (`TODO.md`, "Decide how long a put, a delete...").
- **Malware samples are no longer kept** for investigation. The owner
  chose this (Q17).

## Consequences

- `AssetService` takes a required `log`. Tests that expect no leftover
  pass `noLeftoverOriginal`, which fails the call on any line.
- The production-mode spec asserts that the quarantined file's
  original is gone and each `READY` photo's is there, instead of
  printing the count; its files now print nothing.
