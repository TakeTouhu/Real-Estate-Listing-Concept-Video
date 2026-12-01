# ADR-0202 — A member deletes a photo or a Property

Status: Accepted (PT-3c, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). A launch-gate
milestone of PT-1 to PT-5 (the CTO's decision 5: a gate, not an
option). No migration. The CTO's split table named ADR-0200 for it;
the numbers moved with the ADRs merged before it.

## Context

ADR-0053 Decision 4 keeps delete possible at 100%, and the owner
answered Q6 and Q11 on the premise that deleting frees space: with no
+50 GB block at launch (ADR-0194 Decision 6), deleting is the only way
out of 100%. No customer could delete anything. The domain already had
both deletions, tested but reached by no route:
`AssetService.requestDeletion` (`asset.delete`, Property-rooted reach,
idempotent, audited as `asset.deletion_requested` on every request)
and `PropertyService.remove` (`property.delete`, reach, the Property
`DELETED`, each photo `DELETION_PENDING`, audited once as
`property.deleted`; a second call answers `NOT_FOUND`, ADR-0101).

## Decision 1 — Two routes, as a group's deletion is

`POST /api/assets/{assetId}/delete` and
`POST /api/properties/{propertyId}/delete`: a POST to `…/delete`, not
the DELETE verb (the CTO's decision 5, K10, R6). Each mirrors
`POST /api/organizations/{id}/groups/{groupId}/delete` in its origin
check first (ADR-0174), a signed-out visitor sent to `/login`, and a
`303` to a page with a fixed code, never a name. Unlike it, their paths
do not name the organization, so they read `organizationId` from a form
field, as `POST /api/properties` does; the photo's form also names
`propertyId`, the page to land on. An id over 64 characters is answered
as gone before any service is asked, as group deletion's `deleteGroup`
does (`GROUP_ID_MAX_LENGTH`, 64; the download route bounds its ids the
same). A failure that is not a refusal
is logged by its error code alone.

**No rate limit**, as for a group's deletion (CTO call C19).
`RateLimitedAction` has no deletion kind; choosing a value would be the
owner's.

## Decision 2 — The domain's rules, unchanged

The routes call the two methods as they are; no domain code changes.
`OWNER`, `ADMIN`, `MANAGER` and `CREATOR` hold both permissions by
template; `VIEWER` and `BILLING` do not, and are refused. Reach is
Property-rooted (ADR-0052 Decision 10): `OWNER` and `ADMIN` the whole
organization, a `MANAGER` its groups' Properties, a `CREATOR` those it
is responsible for. Out of reach, missing and another organization's
are answered alike. Nothing authorizes by creator or uploader.

- A photo is deleted in **any status** (CTO call C18), so one stuck in
  progress can be freed. Asked again, it answers the same and is
  audited again: two people asked.
- A Property's second deletion lands as "Property not found", with no
  second entry, as the Property page answers a Property it cannot find.

## Decision 3 — The Property page

Each photo has a closed "Delete…" form, and the Property a "Delete
Property…" one; opening it is the confirm step, which says what is
deleted and that it cannot be restored. Each is shown only to a member
whose effective permissions hold `asset.delete` or `property.delete`,
as the video pages decide `video.generate`; the route still decides. A
photo asked to be deleted is no longer listed. After a Property's
deletion the member lands on the dashboard with "The Property was
deleted." English copy (CTO call C17).

## Decision 4 — Storage and videos

- **Storage.** Usage already leaves out a photo whose deletion was
  requested and everything under a `DELETED` Property (ADR-0198, CTO
  call C8), even after a partial loop. No usage code changes; the
  route tests check that the figure drops.
- **Videos.** A deleted Property's waiting job ends and its Unit is
  released by the existing ADR-0099 to ADR-0103 paths. A database test
  (the test provider's route kit) deletes the Property through
  `PropertyService.remove`, twice, runs the launch runner twice, and
  finds the job ended once, one `RELEASED` event and the balance back.
  It held without a fix.
- **A photo deleted while its video generates.** Deleting one photo
  of an active Property is now a path customers reach. Before its
  scene's attempt is sent, preparation refuses a photo whose deletion
  was requested as `ASSET_UNRECOVERABLE`, a terminal refusal
  (ADR-0026), so the attempt ends `CANCELLED_PRE_SUBMISSION` and
  Transaction K fails the job and releases its Unit (ADR-0097
  Decision 2, ADR-0083; ADR-0052 Decision 19). Nothing new is built
  for it, and an attempt already sent is left as it was.

## Decision 5 — One commit for a Property's deletion, next

`remove` writes the status, then each photo, then the audit entry,
each on its own (`TODO.md`, found writing ADR-0101). A failure between
them leaves photos unmarked, which count nothing under a `DELETED`
Property (C8), or no `property.deleted` entry, and a retry answers not
found. That item asked for a proposal before a route deletes a
Property. The CTO decided, when PT-3c merged, that the three writes
become one transaction in the next milestone, PT-3c2, before PT-4. It
is an integrity fix, not a product change: a member sees the same
outcome. Nothing is deployed, so no customer reaches the gap meanwhile.

The confirm copy promises only what the build does: the Property and
its photos are deleted; neither it nor its videos count toward
storage; videos not finished are stopped and their Units returned. It
does not say a delivered video is deleted (Departure 2).

## Departures, pending Owner call 1

PT-3c, as built, differs from ADR-0052 Decision 17 in four ways:

1. **No customer restore.** Decision 17 promises 30-day trash
   recovery.
2. **A deleted Property cannot be previewed or downloaded from its
   pages.** Decision 17 says trashed content can be, when authorized.
   This holds for the pages only: those under `/properties/{id}`
   answer a deleted Property as not found, but
   `POST /api/video-projects/{id}/download` still signs a link to its
   delivered video, which counts nothing (C8), as `download.test.ts`
   asserts, and the storyboard paths stay open (`TODO.md`, "Decide
   what a deleted Property's existing video projects allow"). PT-3c
   leaves that rule as it is, undecided.
3. **Deleted bytes stay stored, uncounted, beyond 30 days.** No
   physical deletion exists (`TODO.md`); building it needs a
   scheduler, which ADR-0054 Decision 7 blocks.
4. **A video is freed only by deleting its Property.** Project
   deletion (ADR-0052 Decision 16) is unbuilt.

**CTO proposal:** accept all four for launch; restore, trash preview,
project deletion and physical deletion come with the trash lifecycle.
The owner has not answered; it is needed before G3, not before
building. What is built is a one-way marker that keeps every byte and
row, so either answer stays reachable; if the answer is no, the trash
lifecycle becomes a launch gate.

## Not decided here

- **A photo under a deleted Property.** A direct post deleting one
  answers `photo-deleted` and audits again, since the asset's reach
  does not read the Property's status, while the Property's route
  answers a deleted Property as not found. Whether such a photo should
  answer as gone is left open (`TODO.md`).
- **The restore's quota position** (K5): refuse at 100%, or admit under
  the organization lock. The owner decides when restore is built.
- **"Delete photos to free space."** The `STORAGE_FULL` refusal keeps
  its PT-3b1 text; adding the sentence is left to PT-5c's notices.

## Consequences

- An organization at 100% can free space by deleting.
- Each request is in the audit trail, by the member who asked.

## Risks

- **Rolling the app back past PT-3c** removes customer deletion, so an
  organization at 100% cannot free space. PT-10 and G2 are to name it
  beside PT-1, PT-2c, PT-3b1 and PT-3b2 (the CTO confirmed, when PT-3c
  merged; `TODO.md`).
- **No undo.** Until the trash lifecycle, a mistaken deletion is
  repaired only by an operator from the kept rows and bytes
  (inferred: no tool exists).
- **Videos of a deleted Property** stop at once; the customer starts
  them again after any later restore (ADR-0099).
