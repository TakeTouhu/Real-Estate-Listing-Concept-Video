# ADR-0203 — A video start is refused when the organization's storage is full

Status: Accepted (PT-4, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). A launch-gate
milestone of PT-1 to PT-5. No migration. The CTO's split table named
ADR-0201 for it (the plan ADR-0200); the numbers moved with the ADRs
merged before it.

## Context

ADR-0053 Decision 4 blocks "new uploads and generation" at 100% of the
plan's storage. The owner's Q3 (ADR-0194) refuses a video start when
usage is already at or above the cap, and Q16 lets videos already
admitted continue. ADR-0198 defines usage and the caps, and ADR-0200
and ADR-0201 enforce the cap on uploads. ADR-0200 and ADR-0201 left
the video start's block to PT-4.

`GenerationStartService` is the only way to start a video. Its `start`
opened the Unit period (`renewEntitlementPeriod`) before it answered
`NO_PLAN`, so a refusal placed beside `NO_PLAN` would have opened a
period first (the critique's T14 and K9).

## Decision 1 — Where the start judges the cap

In `start`, after the storyboard, quality, route and length checks,
in this order:

1. The subscription is read through the existing `subscriptions`
   dependency. No row, or a plan whose start is still ahead, answers
   `NO_PLAN`, as before.
2. Usage is read, without the organization's lock (CTO call C3).
3. At or above the cap, the start answers `STORAGE_FULL`.
4. Only then is the Unit period opened, and the commit asked.

So a `STORAGE_FULL` refusal opens no period, reserves nothing and
writes no job; its audit entry (Decision 4) is its only write.

`offer` answers `{ kind: "STORAGE_FULL" }` at the same point: after
`NO_PLAN`, before the Units are judged. It still only reads.

A replay of a start that committed is answered `ALREADY_STARTED`
before any of this, as before, and a project with a video in progress
or delivered is answered `VIDEO_EXISTS`: a video already admitted is
never refused for space (Q16).

## Decision 2 — What "full" means

Full is `storageStanding(usage, cap) === "FULL"`, that is
`usage >= cap` in integers (ADR-0198, CTO call C4). At 99.99% a start
is made; at 100% it is refused. This is the uploads' own boundary: an
upload declares at least one byte, so `admitsUpload` refuses every
upload once usage reaches the cap.

Both numbers are the uploads' own:

- **Usage** is `createStorageUsageReader`'s one statement (ADR-0198,
  ADR-0199), run outside any transaction. The start passes no
  `excludingAssetId`: only the admission at `READY` uses it
  (ADR-0201).
- **The cap** is the plan's, from the catalog. The lookup
  `AssetService` made privately moves to the storage-quota module as
  `planStorageCapBytes`, and both services call it. A plan the catalog
  does not hold is `INTERNAL_ERROR`, as for uploads.

The start adds no bytes when admitted, and taking the organization's
row lock here would break the commit's lock order, whose cost-admission
advisory lock is outermost. So an upload that commits at the same
instant can let one start through just under 100% (CTO call C3). Its
delivered video can then take usage past the cap; ADR-0201 already
accepts that videos admitted continue.

## Decision 3 — What the customer is told

No usage or cap figure is shown or returned, as for uploads (Q10).

- The start page's offer: "This organization's storage is full.
  Videos can be started once space is freed."
- A start refused: "This organization's storage is full. Nothing was
  started." The route lands on the start page with it, as it does for
  every other refusal.

English, like the rest of the UI (CTO call C17).

## Decision 4 — The refusal is audited; the offer is not

A refused `start` writes one `generation.start_refused` entry
(Q13, CTO call C5):

- on the `video_project`, with the project's id;
- with the metadata `{ reason: "STORAGE_FULL", videoProjectId }`, and
  no usage or cap bytes, since `audit.view` is grantable (the CTO's
  NIT T11).

The metadata keeps `videoProjectId` as the plan names it, although the
resource names the project too.

It is written once per refused start, after the reads and before
anything else. A failed audit write fails the start, which has
written nothing else. A database error there reaches the route as an
unexpected failure, as any other database failure in the start does,
not as the start page's "could not be confirmed" text; a retry is
safe.
The RD-8 `GENERATION_START` limit counts each start, refused ones
included, before the service (ADR-0173), so it bounds these entries.
The offer is a page read and is not audited.

## Decision 5 — Scope

- The block covers the only start path that exists today,
  `GenerationStartService`. The web app builds it only with the test
  provider's route kit (ADR-0111), never in production, so the block
  protects development now and the production start later (G5).
- Videos already admitted continue (Q16). The worker, the launch and a
  disclosure or logo recomposition are untouched.
- Whether ADR-0053 Decision 4's block applies to a paid regeneration
  (`admitUserRegeneration`, which has no caller outside its
  repository) and to a charged disclosure or logo recomposition is
  open (the critique's T10 and K3; ADR-0194 Decision 7). Each takes a
  position when it is built (`TODO.md`).
- Authorization is unchanged: `video.generate`, `unit.consume` and the
  Property's reach are checked before the plan or usage is read, so a
  member out of reach learns nothing of either.

## Decision 6 — The owner's open calls

Owner calls 1 and 2 are unanswered. The start uses the interim the
CTO's decisions name (ADR-0198 Decision 5):

- A photo rejected in analysis review counts as `READY` (Owner call
  2(a)). For it this interim fails closed (the CTO's decision 4).
- A `FAILED` photo's kept original counts 0, Q7 as written (Owner call
  2(b)), with the bound ADR-0196 states. Content whose deletion is
  requested, or whose Property is deleted, counts 0 though its bytes
  stay stored (Owner call 1, Q6).

So the start's figure is the uploads' own, and it changes with theirs
when the owner answers. Nothing here depends on the answers.

## Not decided here

- The 80/90/100 notices and the usage figure (PT-5a, PT-5c).
- The paid regeneration's and the charged recomposition's positions
  (Decision 5).
- A start blocked only by space shows no way to free it on the start
  page; deleting is on the Property page (ADR-0202).

## Consequences

- An organization at or above its cap starts no new video. Its videos
  in progress continue and deliver.
- Each start and each start page reads usage once more, without a lock
  (not measured beyond PT-3a2's read).
- `StartOffer` and `StartGenerationOutcome` gain the kind
  `STORAGE_FULL`.

## Risks

- **Proven in development only.** Production has no start until G5;
  the block is tested in unit, route and PostgreSQL tests through the
  web app's own composition.
- **One start just under 100%** can pass beside a concurrent upload
  (Decision 2).
