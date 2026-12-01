# ADR-0194 — No plan, no upload; the owner's launch-gate answers

Status: Accepted (PT-1, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). The first of the
launch-gate milestones PT-1 to PT-5. No migration.

**Records the product owner's answers Q1 to Q17 of 2026-11-27, and
changes the scope of ADR-0053 Decision 4 (Q11, Decision 6).**

## Context

On 2026-11-26 the product owner made two rules required before
production uploads open: an organization without a plan or contract
cannot upload, and each organization has a storage cap
(`docs/production-readiness-completion.md`, "The product owner's
decisions of 2026-11-26"). The CTO then sent seventeen questions with a
proposal for each (`/mnt/project-files/cto/part2/launch-gate-questions-ja.md`).
On 2026-11-27 the owner answered "案どおり" (as proposed) to every
proposal as written, the tentative values of Q5, Q14 and Q17 included.
No repository document held those answers before this ADR, so later
ADRs cite them from here.

Before PT-1, `AssetService.requestUpload`, `retryUpload` and
`completeUpload` read no plan; an organization with none could upload.

## Decision 1 — No plan, no upload

An organization **has a plan** when its `organization_subscriptions`
row exists (CTO call C1). A plan whose start is still ahead is a plan
(Q1). Contract end, lapse and suspension are not handled (Q2), so
`Organization.status` stays unenforced. A Property is created with no
plan (Q3a).

The plan is checked in three places, each after the permission
(`asset.upload`) and the Property's reach, so a member out of reach
learns nothing of the plan, and before any photo row is written, any
link signed or any byte read (only the refusal's audit row is written):

- `requestUpload`: before the size and place checks; no row is made
  and no link signed.
- `retryUpload`: after its status check; the row is not reset and no
  link signed.
- `completeUpload`: after its status check and before the bytes are
  read, for a `PENDING_UPLOAD` row and a `FAILED` row alike. It is a
  backstop: it stops a link the previous build signed during a rolling
  deploy, a `FAILED` row tried again, and, once Q2 is decided, a plan
  that ends.

The storage `PUT` reads no row, so it is not checked; the bytes it
stores are never processed without a plan. PT-2c is to make it
row-aware.

## Decision 2 — The refusal

Each refusal is `VALIDATION_FAILED` (HTTP 422) with `details.reason`
`NO_PLAN` and the text "This organization has no plan yet, so photos
cannot be uploaded. VTaVision sets it up when your contract starts."
It is English, like the rest of the UI (CTO call C17), in the voice of
the Units page's "no plan" card.

The upload panel shows the text, as it shows any refusal. A completion
refused for `NO_PLAN` did not read the stored bytes, so the panel's
Retry checks them again, as after a rate limit, instead of asking for a
new link. Hiding the upload control is PT-5c's.

## Decision 3 — Refusals are audited

Each refusal writes `asset.upload_refused` before it is answered (Q13;
CTO call C5): for a link, resource `property` and the Property's id;
for a retry or a completion, resource `media_asset` and the photo's id.
Metadata is `{ reason: "NO_PLAN", propertyId, operation }`, `operation`
being `request`, `retry` or `complete`. Showing a refusal or a warning
is not audited (Q13). PT-3b1 is to add the storage refusal to the
same action.

## Decision 4 — The owner's answers

"Built in" names the milestone that builds each answer. Only PT-1 is
built here; every later milestone named in the column is planned.

| Q | Answer (2026-11-27) | Built in |
| --- | --- | --- |
| Q1 | A plan is a contract that exists; upload before its start date is allowed | PT-1 |
| Q2 | Contract end, lapse and suspension are not handled now; the billing plan decides | none |
| Q3a | Creating a Property needs no contract | PT-1 (unchanged) |
| Q3 | An upload is refused when usage plus this file exceeds the cap; a video start when usage is already at or above it | PT-3b1, PT-3b2, PT-4 |
| Q4 | Originals count while stored | PT-2a, PT-3a |
| Q5 | Thumbnails count (tentative) | PT-2a, PT-3a |
| Q6 | Trash and deleted Properties' content do not count | PT-3a |
| Q7 | READY photos count, and photos in progress by their declared size; rejected, quarantined and failed do not | PT-3a |
| Q8 | Each project's current delivered video counts | PT-3a |
| Q9 | Warnings in the app first, on every screen opening; email later | PT-5c |
| Q10 | The 90% warning to everyone who can upload; the usage figure to OWNER, ADMIN and BILLING | PT-5a, PT-5c |
| Q11 | The +50 GB block leaves the launch gates for the billing plan | Decision 6 |
| Q12 | Photos from before the quota count their normalized size only | PT-3a |
| Q13 | Refusals are audited; showing a warning is not | PT-1, PT-3b1, PT-3b2, PT-4 |
| Q14 | 1 GB = 10^9 bytes (tentative) | PT-3a |
| Q15 | Enterprise is 500 GB, fixed for now | PT-3a |
| Q16 | At 100%, videos already admitted continue | PT-4 |
| Q17 | Quarantined or rejected originals are not kept and not counted (tentative) | PT-2b |

ADR-0053 Decision 4 fixes the caps (50, 200 and 500 GB), the 80%, 90%
and 100% behaviour, and keeps preview, download and delete possible at
100%. Q4, Q5 and Q17 refine what ADR-0052 Decision 17 counts and
keeps: an original counts while stored, a thumbnail counts, and an
upload's quarantined or rejected original is not kept.

## Decision 5 — Tentative values stay changeable

The owner left Q5, Q14 and Q17 to the CTO's tentative values, and the
question sheet promised they could change later. So:

- **Q5** is to be one term of the usage query (PT-3a): dropping
  thumbnails would change that term only. PT-2a is to store the
  thumbnail's size all the same.
- **Q14** is to be the catalog's cap constants (PT-3a): 1 GiB would
  change those numbers only.
- **Q17** can change only for files uploaded after the change: a
  deleted original cannot be brought back. PT-2b's ADR is to say so.

## Decision 6 — Q11 changes ADR-0053 Decision 4's scope

ADR-0053 Decision 4 puts the repeatable +50 GB block in initial-release
scope. Q11 takes it out of the launch gates and moves it to the billing
plan, in the words of the proposal the owner approved (translated):
"take it out of the pre-launch rules and move it to the billing plan".
Uploads open (G3) without it. Until it is built, an
organization at 100% is to free space only by deleting (PT-3c).
`docs/UXFlow.md`, "Purchases, plan changes and cancellation", says an
`ADMIN` uploading at the storage limit "is told that a billing user
must purchase capacity". With no block there is nothing to purchase,
so that sentence waits for the block; what the 100% refusal says is
PT-3b1's and PT-5c's. ADR-0053 is not edited.

## Decision 7 — Q16, and only Q16

Q16 is recorded only as "videos already admitted continue". The
question asked about waiting videos only. No owner rule is recorded
here for a paid regeneration or a charged disclosure or logo
recomposition; whether ADR-0053 Decision 4's block applies to them is
open, and PT-4 is to record it in `TODO.md`.

## Not decided here

- **Owner call 1** (launch deletion with four departures from ADR-0052
  Decision 17) and **Owner call 2** (photos rejected in analysis
  review; photos whose processing failed) are pending. Neither touches
  PT-1. Until they are answered the later milestones build the
  fail-closed interim behaviour the CTO's decisions name, never the
  proposals as if answered.
- The other CTO calls (C2 to C20) are recorded in the ADR of the
  milestone that builds each.

## Consequences

- Every customer needs a plan provisioned by an operator before they
  can upload (`pnpm --filter @app/ops provision-subscription`; the
  plan's row PT-9).
- Rolling the app back past PT-1 reopens the gate; PT-10 and G2 must
  name PT-1 as "do not roll back past".
- `AssetService` takes a required `subscriptions` reader, so a build
  site that misses it fails to compile. The six test build sites are
  given a plan: `everyOrganizationHasAPlan()`, a reader holding
  `subscriptionFor(…)`, or a reader whose plan a test can take away.
- The browser test tries an upload before the plan is provisioned and
  sees the refusal.
