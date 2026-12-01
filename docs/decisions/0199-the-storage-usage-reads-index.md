# ADR-0199 — The storage usage read's index

Status: Accepted (PT-3a2, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). A launch-gate
milestone of PT-1 to PT-5. Migration 37.

## Context

ADR-0198 Decision 1 reads an organization's storage usage in one
statement on every read. PT-3b1 is to run it under the organization's
row lock, so its time is how long that organization's uploads wait.
ADR-0198 left the cost unmeasured and the index, if one is needed, to
PT-3a2 (the CTO's NIT R9). The CTO's decisions for PT-1 to PT-5 give an
index its own ADR, since ADR-0198 is merged (T8), and prefer one that
Prisma can express (CTO call C11).

## Decision 1 — The measurement

`tests/integration/storage-usage-large.db.test.ts` seeds one
organization of 10,000 Properties with 20 photos each (every hundredth
Property deleted) and two delivered jobs per Property's project, among
twenty other organizations of 1,000 Properties each. It prints
`EXPLAIN (ANALYZE, BUFFERS)` of `storageUsageStatement`, the very text
the reader runs, and the time of ten reads through Prisma, and asserts
the figure. It runs only with `MEASURE_LARGE_ORGANIZATION=1`, so CI's
database job skips it. The times are recorded in
`docs/migration-notes.md` ("PT-3a2"), not asserted; the plans there,
each forced, cold and warm, came from `psql` as written there.

Without an index the photo part reads table pages almost only: the
whole of `media_assets` by a sequential scan (its 30,000 pages, 29,808
of them from outside shared buffers), or, once a connection switches to
the generic plan, one index probe and its table rows per Property.
Through Prisma the first five reads took 122 to 144 ms and the next
five 239 to 288 ms, since Prisma prepares the statement and PostgreSQL
plans it generically from the sixth run on.

## Decision 2 — The index

`media_assets_usage_idx` on `media_assets` holds every column the read
takes from a photo: `organizationId`, `propertyId`, `status`,
`deletionRequestedAt`, `thumbnailKey`, `declaredSizeBytes`,
`originalSizeBytes`, `sizeBytes`, `thumbnailSizeBytes`. The read then
scans the index alone (no heap fetch where the visibility map is set).
All nine are key columns: Prisma declares it as an `@@index` with
`map: "media_assets_usage_idx"`, so the schema drift check sees it and
needs no exception. No `INCLUDE`, which Prisma cannot express.
`organizationId` leads, so both plans read the organization's range of
it, as measured: the custom plan by a parallel index-only scan, the
generic plan by one index-only scan hash-joined to the Properties.

Migration `00000000000037_media_asset_usage_index` builds it with
`CREATE INDEX CONCURRENTLY`, alone in its file, with no explicit
transaction (ADR-0193). A failed build leaves an INVALID index of the
name, to drop before the migration runs again.

With it, the same seed read in 102 to 175 ms through Prisma, the
generic plan included (two runs of ten).

## Decision 3 — The statement as a value

`storageUsageStatement(organizationId)` in
`packages/database/src/storage-usage-reader.ts` returns the statement,
and the reader runs it, so a measurement explains the text the reader
runs. The statement is unchanged. It stays out of `@app/database`'s
index: the measurement imports it from the module, and every other
caller reads through the reader and its fail-closed conversion.

## Not decided here

- **The video part.** It now costs as much as the photo part, or more.
  On the custom plan it scans `generation_jobs` and
  `generation_deliverable_compositions` sequentially; on the generic
  plan it probes `generation_jobs_videoProjectId_idx` and the
  compositions' `deliverableVersionId` key once per project (9,900
  loops each). Both sort 19,800 rows and spill 3,368 kB to disk at the
  default `work_mem` of 4 MB (`TODO.md`, "Open in PT-3a2").
- **The older index** `(organizationId, propertyId, status)` is a
  prefix of this one. Whether to drop it is left alone (`TODO.md`,
  "Open in PT-3a2").
- **No time bound** is set on the read or on PT-3b1's lock: a value
  would be the owner's.

## Consequences

- One more index to maintain on every photo write. `status` was already
  indexed, so a status change was never a HOT update; a change of a size
  or of the thumbnail key now is not one either.
- On the seed, the large organization's range of the index is 6,692
  pages, against a table of 30,000.

## Risks

- **The custom plan is slower with the index.** A connection runs it
  for its first five reads. Warm, it took 165 ms against 139 without
  (the photo part 62 against 54). Cold, after a restart with the
  operating system's cache dropped, the photo part took 533 ms against
  290: the index pages are read out of order, the table's in sequence.
  Through Prisma the first five reads took 102 to 175 ms with the index
  against 122 to 144 without. On the generic plan, which a connection
  settles on from its sixth read, the index wins warm and cold.
- The visibility map decides how many heap fetches remain; on a table
  autovacuum has not reached they come back. Measured after `VACUUM`.
- One machine (4 vCPU, `shared_buffers` 128 MB) and one seed. A
  production database may differ; nothing here measures one.
