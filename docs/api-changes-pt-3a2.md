# API Changes — PT-3a2

The storage usage read measured on a large organization, and its index
(ADR-0199). Production readiness, part 2, a launch-gate milestone.
**Migration 37**; no setting, no route and no response shape change.

## What changes

- **No HTTP change.** No route reads the usage figure yet (ADR-0198).
- **`packages/database/src/storage-usage-reader.ts`.**
  `storageUsageStatement(organizationId)` returns the usage read's
  statement as a `Prisma.Sql`; `createStorageUsageReader` runs it. The
  statement is unchanged. It is not exported from `@app/database`: only
  the measurement imports it, from the module.
- **Database.** `media_assets_usage_idx` on `media_assets`, built
  `CONCURRENTLY` by migration `00000000000037_media_asset_usage_index`
  (`docs/migration-notes.md`, "PT-3a2").

## Tests

- `tests/integration/storage-usage-large.db.test.ts`, on PostgreSQL,
  opt-in with `MEASURE_LARGE_ORGANIZATION=1`: seeds 600,000 photos and
  60,000 delivered jobs across 21 organizations, asserts the large
  organization's figure and another's, and prints the plan and the
  times. CI's `pnpm run test:db` skips it.
- `tests/migrations/rules.test.ts` judges migration 37. The migration
  tripwires count 38 folders and name migration 37 as the newest.
