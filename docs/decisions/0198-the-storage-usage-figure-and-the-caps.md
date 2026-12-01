# ADR-0198 — The storage usage figure and the caps

Status: Accepted (PT-3a, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). A launch-gate
milestone of PT-1 to PT-5. No migration.

## Context

ADR-0053 Decision 4 gives each plan a storage cap and three thresholds.
ADR-0052 Decision 17 says what counts. The product owner's answers of
2026-11-27, recorded in ADR-0194 Decision 4, refine both (Q3 to Q8,
Q11, Q12, Q14, Q15). PT-2a (ADR-0195) made each photo keep its declared,
original and thumbnail sizes. Before PT-3a nothing summed them, the
catalog held no cap and no rule compared the two.

PT-3a adds the figure, the caps and the comparisons. It enforces
nothing, serves no route and shows nothing: refusals are PT-3b1's,
PT-3b2's and PT-4's, the figure and the notices PT-5a's and PT-5c's.

## Decision 1 — What usage is

An organization's usage is a byte count derived from its rows on every
read, in one statement; no counter is kept.

Photos: each `media_assets` row of the organization whose
`deletionRequestedAt` is NULL, joined to its Property by id and
organization, where the Property is not `DELETED` (Q6). The join keeps
out a deleted Property's photos even where its delete loop stopped
half-way (CTO call C8), and a row filed under another organization
than its Property's counts for neither. An `ARCHIVED` Property is not
trash and counts.

| Photo | Counts |
| --- | --- |
| `READY` | original + normalized (`sizeBytes`) + thumbnail (Q4, Q5) |
| `REJECTED` with a `thumbnailKey` | the same as `READY` (Decision 5) |
| `PENDING_UPLOAD`, `UPLOADED`, `SCANNING`, `PROCESSING` | declared size (Q7) |
| `REJECTED` with no `thumbnailKey` | 0 (Q7, Q17) |
| `QUARANTINED`, `FAILED` | 0 (Q7; `FAILED`: Decision 5) |
| `DELETION_PENDING`, `DELETED` | 0 (Q6) |

A NULL size counts 0, so a photo from before PT-2a counts its normalized
size only (Q12). Q5 is the thumbnail term alone: dropping thumbnails
changes that term (ADR-0194 Decision 5). The photo rule is written
twice, in the Prisma reader's SQL and in `countedPhotoBytes`, which the
in-memory reader uses; a change to it, Q5's included, edits both.

Videos: for each `video_projects` row of the organization whose
Property is not `DELETED`, one video: the newest `generation_jobs` row,
by `createdAt` then `id`, with a non-null `currentDeliverableVersionId`
(`DISTINCT ON` the project). It counts its composition's
`outputSizeBytes` (Q8), NULL as 0. An older version, a Clean Master and
scene media are in columns this never reads (ADR-0052 Decision 17).
The query, not the start rule, keeps one video per project: the pointer
is per job (the CTO's NIT T5, K13).

## Decision 2 — The caps

`CustomerPlan.includedStorageBytes` is Standard 50, Premium 200 and
Enterprise 500 times `STORAGE_BYTES_PER_GB`, which is 10^9 (Q14,
tentative; 2^30 would change that constant only). Enterprise's is fixed
for now (Q15). It is the base plan's cap only: the +50 GB block left
the launch gates for the billing plan (Q11, ADR-0194 Decision 6), so
no milestone of PT-1 to PT-5 adds to it. A test reads ADR-0053
Decision 4's own table and holds the catalog to it.

## Decision 3 — The comparisons

Integers only; "at 80%" means at or above it (CTO call C4). Both
functions compare in `bigint`.

- `storageStanding(usage, cap)`: `FULL` when `usage >= cap`; `WARN_90`
  when `usage * 100 >= cap * 90`; `WARN_80` when
  `usage * 100 >= cap * 80`; otherwise `UNDER`.
- `admitsUpload(usage, declared, cap)`: true while
  `usage + declared <= cap`; refused only above it (Q3).

A video start is to be refused at `FULL` (Q3, PT-4). Usage can pass the
cap through work already admitted (Q16); the standing stays `FULL`.

## Decision 4 — Numbers fail closed

The statement's total is cast to `bigint` (CTO call C9); PostgreSQL
sums a `bigint` as `numeric`, so no sum overflows before that cast. The
domain takes the total as a safe integer or throws `INTERNAL_ERROR`,
never rounding; a missing result row throws too. The comparisons throw
`INTERNAL_ERROR` on a usage that is not a safe integer of 0 or more,
and on a cap or a declared size that is not a safe integer of 1 or
more.

## Decision 5 — Owner calls 1 and 2 are unanswered

Neither is answered. PT-3a builds the interim behaviour the CTO's
decisions name, not any proposal:

- **Owner call 2(a).** A photo rejected in analysis review keeps its
  files (ADR-0196), so it counts as `READY` does (the CTO's decision
  4). Only `READY` writes a `thumbnailKey` and an upload's refusal
  writes none, so the key tells the two `REJECTED` kinds apart. If the
  owner answers that Q17 covers review rejections, this branch goes
  and deleting their files is its own PR.
- **Owner call 2(b).** A `FAILED` photo counts 0, Q7 as written, while
  its original stays stored. The bound on what that leaves is in
  ADR-0196 and `TODO.md`.
- **Owner call 1.** Q6 is built as answered: content whose deletion is
  requested, and a deleted Property's, counts 0, though its bytes stay
  stored until physical deletion exists.

## Decision 6 — The readers

The domain port is `StorageUsageReader.usageOf(organizationId)`, in
`packages/domain/src/storage-quota/` with the comparisons. The Prisma
reader, `createStorageUsageReader`, takes a transaction client, so
PT-3b1 can read under the organization's lock. The in-memory reader
applies the same rule to the in-memory photos, with each project's
current video set directly. Each reads one organization only.

## Not decided here

- **Refusing and showing.** No path reads the figure yet.
- **The review-rejection cycle test.** The CTO's decision 4 asks for a
  DB test of upload near the cap, rejection in analysis review, then
  the next upload refused. It needs a refusal, so it is PT-3b1's, the
  first milestone that refuses an upload.
- **The cost on a large organization.** Measuring it, and an index if
  the measurement needs one, are PT-3a2's (the CTO's NIT R9).
- **Owner calls 1 and 2**, as Decision 5 says.

## Consequences

- No migration and no route or setting changes. Nothing in the web app
  or the worker builds a reader yet, so no behaviour changes.
- PT-3b1, PT-3b2, PT-4, PT-5a and PT-5c are to compare this figure
  with the catalog's cap through these two functions, not restate them.

## Risks

- The read's time is unmeasured until PT-3a2. PT-3b1 holds the
  organization's lock for its length, serializing that organization's
  uploads.
