# Database Migration Notes

Source of truth: `packages/database/prisma/schema.prisma`
Migrations: `packages/database/prisma/migrations/`

## Applying migrations

```bash
# generate the client (also runs automatically on pnpm install)
pnpm --filter @app/database run db:generate

# apply committed migrations (deploy / CI / production)
pnpm --filter @app/database run db:migrate

# create and apply a new migration during development
pnpm --filter @app/database run db:migrate:dev
```

`DATABASE_URL` must point at the target PostgreSQL database. The repository's
required checks (`pnpm check`) do **not** need a database.

*Amended in PT-8c (ADR-0192): production will not run `db:migrate`
from a checkout. It will apply the migrations with the migration image
(`packages/database/Dockerfile`), run as one job before each web
revision takes traffic; that job is PT-10's and its first run G1's.
`db:migrate` stays the command for development and CI's runner.*

## Migration history

| # | Name | Phase | Nature |
| --- | --- | --- | --- |
| 1 | `00000000000000_init` | 1 | Identity foundation |
| 2 | `00000000000001_phase2_properties_media` | 2 | Properties + media assets |
| 3 | `00000000000002_phase3a2_asset_analysis` | 3A-2a | Asset analysis results |
| 4 | `00000000000003_phase3b1a_review_state` | 3B-1a | Human-review state |
| 5 | `00000000000004_phase3c1_storyboard` | 3C-1 | Video projects + storyboard scenes |
| 6 | `00000000000005_phase3d1_review_corrections` | 3D-1 | Human review corrections |
| 7 | `00000000000006_phase4a2a_scene_generations` | 4A-2a | Scene-generation attempts |

### 1 — `00000000000000_init` (Phase 1)

Creates enums `OrganizationStatus`, `UserStatus`, `Role`, `InvitationStatus` and
tables `organizations`, `users`, `credentials`, `memberships`, `invitations`,
`sessions`, `audit_logs`.

### 2 — `00000000000001_phase2_properties_media` (Phase 2)

**Additive only. No existing column is altered, renamed, or dropped, so it is
safe to apply to a populated Phase 1 database and requires no backfill.**

Creates:

- Enums: `PropertyStatus` (`ACTIVE`, `ARCHIVED`, `DELETED`), `PropertyType`
  (`APARTMENT`, `HOUSE`, `OFFICE`, `RETAIL`, `OTHER`), `MediaAssetStatus`
  (ten upload-lifecycle values).
- Table `properties` — tenant-owned, `organizationId` FK with `ON DELETE CASCADE`.
- Table `media_assets` — tenant-owned, `propertyId` FK with `ON DELETE CASCADE`;
  unique `storageKey`.
- Indexes: `properties(organizationId, status)`,
  `media_assets(organizationId, propertyId, status)`,
  `media_assets(organizationId, sha256)`.

Nullable-by-design columns on `media_assets` (unknown until the bytes are
validated and processed): `mimeType`, `sizeBytes`, `width`, `height`, `sha256`,
`perceptualHash`, `thumbnailKey`, `failureReason`, `deletionRequestedAt`,
`retentionExpiresAt`.

**Rollback.** Because the change is purely additive, rollback is
`DROP TABLE media_assets; DROP TABLE properties;` followed by dropping the three
new enum types. Prisma does not generate down-migrations; a forward fix is
preferred in production. Dropping these tables destroys uploaded-asset metadata —
the underlying stored objects would need separate cleanup.

### 3 — `00000000000002_phase3a2_asset_analysis` (Phase 3A-2a)

**Additive only. No existing column is altered, renamed, or dropped, so it is
safe to apply to a populated Phase 2 database and requires no backfill.**

Creates:

- Enums: `AnalysisStatus` (`PENDING`, `SUCCEEDED`, `FAILED`), `RoomType`
  (the 15 values of `ROOM_TYPES` in `packages/domain/src/analysis/types.ts`).
- Table `asset_analyses` — tenant-owned via `organizationId`; `assetId` is a
  unique FK to `media_assets(id)` with `ON DELETE CASCADE`, so an asset has at
  most one analysis and deleting the asset removes it.
- Indexes: `asset_analyses(organizationId, status)`,
  `asset_analyses(organizationId, duplicateGroup)`, plus the unique index on
  `assetId`.

`detectedObjects` and `safetyFlags` are `jsonb NOT NULL DEFAULT '[]'`; the
repository always writes normalized, length-bounded arrays, never raw provider
payloads. Nullable-by-design columns (unknown until an analysis succeeds):
`roomType`, `confidence`, `qualityScore`, `brightnessScore`, `blurScore`,
`duplicateGroup`, `suggestedOrder`, `failureReason`, `reviewedBy`, `reviewedAt`.

Generated offline with
`prisma migrate diff --from-schema-datamodel ... --to-schema-datamodel ... --script`,
so the SQL is machine-generated from the committed schema rather than hand-written.

**Rollback.** Purely additive, so rollback is
`DROP TABLE asset_analyses;` followed by `DROP TYPE "RoomType"; DROP TYPE "AnalysisStatus";`.
Prisma does not generate down-migrations; a forward fix is preferred in
production. Dropping the table destroys analysis results only — uploaded assets
and stored objects are untouched, and analyses can be re-derived by re-running
the deterministic adapter.

### 5 — `00000000000004_phase3c1_storyboard` (Phase 3C-1)

**Additive only. No existing column is altered, renamed, or dropped, so it is
safe to apply to a populated database and requires no backfill.**

Creates:

- Enum `VideoProjectStatus` (`DRAFT`, `STORYBOARD_READY`, `STORYBOARD_STALE`).
- Table `video_projects`, including `compositionFingerprint` (nullable) — the
  digest of the approved-analysis input set a storyboard was composed from.
- Table `storyboard_scenes`, with `UNIQUE(videoProjectId, position)`.
- Two **composite** foreign keys from `storyboard_scenes`:
  `(videoProjectId, propertyId) → video_projects(id, propertyId)` and
  `(assetId, propertyId) → media_assets(id, propertyId)`.
- The unique keys those foreign keys require: `video_projects(id, propertyId)`
  and **`media_assets(id, propertyId)`** — the only change this migration makes
  to an existing table, and it adds an index rather than altering a column.

`storyboard_scenes` deliberately has **no `organizationId`**. Tenant scope comes
from the owning project, and the composite foreign keys make a scene whose
project and asset belong to different properties — and therefore different
organizations — impossible to insert. Enforcing that in the database rather than
in application code is the same reasoning as the Phase 3B-1a partial unique
index.

Rollback: `DROP TABLE storyboard_scenes; DROP TABLE video_projects;` then
`DROP TYPE "VideoProjectStatus";` and, if desired,
`DROP INDEX media_assets_id_propertyId_key;`. Nothing else references the new
tables, and no analysis or asset data is affected.

### 4 — `00000000000003_phase3b1a_review_state` (Phase 3B-1a)

**Additive only. No existing column is altered, renamed, or dropped, so it is
safe to apply to a populated database and requires no backfill.**

Creates:

- Enum `ReviewStatus` (`UNREVIEWED`, `APPROVED`, `REJECTED`).
- Columns on `asset_analyses`: `reviewStatus` (NOT NULL, default `UNREVIEWED`),
  `reviewNote` (nullable), `analysisRevision` (NOT NULL, default 1).
- Index `asset_analyses(organizationId, reviewStatus)`.
- **A hand-written partial unique index** (see below).

Existing rows default to `UNREVIEWED` at revision 1, which is correct: nothing
had been reviewed before this milestone.

#### The hand-written partial unique index

```sql
CREATE UNIQUE INDEX "asset_analyses_org_dupgroup_approved_key"
  ON "asset_analyses" ("organizationId", "duplicateGroup")
  WHERE "duplicateGroup" IS NOT NULL AND "reviewStatus" = 'APPROVED';
```

It makes the database authoritative for "at most one `APPROVED` analysis per
duplicate group", so two concurrent approvals of different members of the same
group cannot both succeed — the loser gets a unique violation.

**Prisma cannot express a partial index in `schema.prisma`** (`@@unique(...,
where: ...)` fails `prisma validate` on 5.22), so this statement is appended to
the generated migration by hand, under **ADR-0011 — database constraints beyond
the Prisma schema**, which sets the conditions for doing so.

Two consequences, both verified rather than assumed:

- The CI drift check still passes. `prisma migrate diff --from-migrations
  --to-schema-datamodel --exit-code` reports `No difference detected.` because
  Prisma ignores the index it cannot represent.
- **`prisma migrate dev` may generate a migration that drops this index**, since
  it is invisible to the datamodel. Inspect every future generated migration for
  a `DROP INDEX "asset_analyses_org_dupgroup_approved_key"` and remove it.

**Rollback.** Purely additive:
`DROP INDEX "asset_analyses_org_dupgroup_approved_key";`, drop the three
columns, then `DROP TYPE "ReviewStatus";`. Dropping them destroys review
decisions; the audit log retains the history.

### 6 — `00000000000005_phase3d1_review_corrections` (Phase 3D-1)

Four nullable columns on `asset_analyses` so a reviewer can correct what the
analyzer decided:

| Column | Type | Meaning |
| --- | --- | --- |
| `roomTypeOverride` | `"RoomType"` | corrected classification; null means the analyzer's stands |
| `orderOverride` | `INTEGER` | reviewer's sort priority, lower first |
| `correctedBy` | `TEXT` | actor |
| `correctedAt` | `TIMESTAMP(3)` | when |

**Purely additive.** No backfill, no index, no constraint, no change to any
existing column. `NULL` everywhere means "no human correction", which is exactly
the behaviour before this migration, so existing rows need no attention and
application code that ignores these columns keeps working. Verified applying
cleanly to an **empty** database through the full migration chain, and the drift
check reports `No difference detected.` (exit 0).

**No index, deliberately.** A correction is read as part of the analysis row
already being loaded by primary key or by the unique `assetId`, and is never
searched by.

**No constraint on `orderOverride`, deliberately.** Duplicate priorities across
rows are legitimate and resolve deterministically during ordering, and which
values are *valid* is a product rule owned by the correction service (Phase
3D-2) — the schema must not encode a rule that has not shipped. A live test
asserts that `0`, a negative, and a large priority all persist unchanged.

**The analyzer's output is untouched.** `roomType` and `suggestedOrder` keep
their values; a correction is stored beside the AI value, never over it, so the
model's answer stays recoverable and `confidence` keeps describing the value it
was produced for (ADR-0015).

**Freshness consequence, arriving in Phase 3D-3, not here.** When the
composition fingerprint payload widens to include `effectiveRoomType` and
`orderOverride`, every digest changes, so **every storyboard composed under the
old format reads stale once** and must be recomposed. That is the fail-safe
direction and needs **no data migration and no fingerprint backfill**. Phase
3D-1 changes no fingerprint and has no such effect.

**Rollback.** Purely additive:

```sql
ALTER TABLE "asset_analyses"
  DROP COLUMN "roomTypeOverride",
  DROP COLUMN "orderOverride",
  DROP COLUMN "correctedBy",
  DROP COLUMN "correctedAt";
```

Dropping them destroys any recorded corrections; the audit log (from Phase 3D-2)
retains the history. The `"RoomType"` enum is shared with `roomType` and must
**not** be dropped.

### 7 — `00000000000006_phase4a2a_scene_generations` (Phase 4A-2a)

One new enum and one new table recording **attempts to generate a scene through
a video provider**. Purely additive: no existing table, column, index, or
constraint is touched.

`SceneGenerationState` carries exactly the eight states Phase 4A-1 defined —
`QUEUED`, `SUBMITTING`, `PROCESSING`, `SUCCEEDED`, `FAILED_RETRYABLE`,
`FAILED_TERMINAL`, `SUBMISSION_UNKNOWN`, `CANCELLED`. No database-only state
exists.

#### This table records money, and the schema reflects that

A `scene_generations` row can represent a paid external call. Three decisions
follow from that, and each is the opposite of the default a schema generator
would pick.

**The video-project foreign key is `ON DELETE RESTRICT`, not `CASCADE`.** Every
other child in this schema cascades; this one deliberately does not. A future
physical deletion path must resolve retention policy for paid-attempt history
*deliberately*, rather than discovering that a cascade nobody thought about
erased it. It is fail-closed, and it changes **no current behaviour**: property
removal today is a soft delete (`status = 'DELETED'`, assets to
`DELETION_PENDING`), and nothing in the product physically deletes a property or
a video project. Recorded as a TODO — before physical deletion ships, the product
must define retention/archive behaviour for generation history.

**`sourceStoryboardSceneId` has no foreign key.** `StoryboardService.compose`
writes through `replaceForProject`, which deletes every scene row for a project
and re-inserts with freshly generated ids. Recomposition is routine — a reviewer
corrects a room and composes again. A cascade would destroy the record of a paid
call on an ordinary user action; a restrict would block recomposition entirely.
Referential integrity is the wrong tool for a row the system deliberately
deletes, so the column is provenance. A live test creates a generation, runs the
**real** `replaceForProject`, and proves the scene is gone while the attempt,
its provenance value, and its project ownership are intact.

**`assetId` has no foreign key either**, for the same reason one step later:
media assets are removed by the retention pipeline, and generation history may
still need to explain what was generated from what.

#### Tenant scope

No `organizationId` column. Ownership is the `videoProjectId` relation, and
reads resolve the tenant through `videoProject: { organizationId }` — the model
`storyboard_scenes` already uses. A live test asserts the column's absence and
that another organization's generation is indistinguishable from one that does
not exist.

#### The hand-written partial unique index

Prisma cannot express `WHERE` on an index, so this is raw SQL in the migration,
the same pattern as Phase 3B-1a:

```sql
CREATE UNIQUE INDEX "scene_generations_active_request_key"
  ON "scene_generations" ("videoProjectId", "requestHash")
  WHERE "state" IN ('QUEUED', 'SUBMITTING', 'PROCESSING', 'FAILED_RETRYABLE', 'SUBMISSION_UNKNOWN');
```

It makes the **database** authoritative for *at most one active attempt per
`(videoProjectId, requestHash)`*, which is what makes concurrent submissions
safe: the loser gets a uniqueness violation rather than a second, separately
billed provider POST. A check-then-insert application read would not survive
concurrency, and a plain `@@unique` would block deliberate regeneration forever.

Two predicate memberships are load-bearing. `FAILED_RETRYABLE` is included
because it can return to `QUEUED`, so releasing the identity there would allow a
duplicate submission path. `SUBMISSION_UNKNOWN` is included because the provider
may already hold a billed prediction for that request. The three terminal states
are excluded, so a finished attempt releases the identity and a deliberate
regeneration can create a new row.

**It is created in the same migration as the table**, on purpose: shipping the
table first would leave a window in which duplicate active attempts are
possible.

**The predicate is guarded against drift.**
`tests/schema/active-generation-states.test.ts` reads this file, parses the
state literals out of the `WHERE … IN (…)` clause, and compares them as a set
with `ACTIVE_SCENE_GENERATION_STATES` from the domain. Adding or removing a
domain active state fails that test until the SQL is updated deliberately.

#### What is deliberately not persisted

No temporary provider output URL — Phase 4D copies a completed output into
managed storage and persists the managed key, so a URL that expires never has to
survive a worker step. A live test asserts no column name contains `url`. No
retry counter either: no worker exists yet to have a retry policy, and a
speculative column would be a guess about a design that has not been reviewed.

`providerPredictionId`, the normalized error fields, and `outputStorageKey` are
**internal only**. There is no customer-facing DTO in this milestone, and
ADR-0016 §9 governs when there is.

#### Verification

Applied cleanly to a dropped-and-recreated **empty** database through the full
seven-migration chain, and the drift check reports `No difference detected.`
(exit 0). The partial index and the `ON DELETE RESTRICT` foreign key were both
confirmed present in `psql \d scene_generations`.

**Rollback.** Purely additive:

```sql
DROP TABLE "scene_generations";
DROP TYPE "SceneGenerationState";
```

Dropping the table destroys the record of every provider attempt, including paid
ones. That is precisely the loss `ON DELETE RESTRICT` exists to prevent
accidentally, so a rollback here is a deliberate decision, never routine cleanup.

### 8 — `00000000000007_phase4b1c_request_snapshot` (Phase 4B-1c)

Adds five nullable columns to `scene_generations`, the immutable execution
snapshot of ADR-0018:

| Column | Type | Null |
| --- | --- | --- |
| `requestCompiledPrompt` | `TEXT` | yes |
| `requestDurationSeconds` | `INTEGER` | yes |
| `requestCameraMotion` | `TEXT` | yes |
| `requestAspectRatio` | `TEXT` | yes |
| `requestResolution` | `TEXT` | yes |

**What it deliberately does not do**, and why each matters:

- **No backfill.** A row admitted before this contract has no recoverable
  snapshot — its storyboard scene may already be deleted, and the project's
  aspect ratio or resolution may have been edited since. Copying today's values
  in would forge a request that was never admitted, one whose facts would not
  even reproduce the stored `requestHash`.
- **No `requestHash` is rewritten**, and **no historical row is deleted**.
- **No index and no constraint.** These columns are reconstruction payload, never
  a lookup key; identity lookups keep using the existing
  `(videoProjectId, requestHash)` partial unique index and the `(state)` index.

`tests/schema/request-snapshot-columns.test.ts` reads this migration file and
asserts all of the above, so the restraint cannot be silently undone.

**Nullability is legacy compatibility only.** Every generation admitted through
`GenerationService.startScene` from this phase onward writes all five, except
`requestCameraMotion` where `null` is a legitimate request value. `null` in the
other four means "predates the contract"; `generationRequestFactsFrom` fails
closed on it rather than substituting current state.

**Conditional backfill, if it is ever wanted.** A legacy row is safely
backfillable only if its `sourceStoryboardSceneId` still exists *and*
recomputing the hash from that scene plus the current project reproduces the
stored `requestHash` — the hash is its own verifier, and a match proves the copy
is reconstruction rather than fabrication. No such script is part of this
milestone.

**Rollback.**

```sql
ALTER TABLE "scene_generations"
  DROP COLUMN "requestCompiledPrompt",
  DROP COLUMN "requestDurationSeconds",
  DROP COLUMN "requestCameraMotion",
  DROP COLUMN "requestAspectRatio",
  DROP COLUMN "requestResolution";
```

Safe for schema shape, but it re-opens the reconstruction gap: every admitted
generation becomes unexecutable again once its storyboard scene is replaced.

### Phase 3A-1 — no migration

**Not applicable.** Phase 3A-1 added no Prisma model and no migration; it shipped
the `AssetAnalysis` domain entity as TypeScript types only.

## Schema/migration parity

The committed migrations must always equal the schema. Verify offline (no
database required):

```bash
cd packages/database
pnpm exec prisma migrate diff --from-empty \
  --to-schema-datamodel prisma/schema.prisma --script > /tmp/from-schema.sql
cat prisma/migrations/*/migration.sql > /tmp/from-migrations.sql
diff <(grep -v '^$' /tmp/from-schema.sql | sort) \
     <(grep -v '^$' /tmp/from-migrations.sql | sort)
```

With a reachable shadow database, the canonical check is:

```bash
pnpm exec prisma migrate diff --from-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma \
  --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code
```

Since Phase 3A-2a this runs in CI in the `database` job against a PostgreSQL 16
service container, after `prisma migrate deploy` has been applied to an empty
database. Verified for this branch: **`No difference detected.` (exit 0)**.

Since PT-8a (ADR-0191) the same job also checks two things Prisma cannot
see:

- **Checksums.** Right after the fresh apply,
  `tests/migrations/checksums.sh packages/database/prisma/migrations`
  compares every finished, not rolled-back `_prisma_migrations` row with
  the SHA-256 of the committed `migration.sql` of that name, and fails
  on a mismatch, a missing or extra name, or a name applied twice.
- **Append-only.** After the drift check,
  `tests/migrations/append-only.sh` compares the first parent's
  `packages/database/prisma` (extracted with `git archive`) with this
  commit's. Every parent folder must be unchanged, byte for byte, and
  `migration_lock.toml` too. Each new name must sort after the parent's
  last in byte order, match `^[0-9]{14}_[a-z0-9_]+$` and hold none of
  `mfa`, `queue`, `delivery`, `recovery` or `phase`.

Since PT-8b1 the job also upgrades a seeded database after the
append-only check: `tests/migrations/upgrade.sh` applies the head's
migrations up to each seed file's level, runs
`tests/migrations/seed/<level>.sql`, applies the head's full set, then
runs `seed/check.sql`, the checksum check and a `pg_dump --schema-only`
comparison with the fresh database. **A new table needs a row in a seed
file at its level, or a place on the PT-8b2 list in
`tests/migrations/seed-coverage.test.ts`, or the coverage test fails.**
Since PT-8b2 that list is gone: every table is seeded, and a new table
needs a row in a seed file at its level.

A merged migration is never edited, renamed or deleted: it is undone by
a new migration, never by a revert (ADR-0191 Decision 2).

## Operational notes

- Storage objects are **not** managed by migrations. Physical deletion of
  objects for assets in `DELETION_PENDING` is the retention job's job
  (Phase 7, not implemented).
- Audit and billing retention differ from customer-data retention; audit rows
  survive organization deletion because `audit_logs.organizationId` is
  `ON DELETE SET NULL`.
- No seed data is committed. Accounts are created through `/api/auth/register`.

## Phase 4C-0a — `00000000000008_phase4c0a_execution_prompt_freeze`

One additive statement:

```sql
ALTER TABLE "scene_generations" ADD COLUMN "requestRenderedPrompt" TEXT;
```

**Nullable, and not backfilled.** The column stores the exact provider prompt
rendered at admission, which the worker later submits verbatim. Backfilling would
mean rendering historical rows with *today's* renderer — fabricating, for a
request admitted earlier, precisely the bytes the column exists to pin down. A
`NULL` therefore means "predates the freeze contract and cannot be submitted", and
`frozenExecutionPromptFrom` fails closed rather than computing a value.

No index: this is execution payload fetched by primary key through the row a
queued job names, never a lookup key. No `requestHash` is rewritten, no row
deleted, and the 8-fact hash tuple is unchanged (ADR-0023).

Forward-only and safe to run against a populated database: adding a nullable
column takes no table rewrite in PostgreSQL. Rollback is
`ALTER TABLE "scene_generations" DROP COLUMN "requestRenderedPrompt";`, which
discards frozen prompts and returns every admitted row to the pre-freeze state —
so it is only safe while no generation has been submitted.

`tests/schema/execution-prompt-freeze-column.test.ts` parses the migration and
asserts both the shape and the absence of `UPDATE`/`INSERT`/`DELETE`/`TRUNCATE`,
any index, and any reference to `requestHash`.

## Phase 4C-3B-2B — `00000000000009_phase4c3b2b_resolution_identity_v2`

The first migration in this project that **can refuse to run**, and the first
that constrains a column customers have already written to.

### What it does

1. Checks every `video_projects.resolution` against the product vocabulary and
   **raises** if any row is outside it, then adds
   `video_projects_resolution_target_check` restricting it to `720p` / `1080p`.
2. Adds five nullable columns to `scene_generations` — `requestModelKey`,
   `requestTargetOutputResolution`, `requestNativeGenerationResolution`,
   `requestResolutionNormalization`, `requestNativeMeetsTarget` — plus closed
   vocabulary constraints on two of them and non-blank constraints on the model
   key and the native token.
3. Adds `scene_generations_request_identity_version_check`, which makes the two
   request-identity vocabularies mutually exclusive per row, keyed off the
   version prefix the row's own `requestHash` carries.

### What it deliberately does not do

No `UPDATE`, no `INSERT`, no `DELETE`, no `TRUNCATE`, no `DROP`, no `RENAME`, no
index. No `requestHash` is rewritten and no V1 snapshot is backfilled.

The physical column keeps the name `resolution`; the Prisma model maps
`targetOutputResolution` onto it. A physical rename would be a larger, riskier
migration that buys nothing — the meaning is fixed by the constraint and the
domain type, not by the column name.

`requestResolution` is retained. The rows carrying it were hashed over it, so
dropping the column would destroy the only surviving record of what a V1 attempt
was admitted for, and rewriting those values into the V2 columns would be a
guess about which of their two meanings applied (ADR-0034).

### If it aborts

The failure looks like:

```
ERROR:  Cannot apply the output-resolution constraint: N video_projects row(s)
        hold a value outside (720p, 1080p). ...
```

This is **intended behaviour, not a broken migration.** A project row is a
customer's stated request, and `scene_generations` rows are already hashed
against it, so rewriting `4k` to `1080p` would change what somebody asked for
underneath an identity computed from it. Nothing is applied — the transaction
rolls back, including the `scene_generations` columns.

Resolve it by deciding, per row, what each project should actually be, with the
customer's intent in hand:

```sql
SELECT id, "organizationId", "propertyId", resolution FROM video_projects
WHERE resolution NOT IN ('720p', '1080p');
```

An attempt already admitted against such a project keeps its own frozen
`requestResolution` regardless of what the project is corrected to — that is
what the immutable snapshot is for (ADR-0018).

### Rollback

```sql
ALTER TABLE "scene_generations"
  DROP CONSTRAINT "scene_generations_request_identity_version_check",
  DROP CONSTRAINT "scene_generations_native_resolution_nonblank_check",
  DROP CONSTRAINT "scene_generations_model_key_nonblank_check",
  DROP CONSTRAINT "scene_generations_resolution_normalization_check",
  DROP CONSTRAINT "scene_generations_target_output_resolution_check",
  DROP COLUMN "requestNativeMeetsTarget",
  DROP COLUMN "requestResolutionNormalization",
  DROP COLUMN "requestNativeGenerationResolution",
  DROP COLUMN "requestTargetOutputResolution",
  DROP COLUMN "requestModelKey";
ALTER TABLE "video_projects" DROP CONSTRAINT "video_projects_resolution_target_check";
```

This discards every V2 delivery snapshot, leaving those attempts with a
`sha256:v2:` hash and no facts to reproduce it — permanently unreconstructable.
It is only safe while no V2 attempt matters, and the application code would have
to be rolled back with it.

### Verification performed on this branch

- `prisma migrate deploy` from an empty database: all nine migrations applied.
- `prisma migrate diff --exit-code` against the resulting database:
  **`No difference detected.`**
- Applied to a database built from the eight pre-3B-2B migrations holding a
  legacy project (`resolution = '1080p'`) and a V1 generation
  (`requestHash = 'sha256:legacyhash'`, `requestResolution = '1080p'`): both
  rows unchanged, all five V2 columns null.
- Applied to the same database with the project's `resolution` set to `'4k'`:
  **aborted with the explicit message, and no column was added.**
- Each constraint exercised directly against a migrated database: an
  off-vocabulary project target, a V2 hash with no snapshot, a V2 hash with a
  partial snapshot, a row carrying both vocabularies, a V1 hash carrying a V2
  snapshot, an off-vocabulary normalization, an off-vocabulary snapshot target,
  and blank/empty model keys and native tokens were all rejected by their named
  constraints; a well-formed V2 row (`768P`/`UPSCALE`/`false`) and a legacy V1
  row were both accepted.
- `tests/schema/resolution-identity-v2-migration.test.ts` parses the migration
  and asserts both the shape and the absence of every data-modifying statement.

## Phase 4C-3B-2H-1 — `00000000000011_phase4c3b2h1_managed_output_integrity`

Additive only: three nullable columns and three CHECK constraints on
`scene_generations`. No `UPDATE`, `INSERT`, `DELETE`, `TRUNCATE`, `DROP`,
`RENAME` or index. Safe against a populated database — adding a nullable column
takes no table rewrite in PostgreSQL — and it cannot refuse to run.

### Why it is required

`outputStorageKey` already existed, but a key alone proves nothing. It says where
the platform *believes* a copy of a generated video lives; it does not say the
copy is complete, that it is the object the provider produced, or when anyone
checked. An attempt could reach `OUTPUT_VERIFIED` with a key pointing at a
half-written object and nothing in the row would contradict it.

### What it does

1. Adds `outputSha256 TEXT`, `outputSizeBytes BIGINT` and
   `outputVerifiedAt TIMESTAMP(3)`, all nullable.
2. `scene_generations_verified_output_metadata_check` — any row whose
   `orchestrationState` is `OUTPUT_VERIFIED` must carry all four integrity facts
   (`outputStorageKey`, `outputSha256`, `outputSizeBytes`, `outputVerifiedAt`).
3. `scene_generations_output_sha256_format_check` — `NULL` or canonical
   lowercase 64-character hex.
4. `scene_generations_output_size_positive_check` — `NULL`, or strictly positive
   **and** no greater than 9007199254740991. Zero is refused explicitly: a
   zero-byte object is not a small video, it is a failed copy that happened to
   create the destination.

`BIGINT` rather than `INTEGER` because the domain admits any positive safe
integer, and `int4` would silently overflow at roughly 2 GiB on a value the
application validator had just accepted. The upper bound is
`Number.MAX_SAFE_INTEGER`, so the column's range and the application's range are
the **same** range. What `BIGINT` alone got wrong was the other end: past 2^53-1,
reading the column into a JavaScript number is silently lossy — a stored
9007199254740993 comes back as ...992 and validates cleanly — so a value that was
never written would be compared against an integrity receipt as though it had
been. The repository refuses to narrow an out-of-range value regardless, because
a constraint added by a migration is not evidence about a database that migration
has not been applied to.

### The legacy exception, stated exactly

Every constraint keys on `orchestrationState`, which is NULL on every row
admitted before Phase 4C-3B-2E, and `IS DISTINCT FROM` is null-safe — so those
rows satisfy the verified-metadata constraint unconditionally and **no exception
logic exists**. Nothing is backfilled. A legacy `state = 'SUCCEEDED'` row is not
reinterpreted as an orchestrated `PROVIDER_SUCCEEDED`: inventing a digest, a
size, a verification instant or an orchestration state for it would forge an
integrity record nobody produced.

### Rollback

```sql
ALTER TABLE "scene_generations"
  DROP CONSTRAINT "scene_generations_verified_output_metadata_check",
  DROP CONSTRAINT "scene_generations_output_sha256_format_check",
  DROP CONSTRAINT "scene_generations_output_size_positive_check",
  DROP COLUMN "outputVerifiedAt",
  DROP COLUMN "outputSizeBytes",
  DROP COLUMN "outputSha256";
```

This discards every managed-output integrity record, leaving verified rows with a
storage key and no proof of what it points at. Safe only while no attempt has
reached `OUTPUT_VERIFIED` under the orchestration vocabulary, and the application
code must be rolled back with it.

### Verification performed on this branch

- `prisma migrate deploy` from an empty database: all eleven migrations applied.
- `prisma migrate diff` schema → database and migrations → schema: both
  **`No difference detected.`**
- Applied to a database built from the ten prior migrations holding a legacy
  generation row (`state = 'SUCCEEDED'`, `orchestrationState` NULL,
  `outputStorageKey` populated): the row survived unchanged and all three new
  columns are NULL.
- Each constraint exercised directly against a migrated database, by raw writes
  that bypass the service: clearing any one of the four facts on an
  `OUTPUT_VERIFIED` row, an uppercase digest, a zero size, a negative size and a
  size of `Number.MAX_SAFE_INTEGER + 1` were all rejected; a size of exactly
  `Number.MAX_SAFE_INTEGER`, a size of 1, a complete verified row and a legacy row
  were all accepted. Non-hex and wrong-length digests are refused earlier, by the
  domain validator, and are covered there rather than at the constraint.

### What these constraints do and do not establish

They establish **completeness** (an `OUTPUT_VERIFIED` row carries all four
integrity facts), **format** (a canonical lowercase digest) and **range** (a byte
count inside the domain's own bounds).

They do **not** establish immutability, and the documentation must not claim they
do. A CHECK evaluates one row against one predicate; it has no memory of what the
row said before, so it cannot distinguish a first write from a second. A verified
row whose `outputStorageKey` is replaced with a different key still satisfies
every constraint here while pointing at an object whose bytes nobody hashed.

Immutability of verified output is an **application** property: the Phase 2H
compare-and-set writes the four facts only on
`OUTPUT_INGESTING → OUTPUT_VERIFIED` (which a verified row can no longer match),
the finalize decision answers a re-presented receipt with a replay or a conflict
rather than a second write, and the legacy tenant-facing
`SceneGenerationRepository.update` may write `outputStorageKey` only on rows with
`orchestrationState IS NULL`. No trigger was added: the mutation path was
closeable in the application, where the rule stays visible to the people who
maintain it.

## Phase 4C-3B-2H-3B-6A — Atomic validated Scene delivery

**No migration.** This phase adds none, and
`00000000000012_phase4c3b2h3b5_media_validation_lifecycle` remains the newest
migration in `packages/database/prisma/migrations`.

Transaction F writes only columns that already existed:

| Column | Added by |
| --- | --- |
| `scene_generation_requests.deliveredAt` | migration 10 |
| `scene_generation_requests.state`, `.stateVersion` | migration 10 |
| `generation_scenes.currentDeliveredRequestId` | migration 10 |
| `generation_scenes.state`, `.stateVersion` | migration 10 |
| `generation_jobs.state`, `.stateVersion` | migration 10 |

Two constraints already in place do real work here and were deliberately not
duplicated in application code:

- the composite foreign key
  `generation_scenes(currentDeliveredRequestId, id) -> scene_generation_requests(id, generationSceneId)`,
  which makes a delivered pointer to *another* Scene's request unstorable; and
- `scene_generation_requests_delivered_ordinal_key`, which lets a regeneration
  ordinal be spent only once.

A static test pins migration 12 as the newest and asserts no migration named for
this phase exists, so an unreviewed migration trips it.

**Backfill:** none. No existing row is read differently than before, and no
historical row changes meaning.

## Phase 5A — Durable deliverable composition plan

**Migration `00000000000014_phase5a_deliverable_composition_plan`.** Two tables,
no enums, and the foreign key that finally binds a column added four migrations
ago.

### New tables

| Table | Purpose |
| --- | --- |
| `generation_deliverable_versions` | one planned customer deliverable: job-scoped `ordinal`, `inputFingerprint` |
| `generation_deliverable_inputs` | one immutable row per scene frozen into that version |

### Constraints that do real work

| Name | Rule |
| --- | --- |
| `generation_deliverable_versions_generationJobId_ordinal_key` | a job has one version per ordinal |
| `generation_deliverable_versions_id_generationJobId_key` | the composite key the job pointer references |
| `generation_deliverable_version_ordinal_check` | `ordinal >= 1` |
| `generation_deliverable_inputs_deliverableVersionId_position_key` | one input per position |
| `generation_deliverable_inputs_deliverableVersionId_generati_key` | one input per scene |
| `generation_deliverable_input_position_check` | `position >= 0`, matching `generation_scenes_position_check` |
| `generation_deliverable_input_receipt_check` | canonical lowercase hex digest, positive size bounded at `Number.MAX_SAFE_INTEGER` |

All six foreign keys are `ON DELETE RESTRICT`. The rows referenced are paid
generated history, so a physical deletion must resolve retention policy
deliberately rather than cascading it away.

### The job pointer foreign key

```sql
ALTER TABLE "generation_jobs"
  ADD CONSTRAINT "generation_jobs_currentDeliverableVersionId_id_fkey"
  FOREIGN KEY ("currentDeliverableVersionId", "id")
  REFERENCES "generation_deliverable_versions"("id", "generationJobId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
```

Composite, not single-column, and that is the whole ownership guarantee: a
single-column key would have accepted another job's version, and one customer's
video could have been composed of another's. The same pattern
`generation_scenes(currentDeliveredRequestId, id)` already uses.

This is the **only** statement in the migration touching `generation_jobs`. No
column is added, dropped, altered or rewritten.

### Backfill: none, and none was needed

Verified before the migration was written, because adding this key to a column
carrying orphan values would fail the migration:

- the column arrived in migration 10 as a plain nullable `TEXT`, no default, no
  foreign key;
- **no migration in 0–13 writes a value into it.** The only `UPDATE` tokens in
  the whole migration history are `ON UPDATE CASCADE` foreign-key clauses;
- **no seed script exists**: `packages/database/prisma/` holds only
  `migrations/` and `schema.prisma`, and no package declares a `seed` entry;
- no repository method writes it.

The only non-null values anywhere were written by two integration fixtures, after
schema setup, into a disposable database. Those fixtures now create a real
`GenerationDeliverableVersion` row. **No production-compatible row could carry a
non-null pointer, so nothing was nulled and nothing was synthesized.**

The migration contains no `INSERT`, no `UPDATE "`, no `DELETE FROM` and no
`SELECT`, and a static test in the Phase 5A dormancy suite asserts each of those
along with the single-statement rule above.

## Phase 5C — Deliverable validation

**Migration `00000000000016_phase5c_deliverable_validation`.** One table, one
enum, and two enums *reused* rather than copied.

### New table

| Table | Purpose |
| --- | --- |
| `generation_deliverable_validations` | one durable verdict about one deliverable version's composed object |

Unique on `deliverableVersionId`, foreign key `RESTRICT` to
`generation_deliverable_versions`. The uniqueness is what makes two workers
racing to create the first record resolvable: exactly one insert wins, and the
loser re-reads a row it must not reopen. `RESTRICT` rather than `CASCADE` because
this row records the verdict that authorized publishing a customer's video and
spending an entitlement unit; a physical deletion must resolve retention
deliberately.

### New enum

`DeliverableValidationStatus` — `PENDING`, `RUNNING`, `VALID`, `INVALID_MEDIA`,
`INTEGRITY_MISMATCH`. `RETRYABLE_FAILURE` is deliberately absent: it is not a
verdict about the video but the absence of one, and it returns the row to
`PENDING` with a future instant.

### Enums reused, not copied

`ManagedOutputMediaInvalidReason` and `ManagedOutputContainerFamily` already
exist, from migration 12. "Is this file playable video" is the same question for a
provider attempt's output and for a composed deliverable, and a second
five-member copy would drift from the first the moment either is extended. The
migration creates **one** type and asserts so in the Phase 5C dormancy suite.

### Constraints that do real work

| Name | Rule |
| --- | --- |
| `generation_deliverable_validations_deliverableVersionId_key` | one verdict per deliverable version |
| `deliverable_validation_counters_check` | `attemptCount` and `version` are never negative |
| `deliverable_validation_receipt_check` | the frozen binding is canonical lowercase 64-hex and a positive byte count inside `Number.MAX_SAFE_INTEGER` |
| `deliverable_validation_facts_check` | duration, both dimensions and the video-stream count are positive; the audio count may be zero; all are inside the safe-integer range |
| `deliverable_validation_status_shape_check` | each status admits exactly one arrangement of the lease, retry and verdict columns |

The shape constraint is the one that matters. Without it a row can claim to be
`VALID` while still holding a lease, or `PENDING` with no instant at which it
becomes due, or `INVALID_MEDIA` carrying media facts describing a video it just
called unusable, or `VALID` with four of the five facts — states TypeScript can
refuse and a direct `UPDATE` cannot.

Two details inside it are deliberate. The five facts are **all-or-none** in the
`VALID` arm, because a container with no duration is not a description of
anything and a partially written fact set is what a later reader would average
over. And `invalidReason` exists in the `INVALID_MEDIA` arm and nowhere else: an
`INTEGRITY_MISMATCH` is not a statement about media at all — the object is not the
bytes that were published — so carrying a media reason there would assert
something nobody measured.

### No publication column

There is no `publishedAt`, no `consumedAt` and no `isCurrent` on this table. A
deliverable is published when the job says `DELIVERABLE_READY`, the job's pointer
names the version, and the hold is `CONSUMED`; Transaction G writes those three
in one commit. A fourth copy of the same fact would be a fourth thing to
disagree, and the dormancy suite asserts the columns are absent.

### Backfill: none, and none was needed

Nothing in the migration reads, updates or rewrites an existing row. Deliverable
versions composed by Phase 5B carry no validation row until a worker claims one,
and an absent row is an eligible state rather than a gap — the same discipline
migration 12 chose for attempt-level validations.

Statically asserted in the Phase 5C dormancy suite: exactly one `CREATE TABLE`,
exactly one `CREATE TYPE`, no statement beginning `UPDATE`, `DELETE`, `TRUNCATE`,
`DROP` or `ALTER COLUMN`, and every `ALTER TABLE` naming this phase's own new
table.

### Migrations 0–15

Untouched, byte for byte. `prisma migrate diff --from-migrations … --to-schema-datamodel`
reports no difference, and `prisma migrate status` reports the database up to
date after `migrate deploy` applies 16 on top of an existing 15.

## Phase 6A — Unit entitlement ledger

**Migration `00000000000017_phase6a_unit_entitlement_ledger`.** Three tables,
three enums, and two columns on `generation_reservations`. ADR-0055.

### New tables

| Table | Purpose |
| --- | --- |
| `unit_entitlement_periods` | one organization's Unit entitlement for one renewal period, plan snapshot frozen on it |
| `unit_add_on_blocks` | one purchased, quality-locked package of additional Units, bound to one period |
| `generation_reservation_allocations` | one frozen slice of a reservation's funding: Base, or one named block |

None has a foreign key to `organizations`, matching `generation_transition_events`:
commercial history must not be deletable through an organization row. Every
foreign key is `RESTRICT`.

### New enums

`EntitlementPlanKey` (`STANDARD`, `PREMIUM`, `ENTERPRISE`),
`UnitEntitlementSourceType` (`BASE`, `ADD_ON_BLOCK`) and
`GenerationReservationFunding` (`UNALLOCATED_LEGACY`, `ALLOCATED`).
`GenerationQualityTier` is **reused** for block and allocation quality.

### Changed table: `generation_reservations`

| Column | Rule |
| --- | --- |
| `funding` | `NOT NULL`, **no default**. Existing rows take `UNALLOCATED_LEGACY` in the statement that adds the column; the default is then dropped, so no new row can become legacy by omission |
| `entitlementPeriodId` | nullable; `NULL` exactly for legacy rows, by `generation_reservations_funding_period_check` |

Composite foreign key `(entitlementPeriodId, billingCycleKey)` →
`unit_entitlement_periods (id, billingCycleKey)`: a ledger-funded reservation's
cycle is its period's. Legacy rows, with a `NULL` period, are unaffected.

**No backfill of funding.** No existing row is read, updated or deleted, and no
allocation is inserted for history: a source that was never recorded is not
reconstructed.

### Constraints that do real work

| Name | Rule |
| --- | --- |
| `unit_entitlement_periods_organizationId_billingCycleKey_key` | one period per organization and cycle key |
| `unit_entitlement_periods_shape_check` | non-negative Base Units; HQ ceiling inside them; `endsAt > startsAt`; non-empty keys |
| `unit_add_on_blocks_organizationId_commercialReference_key` | a purchase is credited once per organization |
| `unit_add_on_blocks_shape_check` | positive quantity, non-empty purchase reference |
| `generation_reservation_allocations_shape_check` | positive quantity, 1-based ordinal, block id exactly on add-on allocations |
| `generation_reservation_allocations_one_base_key` | **partial** unique index: at most one Base row per reservation |
| `generation_reservation_allocations_reservationId_ordinal_key` | one row per draw position |
| `…_addOnBlockId_entitlemen_fkey` | a block allocation names a block of the same period and the same quality |
| `…_entitlementPeriodId_org_fkey` | an allocation stays in its period's organization |
| `…_reservationId_entitleme_fkey` | an allocation names its own reservation's period |

Prisma cannot express the partial index, so it lives in the migration SQL; the
committed schema still diffs clean against the migrations (`prisma migrate diff
--exit-code`). Period overlap per organization is refused by `openPeriod` under an
organization-scoped advisory lock rather than by an exclusion constraint, which
would need the `btree_gist` extension.

### Rollback

Forward-only, like every migration here. Reverting the application leaves the
new tables unused and `funding` set on every row; nothing older reads them.

## Phase 6B — the organization subscription

**Migration `00000000000018_phase6b_organization_subscriptions`.** One table and
one enum. ADR-0056.

### New table

| Table | Purpose |
| --- | --- |
| `organization_subscriptions` | one organization's plan, sales channel, renewal anchor and commercial reference |

### New enum

`SubscriptionChannel` (`SELF_SERVICE`, `SALES_ASSISTED`). `EntitlementPlanKey`
(migration 17) is **reused** for the plan.

### Constraints that do real work

| Name | Rule |
| --- | --- |
| `organization_subscriptions_organizationId_key` | one subscription per organization; orders two concurrent first provisions |
| `organization_subscriptions_shape_check` | non-empty commercial reference; `ENTERPRISE` only on `SALES_ASSISTED` |
| `organization_subscriptions_organizationId_fkey` | `RESTRICT`: an organization cannot be deleted from under its commercial record |

Unlike the Phase 6A ledger tables, this one has a foreign key to
`organizations`: a subscription for an organization that does not exist is a
defect, and `RESTRICT` still keeps commercial history from being deleted through
the organization row.

**No backfill.** No existing organization is given a subscription; provisioning
is an explicit input. No existing table, column or row is read, updated or
deleted.

### Rollback

Forward-only. Reverting the application leaves the table unused; nothing older
reads it.


## Phase 6C — the role templates

**Migration `00000000000019_phase6c_role_templates`.** One enum recreated, no
table created. ADR-0057.

### Changed enum

`Role`: `OWNER`, `ADMIN`, `MANAGER`, `CREATOR`, `VIEWER`, `BILLING` (was `OWNER`,
`ADMIN`, `CREATOR`, `REVIEWER`). PostgreSQL cannot drop an enum value, so the
migration creates `Role_new`, converts `memberships.role` and `invitations.role`
to it, drops the old type and renames the new one, in one transaction.

### Data rewritten

| Table | Rule |
| --- | --- |
| `memberships` | `REVIEWER` → `VIEWER`; every other value keeps its name |
| `invitations` | `REVIEWER` → `VIEWER`; every other value keeps its name |

`VIEWER` is the least-privileged template (ADR-0057 Decision 3). A value the
mapping does not know fails the cast and aborts the migration rather than being
guessed. No other table, column or row is touched.

**Rehearsed** on a scratch database migrated through migration 18 and seeded with
one membership of each old role and a `REVIEWER` and a `CREATOR` invitation:
after migration 19 the `REVIEWER` membership and invitation read `VIEWER`, every
other row kept its role, and the type's values were the six templates in order.

### Rollback

Forward-only. Reverting the application after this migration leaves `MANAGER`,
`VIEWER` and `BILLING` values that the old code does not know, and `REVIEWER` is
gone; a rollback would need its own migration mapping them back.

## Phase 6D — individual permission grants

**Migration `00000000000020_phase6d_permission_grants`.** One table created.
ADR-0058.

### New table

`member_permission_grants`: `organizationId`, `userId`, `permission`,
`grantedByUserId`, `grantedAt`.

| Constraint | Rule |
| --- | --- |
| Primary key | (`organizationId`, `userId`, `permission`): a member holds a permission by grant at most once |
| Foreign key | (`organizationId`, `userId`) → `memberships`, `ON DELETE CASCADE`: removing a member removes their grants |
| `member_permission_grants_permission_check` | `permission` is one of the 26 grantable permissions; never `video.share` |

`grantedByUserId` has no foreign key: it is attribution, like
`invitations.invitedByUserId`. A revocation deletes the row; the audit log keeps
the history.

Additive only. No existing table, column or row is read, updated or deleted.

### Rollback

Forward-only. Reverting the application leaves the table unused, and every
member's permissions fall back to the role template; nothing older reads it.

## Phase 6E — membership changes made atomic

**Not applicable: no migration.** No table, column, constraint or index changed
(ADR-0059). The new transactions and the `FOR UPDATE` lock on `memberships` are
application code. Reverting the application restores the earlier, non-atomic
writes against the same schema.

## Phase 6F — groups and group membership

**Migration `00000000000021_phase6f_groups`.** Two tables created. ADR-0060.

### New tables

`groups`: `id`, `organizationId`, `name`, `createdByUserId`, `createdAt`,
`updatedAt`.

`group_members`: `groupId`, `organizationId`, `userId`, `addedByUserId`,
`addedAt`.

| Constraint | Rule |
| --- | --- |
| `groups` primary key | `id` |
| `groups_organizationId_name_key` | a name is unique within its organization |
| `groups_id_organizationId_key` | (`id`, `organizationId`) is unique: the target of the member row's group key |
| `groups_name_check` | the name is trimmed and 1 to 100 characters |
| `groups` foreign key | `organizationId` → `organizations`, `ON DELETE CASCADE` |
| `group_members` primary key | (`groupId`, `userId`): a member is in a group at most once |
| `group_members` group key | (`groupId`, `organizationId`) → `groups`(`id`, `organizationId`), `ON DELETE CASCADE` |
| `group_members` membership key | (`organizationId`, `userId`) → `memberships`, `ON DELETE CASCADE`: removing a member from the organization removes it from every group |
| Index | (`organizationId`, `userId`) on `group_members` |

`createdByUserId` and `addedByUserId` have no foreign key: they are attribution,
like `member_permission_grants.grantedByUserId`.

Additive only. No existing table, column or row is read, updated or deleted.

### Rollback

Forward-only. Reverting the application leaves both tables unused. Nothing older
reads them, and no permission or row access depends on them.

## Phase 6G — group permissions

**Migration `00000000000022_phase6g_group_permissions`.** One table created.
ADR-0061.

### New table

`group_permissions`: `groupId`, `organizationId`, `permission`,
`grantedByUserId`, `grantedAt`.

| Constraint | Rule |
| --- | --- |
| Primary key | (`groupId`, `permission`): a group carries a permission at most once |
| Foreign key | (`groupId`, `organizationId`) → `groups`(`id`, `organizationId`), `ON DELETE CASCADE`: a row stays in its group's organization, and deleting the group removes it |
| `group_permissions_permission_check` | `permission` is one of the 25 permissions a group may carry: the grantable vocabulary less `disclosure.none`; never `video.share` |

`grantedByUserId` has no foreign key: it is attribution, like
`member_permission_grants.grantedByUserId`. A revocation deletes the row; the
audit log keeps the history. A member's group permissions are read through the
existing `group_members` (`organizationId`, `userId`) index and this table's
primary key, so no new index is needed.

Additive only. No existing table, column or row is read, updated or deleted.

### Rollback

Forward-only. Reverting the application leaves the table unused, and every
member's permissions fall back to its template and individual grants; nothing
older reads it.

## Phase 6H — Property assignment

**Migration `00000000000023_phase6h_property_assignment`.** Two columns added to
`properties`. ADR-0062.

### New columns

| Column | Rule |
| --- | --- |
| `responsibleUserId` `TEXT NULL` | foreign key (`organizationId`, `responsibleUserId`) → `memberships`(`organizationId`, `userId`), `ON DELETE NO ACTION`: the responsible user is always a member of the Property's organization |
| `groupId` `TEXT NULL` | foreign key (`groupId`, `organizationId`) → `groups`(`id`, `organizationId`), `ON DELETE NO ACTION`: the group always belongs to the Property's organization |

Two indexes, `properties_organizationId_responsibleUserId_idx` and
`properties_groupId_idx`, serve a member's removal and a group's deletion, which
release the Properties that refer to them.

`NO ACTION` means the database refuses to delete a membership or group a
Property still refers to. A member's removal and a group's deletion clear the
assignments themselves, in the same transaction, and count them in their audit
entries. Anything else that deletes memberships must do the same, including the
cascade from deleting a user or an organization (neither is built).

Additive only. No existing row is updated: every existing Property starts with
no responsible user and no group, which ADR-0052 allows for the `OWNER`s who
created them. No table, column or constraint of migrations 0 through 22 is
changed.

### Rollback

Forward-only. Reverting the application leaves both columns `NULL` on every new
Property and unread; a member's removal or a group's deletion by the older code
would be refused only for a Property that still names it, which only this code
can write.

## Near-duplicate rule removal

**Migration `00000000000024_near_duplicate_rule_removal`.** One statement.
ADR-0063, implementing ADR-0052 Decision 14.

```sql
DROP INDEX "asset_analyses_org_dupgroup_approved_key";
```

It drops migration 3's hand-written partial unique index, which allowed at most
one `APPROVED` analysis per (`organizationId`, `duplicateGroup`). Look-alike
photos are now approved independently.

Kept: `asset_analyses.duplicateGroup` and its non-unique index
`asset_analyses_organizationId_duplicateGroup_idx`, and the perceptual hash on
`media_assets`, all internal only.

No row is updated or deleted, and no table, column or constraint of migrations
0 through 23 is otherwise changed. The migration 4 caveat about `prisma migrate
dev` generating a stray `DROP INDEX` for this index no longer applies: the index
is gone. The CI drift check is unaffected, since Prisma never saw the index.

### Rollback

Forward-only. Once two look-alikes are both approved, recreating the index
fails. Reverting the application without recreating it is not supported either:
the older storyboard selection refuses a project holding two approved
look-alikes.

## Phase 6I-1 — Property reach

No migration. `PropertyRepository.listReachable` filters `properties` by
`groupId IN (…)` for a `MANAGER` and by `responsibleUserId` for a `CREATOR`
or `VIEWER`, beside the organization and not-deleted conditions. Migration
23's indexes, (`organizationId`, `responsibleUserId`) and (`groupId`), serve
both (ADR-0064).

## Phase 6I-2 — Property reach on analyses, video projects and storyboards

No migration. Reach on an analysis or a video project reads the Property it
belongs to by its id and organization, one lookup per check, plus the member's
groups for a `MANAGER`. No query or index changes.

## MFA-1 — authenticator-app MFA and recovery codes

**Migration `00000000000025_mfa_foundation`.** Two tables and three `sessions`
columns. ADR-0065, implementing ADR-0052 Decision 18.

### New tables

| Table | Rule |
| --- | --- |
| `user_mfa_factors` | primary key `userId`, foreign key → `users` `ON DELETE CASCADE`. `secret` is the sealed TOTP secret (`<key id>.<AES-256-GCM payload>`), `lastUsedStep` the step of the last code accepted |
| `user_mfa_recovery_codes` | primary key (`userId`, `codeHash`), foreign key `userId` → `user_mfa_factors` `ON DELETE CASCADE`; `CHECK ("codeHash" ~ '^[0-9a-f]{64}$')` |

### New `sessions` columns

| Column | Rule |
| --- | --- |
| `mfaVerifiedAt` `TIMESTAMP(3) NULL` | when the sign-in passed MFA |
| `mfaFailedAttempts` `INTEGER NOT NULL DEFAULT 0` | `CHECK (>= 0)`; incremented by one `UPDATE … RETURNING` |
| `mfaPendingSecret` `TEXT NULL` | the sealed secret of a set-up started in the sign-in |

Additive only: existing sessions read as not having passed MFA, which nothing
reads before MFA-2. No row is updated or deleted.

Queries: every MFA read is by primary key (`userId`, or the session `id`), and
recovery codes are counted and deleted by their primary key's leading column.
No index is added.

Rollback: drop the two tables and the three columns. No data elsewhere refers
to them.

New server secret: `MFA_SECRET_KEY`, 64 hex characters, optional until MFA-2.
Keep it once set: a different key cannot open secrets sealed under the old one.

## MFA-2 — the security page and two-step sign-in

**No migration.** MFA-2 reads and writes the tables and columns of migration 25
and changes none of them. Sessions created before it read as not having passed
MFA; a user who has no factor is signed in by them exactly as before.

**Environment.** Set `MFA_SECRET_KEY` on the web app before anyone turns on
MFA. It stays optional in the schema, which the worker shares; without it the
web app fails closed (ADR-0065 Decision 14). The worker needs no key.

## MFA-3 — mandatory MFA

**No migration.** MFA-3 reads the tables of migration 25 and the existing
membership, grant and group tables, and changes none of them.

**What changes at deploy.** Every `OWNER`, `ADMIN`, `BILLING` and other holder
of `permission.manage` or `billing.manage` who has not set up MFA is asked to set
it up at their next request, including in sessions that were already signed in.
There is no grace period and no data migration: the rule is read from current
memberships on every request (ADR-0065 Decision 15).

**Environment.** `MFA_SECRET_KEY` must be set on the web app before deploying
MFA-3. Without it no one who must use MFA can sign in, every `OWNER` included,
and the readiness probe (`GET /api/health/ready`) reports `degraded` with its
`mfa` check failing (Decision 17).

## MFA-4 — an organization's requirement for all members

Migration 26, `00000000000026_organization_mfa_requirement`:

| Change | Meaning |
| --- | --- |
| `organizations.mfaRequired` `BOOLEAN NOT NULL DEFAULT false` | every member must use MFA, whatever their role (ADR-0065 Decision 18) |

Additive only. Every existing organization reads as not requiring it, which
changes nothing for anyone. No row is updated or deleted, no index is added,
and migrations 0 through 25 are not touched.

Queries: the requirement is read with the organization, by primary key, for
each of a user's memberships when working out whether they must use MFA. A
change is one transaction: a `FOR SHARE` lock on the actor's membership row
(its role compared with the one the request was authorized under), a
compare-and-set `UPDATE` of the one organization row, and its audit row.

**What changes at deploy.** Nothing, until an `OWNER` or `ADMIN` turns the
requirement on. From then on every member of that organization without MFA sets
it up at their next request. No new environment variable.

## UP-1 — plan provisioning and the Units page

**No migration.** UP-1 writes `organization_subscriptions` (migration 18) and
its audit entry, and reads the Unit ledger (migration 17). It changes no table,
column or index.

**What changes at deploy.** Nothing for any organization: none has a plan until
an operator runs `provision-subscription` for it. Every member then sees a
"Units and plan" link on the dashboard; the page says there is no plan yet
until one is provisioned.

**Operating it.** The operator command needs `DATABASE_URL` and nothing else, no
new environment variable. It writes one row and one audit entry per
organization, and running it again with the same contract writes nothing.

## UP-2 — the Unit purchase record (migration 27)

**Migration 27 (`00000000000027_unit_purchases`)** creates `unit_purchases`:
one row per approved purchase of an additional Unit package (ADR-0067).

| Constraint | Holds |
| --- | --- |
| `unit_purchases_addOnBlockId_key` | one block is bought once |
| `unit_purchases_organizationId_idempotencyKey_key` | one key buys once per organization |
| FK `(addOnBlockId, entitlementPeriodId, quality)` → `unit_add_on_blocks` | the block is of the purchase's own period and quality |
| FK `(entitlementPeriodId, organizationId)` → `unit_entitlement_periods` | the period is the purchase's organization's |
| FK `organizationId` → `organizations` | the organization exists |
| `unit_purchases_shape_check` | `priceYenExTax > 0`, a non-empty contract reference, a key of 1 to 200 characters |

Every foreign key is `RESTRICT`: billing evidence outlives casual deletion.
`approvedByUserId` has no foreign key, as no actor column does. The CHECK is in
the migration only; Prisma cannot express it.

**Additive only.** No existing table, column or row is read, updated or deleted.
Rolling back means dropping the empty table, which holds nothing until UP-3
lets a customer buy.

**What changes at deploy.** Nothing: no application writes the table yet. No new
environment variable.

## UP-3 — the Unit purchase screen

**No migration.** UP-3 writes `unit_purchases` (migration 27), its block in
`unit_add_on_blocks` and their audit entries through the UP-2 service, and opens
the current period in `unit_entitlement_periods` when a purchase needs it. It
changes no table, column or index.

**What changes at deploy.** A holder of `billing.manage` in an organization
with an invoice-paid Standard or Premium plan can buy additional Units; the
first purchase writes the first rows of `unit_purchases`. Rolling UP-3 back
leaves those rows and their Units in place, as the invoicing evidence they are.
No new environment variable.

**Behind a proxy.** The purchase route compares the `Origin` header with the
first `X-Forwarded-Host`, else `Host`. A proxy in front of the web app must pass
the host the browser addressed in one of them, or every purchase is refused
`403`.

## UP-4 — this period's purchases and the invoicing export

**No migration.** UP-4 reads `unit_purchases` with its block, period and
organization, and writes only `audit_logs` (`unit_purchase.exported`, one per
organization an export lists). It changes no table, column or index.

**What changes at deploy.** A holder of `billing.view` sees the period's
purchases on the Units page. The operator command `export-unit-purchases` is
available wherever `apps/ops` runs with `DATABASE_URL`; nothing runs it on a
schedule. No new environment variable.

**The export's read.** It selects purchases across organizations by approval
time. The existing index on `unit_purchases` leads with the organization, so the
read scans the table; an index on `approvedAt` can be added when purchases are
many (ADR-0069 Decision 7).

**The export's lock.** It reads under a `SHARE` lock on `unit_purchases`
(ADR-0069 Decision 6), which PostgreSQL grants only to a role with `UPDATE`,
`DELETE` or `TRUNCATE` on the table. Locally and in CI, the role `DATABASE_URL`
names owns it. A role without those privileges fails the command before
anything is read or audited.

## UP-5 — cancelling a mistaken Unit purchase

**Migration 28, `00000000000028_unit_purchase_cancellations`.** Additive only:

- creates the enum `UnitPurchaseCancellationFault` (`VTAVISION`,
  `CUSTOMER`);
- creates `unit_purchase_cancellations` (purchase, organization, whose
  mistake it was, operator, reason, when), its key the purchase id, with a
  composite foreign key to `unit_purchases` (`id`, `organizationId`),
  `ON DELETE RESTRICT`, and a CHECK on the operator's and the reason's lengths;
- adds the unique index `unit_purchases_id_organizationId_key`, which every
  existing row satisfies because `id` is already the primary key. Building it
  blocks writes to `unit_purchases` for as long as it takes, which is brief
  while purchases are few.

No existing table, column or row is updated or deleted. Rolling back means
dropping the table, the enum and the index, which loses every cancellation: a cancelled
purchase's block would fund reservations again and the export would invoice it.

**What changes at deploy.** The ledger reads each block's cancellation when it
computes a balance, so a cancelled purchase's block funds no new reservation
from the moment the cancellation commits. The operator command
`cancel-unit-purchase` is available wherever `apps/ops` runs with
`DATABASE_URL`; nothing runs it on a schedule. The export's CSV gains two
columns at the end, `cancelled_at` and `to_invoice_yen_ex_tax`: a spreadsheet
or script reading it by position is unaffected, and one reading the total
should read `to_invoice_yen_ex_tax`. No new environment variable.

## DS-1 — the AI disclosure layer v1

**No migration.** DS-1 adds constants to `@app/domain`, six images and a font
under `assets/disclosure/`, and a command run by hand. It reads and writes no
table.

**What changes at deploy.** Nothing anyone can notice: no composition, page or
worker reads the images yet. No new environment variable. The images ship with
the repository; nothing needs to be uploaded or installed.

## DS-2 — real FFmpeg in CI

**No migration.** DS-2 adds test suites, a test configuration and a CI job. It
reads and writes no table.

**What changes at deploy.** Nothing: no application code changes. FFmpeg is
installed only on the CI runner; the worker image is unchanged. No new
environment variable.

## DS-3 — the disclosure mode, frozen at admission

**Migration 29, `00000000000029_disclosure_mode_frozen`** (ADR-0073):

- creates the enum `DisclosureMode` with one value, `THROUGHOUT` (Mode A, the
  disclosure for the whole video);
- adds `disclosureMode` to `generation_jobs` and to
  `generation_deliverable_versions`, `NOT NULL`. Each is added with
  `DEFAULT 'THROUGHOUT'`, so every existing row becomes Mode A, and the default
  is dropped in the same migration, so every later writer must name the mode.

No table, index or constraint is created, and no row is updated or deleted
beyond the new columns' values. Adding a column with a constant default does
not rewrite either table on PostgreSQL 11 or later; the `ALTER TABLE`
statements take a brief exclusive lock each. Rolling back means dropping the two
columns and the enum: nothing reads them outside the two repositories that
write them. Roll the code back with them: code from before DS-3 names no mode,
so it cannot insert into either table while the columns exist, and it would
find every v2 plan's fingerprint wrong on a Transaction I replay.

**What changes at deploy.** Nothing anyone can notice. No route admits a
whole-video generation, and the pipeline after admission is dormant. Versions
planned before migration 29 keep their `sha256:deliverable-input:v1`
fingerprint, which is never rewritten; Transaction I's replay of such a plan now
fails closed with `PARTIAL_PLAN_STATE`, while composition, which does not read
the fingerprint, is unaffected (ADR-0073 Decision 4). Only development databases
can hold one. No new environment variable.

## DS-4 — the Clean Master record

**Migration 30, `00000000000030_clean_master_record`** (ADR-0074):

- creates `generation_deliverable_clean_masters`: `id`, `deliverableVersionId`
  (unique, foreign key to `generation_deliverable_versions`, `ON DELETE
  RESTRICT`), `storageKey`, `sha256`, `sizeBytes` (`BIGINT`), `verifiedAt` and
  `createdAt`, all `NOT NULL`, with no default but `createdAt`'s;
- adds `deliverable_clean_master_key_check`: the key is exactly
  `org/{organization}/internal/clean-masters/{deliverableVersionId}` for a
  non-blank organization segment and the row's own version;
- adds `deliverable_clean_master_receipt_check`: lowercase 64-character hex, and
  a size above zero and at most 2^53 − 1.

No existing table is altered and no row is written, updated or deleted; the new
table is empty, and nothing writes it until DS-5. Creating it takes no lock on
an existing table beyond the foreign key's brief `SHARE ROW EXCLUSIVE` on
`generation_deliverable_versions`. Rolling back means dropping the table:
nothing reads or writes it. Code from before DS-4 runs against the new schema
unchanged, except that it would sign an internal key if one were ever asked for.

**What changes at deploy.** Nothing anyone can notice. The two signed storage
routes now answer a token for an internal key with `401`, and nothing issues
one. No new environment variable.

## DS-5a — the Clean Master encode, and the disclosure laid over it

**No migration.** DS-5a adds two methods to the composer and moves the media
suites onto them. It reads and writes no table.

**What changes at deploy.** Nothing: nothing in production constructs the
composer, and the composition runner still calls only `compose`. No new
environment variable; the composer's new `disclosureLayerDirectory` setting is
a constructor argument, set by nothing yet.

## DS-5b-1 — storing the Clean Master, and checking it before the disclosure

**No migration.** DS-5b-1 adds the master's store and its inspector. It reads
and writes no table; the master's table (migration 30) is still written by
nothing.

**What changes at deploy.** Nothing: nothing in production constructs the store
or the inspector, and the composition runner still calls only `compose`. No new
environment variable.

## DS-5b-2a — composition's records for the Clean Master

**Migration 31, `00000000000031_clean_master_block_codes`** (ADR-0077): two
`ALTER TYPE "DeliverableCompositionBlockCode" ADD VALUE` statements, for
`CLEAN_MASTER_SIZE_LIMIT_EXCEEDED` and `CLEAN_MASTER_UNUSABLE`.

No table or column changes and no row is written, updated or deleted; no
composition row holds either value, because nothing records them yet. Adding
an enum value takes a brief lock on the type and rewrites nothing. PostgreSQL
cannot drop an enum value, so rolling back means leaving both values in place:
code from before DS-5b-2a never writes them, and no row holds them, so it runs
against the new schema unchanged.

- **PostgreSQL 12 or later.** Prisma runs each migration in a transaction, and
  `ALTER TYPE … ADD VALUE` inside a transaction block needs PostgreSQL 12
  (CI and local setup use 16). The new values cannot be used before the
  migration's transaction commits; the migration uses neither.
- **Leaving the values in place is safe only until DS-5b-2b ships.** From then
  the runner can block a row with either code, and code from before DS-5b-2a
  would read a block code it does not know. Rolling back past DS-5b-2b is a
  decision for that milestone's notes.
- **A true down-migration is possible while no row holds either value**:
  recreate the type without them, as migration 19 did for its enum (rename the
  type, create it again with the four original values, cast the
  `blockCode` column across, drop the old type). Check first that
  `SELECT count(*) FROM "generation_deliverable_compositions" WHERE "blockCode"::text
  LIKE 'CLEAN_MASTER_%'` is 0.

**What changes at deploy.** Nothing anyone can notice. Nothing in production
constructs the composition repository, so its new behaviour (the claim's mode
and master key, the master's record in Transaction J2, discovery skipping work
frozen under another profile or planned under a mode the build does not draw)
runs in tests only. No new environment variable.


## DS-5b-2b-1 — composition makes the Clean Master first

**No migration** (ADR-0078). Composition profile v2 keeps every column v1
froze at v1's value, including `crf` 18 for the customer's video, and nothing
in the database constrains `profileKey`. The master's record (migration 30) and
the two block codes (migration 31) are written by the runner from now on, once
anything runs it.

**Rolling back.** To DS-5b-2a's build: safe. That build refuses a row frozen
under v2 at claim and its discovery does not offer one, so such a row waits
rather than being encoded under v1; it knows both block codes; and the master
records and stored masters stay as they are. But a version not yet claimed
would be claimed under v1 and composed with no master and no disclosure, so
once composition is activated, no rollback goes back past this milestone. Past
DS-5b-2a: only while no row holds either new block code, with the same check
DS-5b-2a's notes give, because a build from before it does not know them, and
while no work row frozen under v2 is `PENDING` or `RUNNING`: a build from
before DS-5b-2a does not filter discovery by profile, so it would offer every
such row on every pass and its claim would refuse each one, crowding out work
it can do. Check that `SELECT count(*) FROM "generation_deliverable_compositions"
WHERE "profileKey" = 'vtavision-compose:v2' AND "status" IN ('PENDING', 'RUNNING')`
is 0.

**What changes at deploy.** Nothing anyone can notice: nothing in production
constructs the composition runner. No new environment variable.

## DS-5b-2b-2 — every video is made from a recorded master

**No migration** (ADR-0079). Transaction J2 now refuses a finalize naming no
Clean Master and records the master on every first commit; no schema, enum,
constraint or row changes.

**Rolling back.** To DS-5b-2b-1's build: safe. That build's runner passes a
master on every finalize and its J2 records it, so it writes what this build
writes; it only also accepts a finalize with none, which nothing makes.

**What changes at deploy.** Nothing anyone can notice: nothing in production
constructs the composition runner or calls J2. No new environment variable.

## DS-6a — publication requires the disclosure and the master

**No migration** (ADR-0080). Transaction G now refuses, as a defect, a version
whose composition's frozen profile did not draw its disclosure mode or that
has no Clean Master recorded at its canonical key; no schema, enum, constraint
or row changes.

**Before deploying to a database that holds development data**, find what the
gate will refuse: a version awaiting validation or publication that was
composed under v1, that has no master, or whose master is recorded under a key
that is not its own organization's. Validation discovery no longer offers any
of them, and the claim and Transaction G refuse each with a defect, so each
holds its job in `DELIVERABLE_VALIDATING` and its reservation `RESERVED` until
an operator acts (ADR-0080 Decision 4).

```sql
SELECT count(*)
  FROM "generation_deliverable_versions" v
  JOIN "generation_jobs" j ON j."id" = v."generationJobId"
  JOIN "video_projects" p ON p."id" = j."videoProjectId"
  JOIN "generation_deliverable_compositions" c ON c."deliverableVersionId" = v."id"
  LEFT JOIN "generation_deliverable_clean_masters" m ON m."deliverableVersionId" = v."id"
 WHERE j."state" = 'DELIVERABLE_VALIDATING'
   AND c."status" = 'OUTPUT_VERIFIED'
   AND (c."profileKey" <> 'vtavision-compose:v2'
        OR m."id" IS NULL
        OR m."storageKey" <> 'org/' || p."organizationId" || '/internal/clean-masters/' || v."id");
```

This build cannot make such a row: it composes only under v2, and Transaction
J2 records the master at that key in the receipt's commit. Production holds
none: nothing has ever composed there.

**Rolling back.** To DS-5b-2b-2's build: safe. That build publishes everything
this build publishes, and also the versions this build refuses, which this
build cannot make.

**What changes at deploy.** Nothing anyone can notice: nothing in production
constructs the validation runner or calls Transaction G. No new environment
variable.

## DS-6b — a deliverable must measure its planned size and length

**No migration** (ADR-0081). An off-plan video is recorded `INVALID_MEDIA` with
an existing reason (`VIDEO_DIMENSIONS_INVALID` or `DURATION_INVALID`), and
Transaction G refuses, as a defect, a `VALID` verdict whose stored facts are off
plan; no schema, enum, constraint or row changes.

**Before deploying to a database that holds development data**, find the
`VALID` verdicts awaiting publication that DS-6a's build wrote with off-plan
facts. Discovery no longer offers them and Transaction G refuses them, so each
holds its job in `DELIVERABLE_VALIDATING` and its reservation `RESERVED` until
an operator acts (ADR-0081 Decision 3).

```sql
SELECT count(*)
  FROM "generation_deliverable_validations" w
  JOIN "generation_deliverable_versions" v ON v."id" = w."deliverableVersionId"
  JOIN "generation_jobs" j ON j."id" = v."generationJobId"
  JOIN "generation_deliverable_compositions" c ON c."deliverableVersionId" = v."id"
 WHERE j."state" = 'DELIVERABLE_VALIDATING'
   AND w."status" = 'VALID'
   AND (w."videoWidth" <> c."targetWidthPx"
        OR w."videoHeight" <> c."targetHeightPx"
        OR abs(w."durationMs" - j."requestedDurationSeconds"::bigint * 1000)
           > (1000 * c."frameRateDenominator"::bigint + c."frameRateNumerator" - 1)
             / c."frameRateNumerator");
```

Only a validator returning facts the composer did not produce, such as a test
fake, or a row altered by hand, can have written one. Production holds none:
nothing has ever composed there.

**Rolling back.** To DS-6a's build: safe. That build publishes everything this
build publishes, and also off-plan videos, which the media suites show this
build's composer does not make. An `INVALID_MEDIA` verdict this build wrote for an off-plan video stays
terminal under that build too.

**What changes at deploy.** Nothing anyone can notice: nothing in production
constructs the validation runner or calls Transaction G. No new environment
variable.

## GS-1 — a failed deliverable settles its job in the same commit

**No migration** (ADR-0082). A composition `BLOCKED` and a terminal non-`VALID`
verdict now settle their job in their own commit: an initial generation becomes
`FAILED_TERMINAL` with its reservation `RELEASED`, and a replacement returns to
`DELIVERABLE_READY` with its pointer and its consumed reservation unchanged.
Every state and column already exists; no schema, enum, constraint or row
changes.

**Before deploying to a database that holds development data**, find the
terminal rows an earlier build wrote without settling. Discovery offers none of
them, and a replay of one now throws `SETTLEMENT_INCOMPLETE` rather than
settling it late (ADR-0082 Decision 5), so each keeps its job and, for an
initial generation, its reservation where they are until an operator acts.

```sql
SELECT j."id" AS "jobId", j."state"::text AS "jobState",
       res."state"::text AS "reservationState"
  FROM "generation_jobs" j
  JOIN "generation_deliverable_versions" v ON v."generationJobId" = j."id"
  LEFT JOIN "generation_reservations" res ON res."generationJobId" = j."id"
  LEFT JOIN "generation_deliverable_compositions" c ON c."deliverableVersionId" = v."id"
  LEFT JOIN "generation_deliverable_validations" w ON w."deliverableVersionId" = v."id"
 WHERE v."ordinal" = (SELECT MAX(sib."ordinal")
                        FROM "generation_deliverable_versions" sib
                       WHERE sib."generationJobId" = j."id")
   AND ((j."state" = 'COMPOSING' AND c."status" = 'BLOCKED')
     OR (j."state" = 'DELIVERABLE_VALIDATING'
         AND w."status" IN ('INVALID_MEDIA', 'INTEGRITY_MISMATCH')));
```

Production holds none: nothing has ever composed there.

**Rolling back.** To DS-6b's build: safe. That build settles nothing. A job this
build failed is `FAILED_TERMINAL`, which has no outgoing edge and which no
discovery offers; a replacement this build rolled back is `DELIVERABLE_READY`
with the customer's video, which that build handles as any delivered job.

**What changes at deploy.** Nothing anyone can notice: nothing in production
constructs the composition or validation runner. No new environment variable.

## GS-2a — a scene whose attempts ended without a video settles its job

**No migration** (ADR-0083). A new transaction, Transaction K, settles a scene
request whose attempts have all ended, the newest without a video: an initial
generation's request, scene and job become `FAILED_TERMINAL` and its reservation
`RELEASED` (unless reconciliation already released it); a scene regeneration's
request becomes `FAILED_TERMINAL` and its scene and job return to `READY` and
`DELIVERABLE_READY` with the customer's video. Every state and column already
exists; no schema, enum, constraint or row changes at deploy.

**Rows written before this build.** Unlike ADR-0082's settlement, this one is a
sweep over durable facts, so its first pass on a database that holds development
data settles every request already in that shape, with that pass's instant as
`failedAt` and `releasedAt`. Nothing runs the pass in production, and production
holds no such row: no attempt has ever been sent there.

**Rolling back.** To GS-1's build: safe. That build settles nothing. Every row
this build settled is `FAILED_TERMINAL`, which has no outgoing edge and which no
discovery offers, or a regeneration rolled back to `READY` and
`DELIVERABLE_READY` with the customer's video, which that build handles as any
delivered job.

**What changes at deploy.** Nothing anyone can notice: nothing in production
constructs the settlement's runner or repository. No new environment variable.

## GS-2b — a failed job's other scenes close

**No migration** (ADR-0084). A new transaction, Transaction L, closes an open
scene of a `FAILED_TERMINAL` job once nothing of it is at the provider: a scene
that never started becomes `CANCELLED` with its pending request; one that started,
or whose request was admitted, becomes `FAILED_TERMINAL`, its request
`FAILED_TERMINAL` (or `CANCELLED` if it was never admitted) and each of its
`QUEUED` attempts `CANCELLED_PRE_SUBMISSION` (its legacy `state` column
untouched).
The job and its reservation are not written. Every state, column and edge
already exists; no schema, enum, constraint or row changes at deploy.

**Rows written before this build.** A sweep over durable facts, as for GS-2a:
its first pass on a database that holds development data closes every open
scene of a job already failed, with that pass's instant as `failedAt`. Nothing
runs the pass in production, and production holds no such row: no attempt has
ever been sent there.

**Rolling back.** To GS-2a's build: safe. That build closes nothing. Every row
this build closed is `CANCELLED`, `FAILED_TERMINAL` or
`CANCELLED_PRE_SUBMISSION`, none of which has an outgoing edge or is offered by
any orchestration discovery.

**What changes at deploy.** Nothing anyone can notice: nothing in production
constructs the closure's runner or repository. No new environment variable.


## GS-3 — a shared folder holds development and CI objects

**No migration** (ADR-0085). No schema, enum, constraint or row changes.

**A new optional environment variable, `SHARED_STORAGE_DIR`**: an absolute
folder in which the web app keeps stored objects, to be shared with the worker.
The schema refuses a relative path, and refuses the variable altogether when
`NODE_ENV=production`. Unset, the web app keeps objects in its own memory, as
before.

**Objects stored before this build.** None move. Set for the first time, the
variable starts the web app on an empty folder; what the in-memory store held,
lost at every restart anyway, is not copied.

**Rolling back.** To GS-2b's build: safe. That build ignores the variable and
keeps objects in memory again; the folder stays on disk until deleted.

**What changes at deploy.** Nothing in production: the variable is refused
there, and unset it changes nothing.

## GS-4a — a storyboard is saved in one commit

**No migration** (ADR-0086). No schema, enum, constraint or row changes, and
no new environment variable.

**What changes at deploy.** Composing a storyboard now saves its scenes, its
`STORYBOARD_READY` status and its fingerprint in one transaction that first
locks the project row (`FOR NO KEY UPDATE`). Two compositions of one project
take turns instead of failing on the scene position index. Storyboards already
saved are not rewritten; one whose scenes and fingerprint came from different
compositions, if any exists, keeps reading as it does until it is composed
again.

**Rolling back.** To GS-3's build: safe. That build saves the scenes and the
project in two commits again; the rows have the same shape either way.

## GS-4b — the start key

**Migration 32, `00000000000032_generation_start_key`** (ADR-0087). Adds
`generation_jobs."idempotencyKey"` (`TEXT`, nullable), the unique index
`generation_jobs_videoProjectId_idempotencyKey_key` on `("videoProjectId",
"idempotencyKey")`, and the check `generation_jobs_idempotency_key_check`
(`NULL`, or 1 to 200 characters). No row is written: every existing job keeps a
`NULL` key, and PostgreSQL treats `NULL`s as distinct, so the index accepts them
all. No new environment variable.

**What changes at deploy.** Nothing a customer sees. The start commit that
writes the key is constructed by tests only; GS-4c's service and GS-10's route
will call it. Building the index scans `generation_jobs` once.

**Rolling back.** To GS-4a's build: safe with the column left in place, since
that build never reads or writes it. To remove it as well:

```sql
ALTER TABLE "generation_jobs" DROP CONSTRAINT "generation_jobs_idempotency_key_check";
DROP INDEX "generation_jobs_videoProjectId_idempotencyKey_key";
ALTER TABLE "generation_jobs" DROP COLUMN "idempotencyKey";
```

and delete migration 32's row from `_prisma_migrations`. Any key already written
is lost with the column, so a replay of that start would no longer find its job.

## GS-4c — the start service

**No migration** (ADR-0088). No schema, enum, constraint or row changes, and
no new environment variable.

**What changes at deploy.** Nothing a customer sees. The start service and the
replay read it adds to the start repository are constructed by tests only;
GS-10's route will construct them. The replay read uses migration 32's index on
`("videoProjectId", "idempotencyKey")`. The start commit, also unused in
production, now holds the project's Property row `FOR SHARE` with the
project's, so once GS-10 constructs it a Property deletion waits for a start
committing on one of its projects (one short transaction).

**Rolling back.** To GS-4b's build: safe, since nothing in production calls
what GS-4c adds.

## GS-5a-1 — the route table and price catalog are passed in

**No migration** (ADR-0089). No schema, enum, constraint or row changes, and
no new environment variable.

**What changes at deploy.** Nothing. Every caller that passes no route policy
or price catalog gets production's, which are the same tables as before, and
nothing outside tests passes another. The authorization record's
`routingPolicyVersion` is the version of the policy used, which for production
is the same `ROUTING_POLICY_VERSION` as before.

**Rolling back.** To GS-4c's build: safe, since nothing in production calls
what GS-5a-1 adds.

## GS-5a-2 — the test route is built only outside production

**No migration** (ADR-0090). No schema, enum, constraint or row changes, and
no new environment variable.

**What changes at deploy.** Nothing. The test route's factory refuses
production and nothing outside tests calls it. Where it is used, in
development and CI, attempt admission records its fixed exchange rate
(`fx_dev_fixed_usd_jpy_150`) in `fx_rate_snapshots` on first use, as it does
any rate.

**Rolling back.** To GS-5a-1's build: safe, since nothing in production calls
what GS-5a-2 adds.

## GS-5b — a billing cycle's revenue is read from its period

**No migration** (ADR-0091). No schema, enum, constraint or row changes, and
no new environment variable. The reader reads `unit_entitlement_periods`,
`unit_purchases` and `unit_purchase_cancellations` and writes nothing.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
paid-submission service, so no production code calls the reader.

**Rolling back.** To GS-5a-2's build: safe, since nothing in production calls
what GS-5b adds.

## GS-6 — the test provider makes a real clip from the photo

**No migration** (ADR-0092). No schema, enum, constraint or row changes, and
no new environment variable. The studio keeps its clips in a folder it is
given, outside the database and outside the shared storage's objects.

**What changes at deploy.** Nothing. Nothing outside tests builds the studio
or the FFmpeg clip maker, and both refuse production.

**Rolling back.** To GS-5b's build: safe, since nothing in production calls
what GS-6 adds.

## GS-7a — the concurrent-job limit and the launch plan

**No migration** (ADR-0094). No schema, enum, constraint or row changes, and
no new environment variable. The limit is a field of the plan catalog, which is
code.

**What changes at deploy.** Nothing. Nothing outside tests builds the launch
planner, and the media-recovery planner prices exactly as before.

**Rolling back.** To GS-6's build: safe, since nothing in production calls
what GS-7a adds.

## GS-7b — the launch commit

**No migration** (ADR-0095). No schema, enum, constraint or row changes, and
no new environment variable. The launch lock is a transaction-scoped advisory
lock, which leaves nothing behind.

**What changes at deploy.** Nothing. Nothing outside tests builds the launch
runner or its repository, and no existing caller's behaviour changes:
`applyLockedTransition` is only exported within the package.

**Rolling back.** To GS-7a's build: safe, since nothing in production calls
what GS-7b adds.

## GS-7c-1 — the boundary an orchestrated attempt crosses

**No migration** (ADR-0096). No schema, enum, constraint or row changes, and
no new environment variable. The gate's audit entry uses the existing
`audit_logs` table; its source lock is a row lock, released at commit.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
paid-submission gate or the legacy executor. The legacy executor's queries now
also require `orchestrationState IS NULL`, which every legacy row already has.

**Rolling back.** To GS-7b's build: safe, since nothing in production calls
either.

## GS-7c-2a — finding an attempt to send, and ending one refused for good

**No migration** (ADR-0097). No schema, enum, constraint or row changes, and
no new environment variable. The ending writes `CANCELLED_PRE_SUBMISSION`, a
state the schema already allows without a boundary instant, and an event in the
existing `generation_transition_events` table.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
attempt submission repository.

**Rolling back.** To GS-7c-1's build: safe, since nothing in production calls
what GS-7c-2a adds.

## GS-7c-2b — sending an attempt once, and recording the answer

**No migration** (ADR-0098). No schema, enum, constraint or row changes, and
no new environment variable. A send writes through the gate's arm and the
submission outcome, which already exist; discovery's cursor is a query
predicate on `createdAt` and `id`, which the existing order already uses.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
sender, the repository or the adapter.

**Rolling back.** To GS-7c-2a's build: safe, since nothing in production calls
what GS-7c-2b adds.

## GS-7d-1 — ending a waiting job that can never launch

**No migration** (ADR-0099). No schema, enum, constraint or row changes, and
no new environment variable. The ending writes the job's `RESERVED →
FAILED_TERMINAL` and the reservation's `RESERVED → RELEASED`, both states and
columns that already exist; its events go to the existing transition history,
with a new event type (`job.ended_unlaunchable`) in a free-text column.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
ending repository or the launch runner.

**Rolling back.** To GS-7c-2b's build: safe, since nothing in production calls
what GS-7d-1 adds. A job a test ended stays ended; its Units stay released.

## GS-7d-2 — ending a generating job's attempt whose Property was deleted

**No migration** (ADR-0100). No schema, enum, constraint or row changes, and
no new environment variable. The ending writes the attempt's `QUEUED →
CANCELLED_PRE_SUBMISSION`, a state and columns that already exist, with
`PROPERTY_DELETED` in the free-text `normalizedErrorCode`; its event goes to
the existing transition history with a new event type
(`attempt.ended_property_deleted`) in a free-text column.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
attempt submission repository or the sender.

**Rolling back.** To GS-7d-1's build: safe, since nothing in production calls
what GS-7d-2 adds. An attempt a test ended stays ended.

## Property rename and deletion as conditional writes (ADR-0101)

**No migration.** No schema, enum, constraint or row changes, and no new
environment variable. A rename now writes with one conditional `UPDATE …
RETURNING`, and a deletion with one conditional `updateMany`, each on the id,
the organization and a status other than `DELETED`, the columns they already
wrote.

**What changes at deploy.** Nothing a customer reaches: no route renames or
deletes a Property yet.

**Rolling back.** To GS-7d-2's build: safe, with the lost update ADR-0101 fixes
back in the code, unreachable from any route.

## GS-7d-3a — ending a deleted Property's launched job before its video is assembled

**No migration** (ADR-0102). No schema, enum, constraint or row changes, and
no new environment variable. The ending writes a job's move from
`GENERATING`, `SCENES_READY` or `COMPOSITION_PENDING` to `FAILED_TERMINAL` and
a reservation's `RESERVED → RELEASED`, states and columns that already exist.
Its events go to the existing transition history, the job's with a new event
type (`job.ended_property_deleted`) in a free-text column.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
ending's repository or the launch runner.

**Rolling back.** To the build before it: safe, since nothing in production
calls what GS-7d-3a adds. A job a test ended stays ended, its Unit released.

## GS-7d-3b — Transaction G refuses a deleted Property's first video

**No migration** (ADR-0103). No schema, enum, constraint or row changes, and
no new environment variable. A refused publication writes a job's
`DELIVERABLE_VALIDATING → FAILED_TERMINAL` and a reservation's release, states
and columns that already exist, through the failure settlement of ADR-0082.
Its events go to the existing transition history, the job's with the type
ADR-0102's ending records (`job.ended_property_deleted`) and both with
`PROPERTY_DELETED` as their reason code, the code every deleted Property's
ending carries.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
validation repository or its runner.

**Rolling back.** To GS-7d-3a's build: safe, since nothing in production calls
Transaction G. A job a test ended stays ended, its Unit released.

## GS-8 — planning a video's composition once its scenes are ready

**No migration** (ADR-0104). No schema, enum, constraint or row changes, and no
new environment variable. The candidate query reads existing tables and
writes nothing; Transaction I, which the runner calls, is unchanged.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
runner, and nothing but the runner calls the plan repository.

**Rolling back.** To GS-7d-3b's build: safe. A job a test planned stays
`COMPOSITION_PENDING` with its version and inputs, as Transaction I always
left it.

## GS-9a — the launch window moves

**No migration** (ADR-0105). No schema, enum, constraint or row changes, and no
new environment variable. The launch candidate query reads existing columns,
`generation_jobs.createdAt` among them, and writes nothing.

**What changes at deploy.** Nothing. Nothing outside tests constructs the
launch runner or its repository.

**Rolling back.** To GS-8's build: safe. The cursor is never stored, so
nothing is left behind.

## GS-9b-1 — the development pipeline's assembly

**No migration** (ADR-0106). No schema, enum, constraint or row changes, and no
new environment variable. The assembly reads `SHARED_STORAGE_DIR`,
`STORAGE_SIGNING_SECRET`, `NODE_ENV` and `VIDEO_PROVIDER`, which exist.

**What changes at deploy.** Nothing. Nothing calls the assembly, and it is
refused in production.

**Rolling back.** To GS-9a's build: safe. The assembly stores nothing of its
own; the folders it creates are the shared folder and the test provider's.

## GS-9b-2 — the development pipeline's steps after the copy

**No migration** (ADR-0107). No schema, enum, constraint or row changes, and no
new environment variable.

**What changes at deploy.** Nothing. Nothing calls the assembly, and it is
refused in production. CI's database job now installs FFmpeg; a local
`pnpm test:db` needs `ffmpeg` and `ffprobe`.

**Rolling back.** To GS-9b-1's build: safe. The assembly stores nothing of its
own; what its steps write is the rows and objects the steps already write.

## GS-9c — the development pipeline command

**No migration** (ADR-0108). No schema, enum, constraint or row changes, and no
new environment variable. The command reads the variables the assembly already
reads, and `DATABASE_URL`.

**What changes at deploy.** Nothing. The command is the worker's `pipeline`
script, which nothing runs by itself; it is refused in production, on a
database not on this machine, and on one holding any attempt of a provider
other than the test provider.

**Rolling back.** To GS-9b-2's build: safe. The command stores nothing of its
own; what its steps write is the rows and objects the steps already write.

## GS-10a — what the start screen offers

**No migration** (ADR-0109). No schema, enum, constraint or row changes, and no
new environment variable.

**What changes at deploy.** Nothing. The offer is a read on the start service,
which nothing outside tests constructs until GS-10c's route.

**Rolling back.** To GS-9c's build: safe. The offer writes nothing.

## GS-10b — one video of a project at a time

**No migration** (ADR-0110). No schema, enum, constraint or row changes, and no
new environment variable. A unique index cannot express the rule, which spans
a job and its reservation; the start commit's read under its new project-start
advisory lock does.

**What changes at deploy.** Nothing. The start commit and service are
constructed by tests only until GS-10c's route.

**Existing data.** None is needed: before this build nothing outside tests
started a video. A project that already holds two jobs is answered with the
newest one that holds it.

**Rolling back.** To GS-10a's build: safe. Nothing is stored; the lock is
transaction-scoped.

## GS-10c — the start route, in development only

**No migration** (ADR-0111). No schema, enum, constraint or row changes, and no
new environment variable.

**What changes at deploy.** In production, nothing: the route answers `404`
and no start is built. In development with `VIDEO_PROVIDER=fake` (the
default), `POST /api/video-projects/{projectId}/generations` starts videos;
nothing on the site posts to it until GS-10d's page.

**Rolling back.** To GS-10b's build: safe. Jobs started through the route stay
as any started job does, and the development pipeline command takes them on.

## GS-10d — the start page, in development only

**No migration** (ADR-0112). No schema, enum, constraint or row changes, and no
new route or environment variable.

**What changes at deploy.** In production, nothing: the start page is not
found and the project page has no link to it. In development with
`VIDEO_PROVIDER=fake` (the default), the project page links to the start page,
whose form starts the video.

**Rolling back.** To GS-10c's build: safe. Nothing is stored by the page;
videos started from it stay as any started video does.

## GS-11a — a project's video, as its customer sees it

**No migration** (ADR-0113). No schema, enum, constraint or row changes, and no
new route or environment variable. The read uses the existing indexes on
`generation_jobs."videoProjectId"`, `generation_reservations."generationJobId"`
and `generation_scenes."generationJobId"`.

**What changes at deploy.** Nothing. The read is constructed by tests only
until GS-11b's project page.

**Rolling back.** To GS-10d's build: safe. The read writes nothing.

## GS-11b — a project's video on its project page

**No migration** (ADR-0114). No schema, enum, constraint or row changes, and no
new route or environment variable.

**What changes at deploy.** The project page reads its project's newest video.
Where nothing can start a video, as in production, no project has one and the
page shows nothing new. A video not delivered whose Units were used is shown as
unreadable and logged as an error (`component: "video-progress"`), with its
id, organization and project.

**Rolling back.** To GS-11a's build: safe. The page writes nothing.

## GS-12a — serving a stored video, a range at a time

**No migration** (ADR-0115). No schema, enum, constraint or row changes, and no
new route path or environment variable. No stored key moves: scene videos stay at
`org/{organizationId}/generations/{attemptId}/output` and are refused by the
signers and the verifier by that segment.

**What changes at deploy.** The signed download route streams what it serves
and answers byte ranges, for photos too: a photo's bytes, content type and
headers are as before, plus `Accept-Ranges: bytes`, and a request with a
`Range` header the photo holds bytes of is answered `206`. `HEAD` is answered
by the route itself, and the `401` and `404` answers are no longer cacheable. A
link that names a scene video is refused as unauthorized; nothing has ever
signed one.

**Rolling back.** To GS-11b's build: safe. Nothing is written, and no link a
customer holds names a video.

## GS-12b-1 — a link to watch a project's delivered video

**No migration** (ADR-0116). No schema, enum, constraint or row changes, and no
new route, permission or environment variable. The progress read selects the
job's `currentDeliverableVersionId` itself instead of whether it is set.

**What changes at deploy.** Nothing a customer reaches: no page or route
constructs the link service yet, so no link to a video is given and no
`video.preview_link_issued` entry is written. The project page reads the same
progress as before.

**Rolling back.** To GS-12a's build: safe. Nothing is written.

## GS-12b-2 — the delivered video on the project page

**No migration** (ADR-0117). No schema, enum, constraint or row changes, and no
new route, permission or environment variable.

**What changes at deploy.** The project page asks for a link to a project's
video when its progress shows it completed, and plays it; each such page load,
and each renewal the player asks for, writes one `video.preview_link_issued`
audit entry. Where nothing can start a video, as in production (ADR-0111), no
project has one and the page is unchanged.

**Rolling back.** To GS-12b-1's build: safe. The audit entries already written
stay; nothing else is written.

## GS-12c-1 — a download link that names the file it saves

**No migration** (ADR-0118). No schema, enum, constraint or row changes, and no
new route, permission or environment variable.

**What changes at deploy.** Nothing a customer sees: nothing signs a named link
yet, so no token names a file and the signed download route answers exactly as
before. Tokens already given stay valid: a token's payload without a name is
unchanged.

**Rolling back.** To GS-12b-2's build: safe. Nothing is written, and no token
given before the rollback names a file.

## GS-12c-2 — a link to download a project's delivered video

**No migration** (ADR-0119). No schema, enum, constraint or row changes, and no
new route, permission or environment variable. The audit action
`video.download_link_issued` is a value in the audit log's text column.

**What changes at deploy.** Nothing a customer sees: nothing outside tests
constructs `VideoDownloadService`, so no download link is given, no token names
a file and nothing new is audited.

**Rolling back.** To GS-12c-1's build: safe. Nothing is written.

## GS-12c-3 — the download on the project page

**No migration** (ADR-0120). No schema, enum, constraint or row changes, and no
new permission or environment variable. One route is added:
`POST /api/video-projects/{projectId}/download`.

**What changes at deploy.** A member holding `video.download` sees a "Download
video" button under a delivered video on its project page; each press that
gives a link writes one `video.download_link_issued` entry (ADR-0119). Where
nothing can start a video, as in production (ADR-0111), no project has one and
the page is unchanged.

**Rolling back.** To GS-12c-2's build: safe. The audit entries already written
stay; a link already given keeps working until it runs out, and a page loaded
before the rollback posts to a route that is gone (`404`).

## GS-13a — the browser test

**No migration** (ADR-0121). No schema, enum, constraint or row changes, and no
route, permission or environment variable of the app's. A development
dependency is added (`@playwright/test` 1.56.1), with a root script
(`pnpm test:e2e`) and a CI job (`e2e`).

**What changes at deploy.** Nothing: the browser test runs only in CI and on a
developer's machine, against a disposable database.

**Rolling back.** To GS-12c-3's build: safe. Nothing is written but the test's
own rows in its own database.

## GS-13b — analyze photos from the review page

**No migration** (ADR-0122). No schema, enum, constraint or row changes, and no
route, permission or environment variable. The review page gains a button that
calls the existing analysis route.

**What changes at deploy.** A member holding `asset.upload` sees the button on
a Property's review page while a ready photo has no analysis. Pressing it
analyzes those photos with the deterministic analyzer, as the route already
did for any client calling it.

**Rolling back.** To GS-13a's build: safe. Analyses the button started stay,
as any analysis the route made does.

## GS-13c-1 — the start refuses scenes no route can make

**No migration** (ADR-0123). No schema, enum, constraint or row changes, and no
route, permission or environment variable. The start and its offer answer two
new refusals, read from code (the route policy and model catalog the planner
is handed).

**What changes at deploy.** Nothing in production, where the start is not
built (ADR-0111). In development with the test provider, a storyboard with a
scene outside 5 to 15 seconds is no longer started; a job started from one
before stays waiting, as it did.

**Rolling back.** To GS-13b's build: safe. Nothing is written by the check;
the start would again admit a storyboard the launch cannot route.

## GS-13c-2 — the browser test makes and downloads a video

**No migration** (ADR-0124). No schema, enum, constraint or row changes, and no
route, permission, environment variable or production code. The browser test
gains a second test and its helpers; it runs the development pipeline command
itself, with a kept folder under `.e2e/` (git-ignored).

**What changes at deploy.** Nothing: the browser test runs only in CI and on a
developer's machine, against a disposable database.

**Rolling back.** To GS-13c-1's build: safe. Nothing is written but the test's
own rows in its own database, and clips in its own folder.

## GS-13d — the browser test of a video that is not made

**No migration** (ADR-0125). No schema, enum, constraint or row changes, and no
route, permission, environment variable or production code. The browser test
gains a third test, which runs the development pipeline's own steps in its
process with a clip maker that makes no clip.

**What changes at deploy.** Nothing: the browser test runs only in CI and on a
developer's machine, against a disposable database.

**Rolling back.** To GS-13c-2's build: safe. Nothing is written but the test's
own rows in its own database.

## AT-1 — the product sends email through a port

**No migration** (ADR-0126). No schema, enum, constraint or row changes, and no
route, permission or page. One optional environment variable,
`EMAIL_OUTBOX_DIR`, is accepted only as an absolute path outside production;
nothing reads it yet.

**What changes at deploy.** Nothing. A production environment must leave
`EMAIL_OUTBOX_DIR` unset: the environment schema refuses it there, as it
refuses `SHARED_STORAGE_DIR`.

## AT-2 — an organization is created in one transaction

**No migration** (ADR-0127). No schema, enum, constraint or row changes. The
organization, its founding `OWNER` membership and `organization.created` are
now written in one transaction, using the existing unique key on
`organizations.slug` to detect a slug taken meanwhile.

**What changes at deploy.** Nothing. Organizations created before AT-2 are
unchanged; one left without an `OWNER` by an interrupted creation, if any
exists, is not repaired.

## AT-3a — email verification links

**Migration 33** (`00000000000033_account_links`, ADR-0128). Additive only:

- enum `AccountLinkPurpose` (`EMAIL_VERIFICATION`, `PASSWORD_RESET`);
- `users."emailVerifiedAt"`, nullable, with no default;
- table `account_links`, with a unique `tokenHash`, an index on (`userId`,
  `purpose`), a foreign key to `users` that cascades on delete, and two
  CHECKs: `account_links_tokenHash_check` (64 lower-case hex characters) and
  `account_links_window_check` (expires after it is made; used, if at all,
  not before it is made). Prisma cannot express the CHECKs, so the schema
  drift check does not see them.

No existing row is updated or deleted, and migrations 0 to 32 are not touched.

**What changes at deploy.** Nothing a person sees. Every existing user reads as
unverified, and nothing checks the column until AT-3b. No production deployment
is recorded, so only development and CI databases are known to hold users;
AT-3b confirms that before its guard ships.

**Rolling back.** To AT-2's build: safe while the table is unused. Reverting the
schema means dropping `account_links`, its enum and `users."emailVerifiedAt"`,
which loses any verification recorded since.

## AT-3b — email verification is required

**No migration** (ADR-0129). Migration 33 stays the last.

**What changes at deploy.** Every account whose address is not verified, which
is every account made before AT-3b, meets the verify page at its next sign-in
and reaches nothing else until it opens a link mailed to it. Confirmed: no
production database holds users (ADR-0054 Decision 7's gates are all BLOCKED,
`infra/` holds no deployment, and ADR-0126 Decision 3 records production as
not running). Development and CI accounts verify through the outbox:
set `EMAIL_OUTBOX_DIR` and `APP_BASE_URL` (`docs/local-setup.md`, section 3c).
A production deployment cannot verify anyone until an email service is chosen.

**Rolling back.** To AT-3a's build: safe. Nothing is written that AT-3a cannot
read; verifications recorded since stay, and are again checked by nothing.

## AT-4a — an account is registered in one transaction

**No migration** (ADR-0130). Migration 33 stays the last.

**What changes at deploy.** Nothing in the schema or the data. Sign-up writes
its three rows in one transaction; accounts made before are not checked.

**Rolling back.** To AT-3b's build: safe. Sign-up again writes its rows in
separate steps.

## AT-4b-1 — password reset links, and a sign-in with a replaced password

**No migration** (ADR-0131). Migration 33 stays the last; `account_links`
already accepts `PASSWORD_RESET`.

**What changes at deploy.** Nothing in the schema or the data. Each sign-in
now makes its session in a short transaction that locks the user's row
`FOR SHARE`.

**Rolling back.** To AT-4a's build: safe. No reset link is made before AT-4c,
and sessions are unchanged.

## AT-4b-2 — resetting a password with a link

**No migration** (ADR-0132). Migration 33 stays the last.

**What changes at deploy.** Nothing in the schema or the data, and nothing
reachable: no page or route resets a password until AT-4c.

**Rolling back.** To AT-4b-1's build: safe. No link can have been used, since
nothing reaches the reset.

## AT-4c — the password reset pages

**No migration** (ADR-0133). Migration 33 stays the last.

**What changes at deploy.** Nothing in the schema or the data. Password reset
becomes reachable from the sign-in page. Asking for a link needs
`EMAIL_OUTBOX_DIR` and `APP_BASE_URL`, as email verification does; without
them, and in production, which has no email service yet, the page answers the
same and nothing is mailed.

**Rolling back.** To AT-4b-2's build: safe. A link already mailed stops
working until the pages return, and a password already reset stays reset.

## AT-5 — the members page

**No migration** (ADR-0134). Migration 33 stays the last.

**What changes at deploy.** Nothing in the schema or the data. The members page
appears, linked from the dashboard, and only reads.

**Rolling back.** To AT-4c's build: safe. Nothing was written.

## AT-6a — one pending invitation per address

**Migration 34** (`00000000000034_one_pending_invitation`, ADR-0135): one
partial unique index, `invitations_one_pending_per_email`, on
`("organizationId", "email")` where `status = 'PENDING'`. It is added by raw
SQL: Prisma cannot express the `WHERE`, so the schema drift check does not see
it, and the schema carries a comment instead.

**What changes at deploy.** The index is built. No route has created an
invitation yet, so no environment holds two pending invitations of one
address; if one did, the migration would fail rather than choose between them.
No row is changed. Nothing reachable changes: no page or route invites or
cancels until AT-6b.

**Rolling back.** To AT-5's build: drop the index
(`DROP INDEX "invitations_one_pending_per_email";`), or leave it: AT-5's build
writes no invitation. An invitation already marked `EXPIRED` or `REVOKED`
stays so.

## AT-6b — inviting and cancelling from the members page

**No migration** (ADR-0136). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. The members
page gets the invite form and the cancel buttons, and two form posts appear.
Inviting needs `EMAIL_OUTBOX_DIR` and `APP_BASE_URL`, as email verification
does; without them the page says nothing was saved. Production has no email
service yet, so nothing is mailed there. The link's page, `/accept-invitation`,
arrives with AT-7.

**Rolling back.** To AT-6a's build: safe. Invitations already made stay
pending, taking their seats until they expire after 7 days; that build cannot
cancel them, and nothing can accept them yet.

## AT-7a — accepting an invitation

**No migration** (ADR-0137). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data, and nothing
reachable: no page or route accepts an invitation until AT-7b.

**Rolling back.** To AT-6b's build: safe. Nothing accepts in either build.

## AT-7b — opening and accepting an invitation

**No migration** (ADR-0138). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. The page
`/accept-invitation` and two form posts appear, and the emailed links AT-6b
sent start to work: invitations still pending can be accepted. Accepting needs
no email configuration. A browser may now hold a `rev_invitation` cookie for
up to a day.

**Rolling back.** To AT-7a's build: safe. Memberships made by accepting stay.
The links of invitations still pending lead nowhere again, and a waiting
`rev_invitation` cookie is ignored until it expires.

## AT-8a — changing a member's role

**No migration** (ADR-0139). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. One form post
appears, and the members page shows an `OWNER` or `ADMIN` a role form on the
other members whose role it may give. A change is audited as
`member.role_changed`, as the service always did.

**Rolling back.** To AT-7b's build: safe. Roles changed stay as they are; the
page no longer offers to change them.

## AT-8b — removing a member

**No migration** (ADR-0140). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. One form post
appears, and the members page shows an `OWNER` or `ADMIN` a removal form on
the other members whose role it may give. A removal is audited as
`member.removed`, as the service always did.

**Rolling back.** To AT-8a's build: safe. Removed members stay removed, and
their Properties stay unassigned; the page no longer offers to remove anyone.

## AT-9a — the groups page

**No migration** (ADR-0141). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. One page and
one form post appear, and the dashboard links the page. A creation is
audited as `group.created`, as the service always did.

**Rolling back.** To AT-8b's build: safe. Groups created stay, with their
audit entries; no page shows them until AT-9a returns.

## AT-9b — renaming and deleting a group

**No migration** (ADR-0142). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. The groups
page gains a rename form on each group for a holder of `group.manage`, and a
delete form for an `OWNER` or `ADMIN` holding it, each with its form post. A
rename is audited as `group.renamed` and a deletion as `group.deleted`, as
the service always did.

**Rolling back.** To AT-9a's build: safe. Renamed groups keep their names and
deleted groups stay deleted, their Properties ungrouped; the page no longer
offers either change.

## AT-9c — adding and removing a group's members

**No migration** (ADR-0143). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. The groups
page gains an add form on each group and a remove form on each member, for
a viewer who may assign the member's role, each with its form post. An
addition is audited as `group.member_added` and a removal as
`group.member_removed`, as the service always did. A `MANAGER` added to a
group reaches the Properties assigned to it at once (ADR-0064).

**Rolling back.** To AT-9b's build: safe. Members added stay in their groups
and members removed stay out; the page no longer offers either change.

## AT-10a — changing a Property's assignment on its page

**No migration** (ADR-0144). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. The Property
page shows an `OWNER` or `ADMIN` the Property's responsible user and group,
with a form that changes them. A change is audited as
`property.assignment_changed` and a refusal as `property.assignment_refused`,
as the service always did. A `MANAGER` in the chosen group, and a `CREATOR`
or `VIEWER` made responsible, reach the Property at once (ADR-0064).

**Rolling back.** To AT-9c's build: safe. Assignments made stay; the page no
longer shows or changes them.

## AT-10b — choosing a Property's assignment when creating it

**No migration** (ADR-0145). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. The home
page's "Add a property" form offers a member what its role may choose for the
new Property, and `POST /api/properties` passes it on; a refusal is audited as
`property.assignment_refused`, as the service always did. That route now
refuses a post from another origin with `403`. A `BILLING` member's home page
no longer fails.

**Rolling back.** To AT-10a's build: safe. Properties keep the assignments
they were created with. An `OWNER` or `ADMIN` again creates them unassigned,
a `MANAGER` in several groups again cannot create one, and a `BILLING`
member's home page fails again.

## AT-11a — a member's permissions page

**No migration** (ADR-0146). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. A new page,
`/organizations/{id}/members/{userId}/permissions`, reads a member's role,
individual grants and groups' permissions, and the members page links each
member to it. Nothing is written or audited.

**Rolling back.** To AT-10b's build: safe. The page and the members page's
links go; no permission changes.

## AT-11b — giving and taking back individual permissions

**No migration** (ADR-0147). Migration 34 stays the last.

**What changes at deploy.** Nothing in the schema or the data. Two routes,
`POST /api/organizations/{id}/members/{userId}/permissions/grant` and
`.../revoke`, write individual grants through `PermissionGrantService`, each
with its Phase 6D audit entry, and a member's permissions page offers them.
A member given `permission.manage` or `billing.manage` is asked to set up
two-step sign-in at their next page.

**Rolling back.** To AT-11a's build: safe. The buttons and routes go. Grants
given meanwhile stay, and stay in effect; an `OWNER` takes one back only
through the database until AT-11b returns.

## AT-11c — a group's permissions on the groups page

**No migration** (ADR-0148). Migration 34 stays the last. The new
repository read uses the primary key of `group_permissions`.

**What changes at deploy.** Nothing in the schema or the data. Two routes,
`POST /api/organizations/{id}/groups/{groupId}/permissions/grant` and
`.../revoke`, write a group's permissions through `GroupService`, each with
its Phase 6G audit entry, and the groups page shows them and offers them.
Each member of a group given `permission.manage` or `billing.manage` is
asked to set up two-step sign-in at their next page.

**Rolling back.** To AT-11b's build: safe. The list, the forms and the
routes go. Permissions given to groups meanwhile stay, and stay in effect;
the groups page then offers Delete, Add and Remove as before, and the group
service still refuses what the grant ceiling does not allow.

## AT-12 — the browser test of what invited members reach

**No migration** (ADR-0149). Migration 34 stays the last.

**What changes at deploy.** Nothing: only a browser test and documents.

**Rolling back.** Not applicable; no product code changes.

## RD-1 — the web app's adapters in one place

**No migration** (ADR-0150). Migration 34 stays the last.

**What changes at deploy.** Nothing a person sees: the same environment
builds the same adapters, now chosen in `apps/web/src/lib/adapters.ts`. The
in-memory storage and the test scanner now also refuse production when the
configured `NODE_ENV` says so, not only the ambient one; in a real
deployment the two are the same.

**Rolling back.** To AT-12's build: safe. Each service picks its adapters
again in its own file.

## RD-2a — a production start checked

**No migration** (ADR-0151). Migration 34 stays the last.

**What changes at deploy.** A production start of the web app (`next start`)
now ends with exit code 1 and its reasons on standard error, unless its
environment is valid, `NODE_ENV` is `production` or not set, every port's
adapter is one production may use, and `DATABASE_URL`, `MFA_SECRET_KEY` and
`APP_BASE_URL` are set. No production adapter exists for object storage,
malware scanning or email until RD-3, RD-5 and RD-6, so no production start
passes the check yet; nothing is deployed. `next build` is unchanged, and so
are `next dev` and the browser test unless `NODE_ENV` is set to `production`
there, which is now refused.

**Not checked.** A server started with `NEXT_PHASE=phase-production-build` in
its environment: Next.js 15.5 skips its start hook there (ADR-0151
Decision 1). A deployment must not set it. Such a start behaves as RD-1's:
each development adapter refuses production when first built.

**Rolling back.** To RD-1's build: safe. A production start is no longer
checked, and a misconfiguration again surfaces at the first request that
meets it.

## RD-2b — readiness asks the database and the storage

**No migration** (ADR-0152). Migration 34 stays the last.

**What changes at deploy.** `GET /api/health/ready` answers `503` when the
database does not answer `SELECT 1`, or the chosen object storage does not
answer whether one key holds an object. Readiness sets no time limit of its
own (ADR-0152 Decision 2). When the database client has to open a
connection, a database that is down or cannot be reached reads `503`, at
once or after about 5 seconds; when it waits for a connection from its pool,
after about 10. When it sends the query on a connection it holds, a database
that says nothing leaves the request waiting. Whatever watches readiness
must set a limit of its own and read no answer as not ready. It sends the
operator's token, as before. The probes write no row and no object.

**On a development machine.** With no database running, readiness reads
`degraded` where it read `ready`. Nothing else changes.

**Rolling back.** To RD-2a's build: safe. Readiness again reports the
provider self-check and the MFA key alone.

## RD-2c — readiness limited by its clients' own settings

**No migration** (ADR-0153). Migration 34 stays the last.

**What changes at deploy.** Each web process holds one more database
connection, made for its readiness probe: count it against the database's
connection limit. It is opened when readiness is first asked, for the
address in `DATABASE_URL` with `connection_limit=1`, `connect_timeout=3`,
`socket_timeout=3` and `pool_timeout=4` replacing whatever the address sets
for those four. A value there that Prisma cannot read is replaced too, and
a space before the address or a protocol in capitals is put right, so
readiness reads `ready` with an address the web app's own client refuses
(`P1012`, `P1013`): try a new address with a request that uses the
database. It comes with a second Prisma engine in the process, about 2 MB
of memory where it was measured. The web app's own client is as before.

`GET /api/health/ready` now answers `503` after 3 or 4 seconds when the
database says nothing and one request asks at a time, where it could wait
without end. Requests that arrive together take the one connection in turn:
of five at once the last read `503` after 6 seconds, and with a database
that answers slowly one of them can read `503` though every answer came in
time. Each step has its own limit, so at the very most a probe takes 10
seconds. Whatever watches readiness keeps a limit of its own and reads no
answer as not ready, as before. The storage check has its adapter's limits
alone (ADR-0153 Decision 2).

**On a development machine.** Nothing to do.

**Rolling back.** To RD-2b's build: safe. Readiness again asks the web
app's own database client, with no limit of its own.

## RD-2d — readiness says what the start check refuses

**No migration** (ADR-0154). Migration 34 stays the last.

**What changes at deploy.** `GET /api/health/ready` answers with a fifth
check, `start`. It reads `nothing refused` in every start the start check
lets go on whose environment can be read. In a start the check would have
refused and did not see, such as one given
`NEXT_PHASE=phase-production-build`, it gives the check's reasons, the
answer is `503`, and the server logs the reasons as a warning each time
readiness is asked. Such a start whose environment fails its schema answers
`500` with no checks, as before, and logs no such warning (ADR-0154
Decision 3). A deployment must still not set `NEXT_PHASE`: such a server is
not ended, and serves whoever reaches it.
Whatever reads the checks by name is not affected; whatever counts them
finds five.

**On a development machine.** Nothing to do.

**Rolling back.** To RD-2c's build: safe. Readiness answers with four
checks again.

## RD-2e — readiness asks the web app's own client to connect

**No migration** (ADR-0155). Migration 34 stays the last.

**What changes at deploy.** `GET /api/health/ready` answers `503`, and the
server logs `P1012` or `P1013` for the `database` probe, with a
`DATABASE_URL` that the web app's own client cannot read: one that does not
begin with `postgresql://` or `postgres://` exactly as written, or whose
own value for `connection_limit`, `connect_timeout`, `socket_timeout` or
`pool_timeout` Prisma cannot read. RD-2c's note above says readiness reads
`ready` with such an address; from this build it does not. Correct the
address and restart: a process keeps the address it first read. `503`
follows too, where readiness read `ready`, when the database answers the
probe's client and refuses or does not answer the web app's own first
connection (`P1001`, `P2024`, `P2037`, `P1000`). `P1012` with an address
that is right as written: restart the process (ADR-0155 Decision 5).

The web app's own client now opens its first connection when readiness is
first asked and the database answers, where a request opened it before: a
process that has only been asked for readiness holds two connections, not
one. That step waits by the web app's own client's settings, 5 seconds by
Prisma's defaults, so RD-2c's "at the very most a probe takes 10 seconds"
is 15 by those defaults. Do not set both `connect_timeout=0` and
`pool_timeout=0` in the address: a first connection that is never answered
then leaves readiness waiting without end, as it leaves the app's own
requests. Do not set `socket_timeout=0` either: with it the web app's
queries were measured to fail now and then, and readiness does not see
that (`docs/decisions/TODO.md`).

**On a development machine.** Nothing to do. A `DATABASE_URL` written with
a space before it now reads `degraded`, where it read `ready` while every
request that used the database failed.

**Rolling back.** To RD-2d's build: safe. Readiness again reads `ready`
with an address the web app's own client cannot read.

## RD-3a — the Google Cloud Storage adapter's objects

**No migration** (ADR-0156). Migration 34 stays the last.

**What changes at deploy.** Nothing: no application constructs the new
adapter, and no setting is read. `@app/storage` depends on gaxios 7.3.1, so
an install adds ten packages.

**For the first deployment that uses it** (RD-3d onward): the account the
web app runs as needs `storage.objects.get`, `storage.objects.create`,
`storage.objects.delete` and `storage.objects.list` on the one bucket. The
list permission is how the adapter tells a missing object from a missing
bucket (ADR-0156 Decision 2); without it every `exists` is refused. What
Google answers an account without it is not measured, and is a check for
that deployment (`docs/decisions/TODO.md`).

**On a development machine.** Nothing to do. To run the new suites, start
the emulator and name it (`docs/local-setup.md`, *Cloud Storage emulator
tests*).

**Rolling back.** To RD-2e's build: safe. Nothing used the adapter.

## RD-3b — the Google Cloud Storage adapter's streamed read

**No migration** (ADR-0157). Migration 34 stays the last.

**What changes at deploy.** Nothing: no application constructs the adapter,
and no setting or package is added.

**For the first deployment that uses it** (RD-3d onward): a read needs
`storage.objects.get`, and `storage.objects.list` after a `404`, which
RD-3a's list already needs. A read that finds its object is two requests
against the bucket, the size and the bytes, and three when the bytes'
request answers `404` and the list follows. An absent object or a missing
bucket is two, the size and the list; a range or an object that holds no
bytes is one, the size alone. What Google answers for a generation
overwritten between the size's request and the bytes', and for an answer cut
while it streams, are checks for that deployment (`docs/decisions/TODO.md`).

**On a development machine.** Nothing to do.

**Rolling back.** To RD-3a's build: safe. Nothing used the adapter.

## RD-3c — the Google Cloud Storage adapter's credential

**No migration** (ADR-0158). Migration 34 stays the last.

**What changes at deploy.** Nothing: no application constructs the adapter,
and no setting or package is added.

**For the first deployment that uses it** (RD-3d onward): the service account
the web app runs as is its identity, through the metadata server; no key
file and no variable names it. Its token's scopes must allow Cloud Storage
(`devstorage.read_write` or `cloud-platform`). The adapter sends its
requests through no proxy, whatever the environment names, so the service
must reach `storage.googleapis.com` and `metadata.google.internal` directly.
What Google answers a token that has ended, and whether one that ends during
a long upload or read cuts it, are checks for that deployment
(`docs/decisions/TODO.md`).

**On a development machine.** Nothing to do.

**Rolling back.** To RD-3b's build: safe. Nothing used the adapter.

## RD-3d — Google Cloud Storage in the web app

**No migration** (ADR-0159). Migration 34 stays the last.

**What changes at deploy.** Two optional settings,
`GOOGLE_CLOUD_STORAGE_BUCKET` and `GOOGLE_CLOUD_STORAGE_ENDPOINT`, and no
package. An environment that sets neither builds the same adapters as
before. A production environment that sets `NODE_DEBUG` is now refused, the
worker's included.

**For a production web app** (whose start is still refused until RD-5 and
RD-6): set `GOOGLE_CLOUD_STORAGE_BUCKET` to the bucket, and no endpoint. The
service account the web app runs as needs the four permissions on that
bucket listed under RD-3a, and a token whose scopes allow Cloud Storage
(RD-3c); the service must reach `storage.googleapis.com` and
`metadata.google.internal` directly. Set neither `SHARED_STORAGE_DIR` nor
`NODE_DEBUG`. Readiness then asks the bucket on every readiness request:
one list, which Google charges for, waiting up to about six seconds when a
token is due. Whatever asks for readiness should allow for both.

**On a development machine.** Nothing to do. To keep the web app's objects
in the Cloud Storage emulator instead of memory or a folder, see
`docs/local-setup.md`, section 3b. The development pipeline still needs the
shared folder, and a bucket cannot be set beside it.

**Rolling back.** To RD-3c's build: safe. That build ignores both settings,
so a web app given a bucket keeps its objects in memory or the shared folder
again, and does not see what it stored in the emulator.

## RD-4a — the worker's reads and first-wins writes in Google Cloud Storage

**No migration** (ADR-0160). Migration 34 stays the last.

**What changes at deploy.** Nothing: no setting or package is added, the
web app's storage is unchanged, and the worker is not given its view.

**For the first deployment that uses it** (part 2 onward): the service
account the worker runs as needs `storage.objects.get`,
`storage.objects.list` and `storage.objects.create` on the bucket the web
app uses, and a token whose scopes allow Cloud Storage (RD-3c). Its write
never replaces an object, so it should need no `storage.objects.delete`.
Not measured, and checks for that deployment (`docs/decisions/TODO.md`):
what Google answers a write that loses its race from an account without
the delete permission, what it answers a read the account may not make,
that it refuses an upload whose MD5 does not match, whether it answers
`412` before the whole file is sent, and what its `412` names.

**On a development machine.** Nothing to do.

**Rolling back.** To RD-3d's build: safe. Nothing used the worker's view.

## RD-4b — the staging sink's upload in Google Cloud Storage

**No migration** (ADR-0161). Migration 34 stays the last.

**What changes at deploy.** Nothing: no setting or package is added, the
web app's storage is unchanged, and the worker is not given its view.

**Before the worker stores a scene in Cloud Storage** (part 2): check on a
real bucket when Google checks a resumable upload's `ifGenerationMatch=0`.
If it checks only at the start, two uploads of one scene would both finish
and the later would replace the earlier; the fallback is in ADR-0161. Part
2 may not let the worker store a scene until this passes.

**For the first deployment that uses it**: the worker's account needs
`storage.objects.create`, as for RD-4a; that a session's cancel needs
nothing more is inferred. Not measured, and checks for that deployment
(`docs/decisions/TODO.md`): that Google refuses a last chunk whose MD5 does
not match, what it answers a chunk that breaks the 256 KiB rule, the form
of its `308` answers and its session URI, whether it keeps fewer bytes of
a chunk than it was sent, that a `DELETE` cancels a session and what it
answers one after a last chunk refused with `412`, and whether an
abandoned session's bytes are billed until Google ends it after a week.
Part 2's tracing must not record the URLs of these requests: a session's
URI lets anyone who holds it write to the bucket.

**On a development machine.** Nothing to do.

**Rolling back.** To RD-4a's build: safe. Nothing used the worker's view.

## RD-4c — the development pipeline beside the Cloud Storage emulator

**No migration** (ADR-0162). Migration 34 stays the last.

**What changes at deploy.** Nothing: no setting or package is added, and
nothing in production builds the worker's view. The development pipeline,
which is refused in production, may now run on the emulator.

**For the first deployment that uses it.** Nothing new: the pipeline never
builds Google's store. RD-4a's and RD-4b's checks stand for part 2.

**On a development machine.** A machine whose web app keeps its objects in
the emulator gives the pipeline the same `GOOGLE_CLOUD_STORAGE_BUCKET` and
`GOOGLE_CLOUD_STORAGE_ENDPOINT`, without `SHARED_STORAGE_DIR`, with the
emulator running and its bucket made (`docs/local-setup.md`, 3b and 4a). A
machine on the folder changes nothing. A local `pnpm test:db` runs the
pipeline's suite on the emulator too when `GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT`
names one, and on the folder alone otherwise; CI's `database` job names
one.

**Rolling back.** To RD-4b's build: safe. Its pipeline refuses to start
without `SHARED_STORAGE_DIR`, and objects in the emulator stay there.

## RD-5a — the ClamAV scanner

**No migration** (ADR-0163). Migration 34 stays the last.

**What changes at deploy.** Nothing is built from it: the web app still
uses the test scanner, and a production start is still refused. An
upload whose scanner throws or answers an unknown verdict now ends
`FAILED`; the test scanner does neither.

**For the first deployment that uses it.** ADR-0163 Decision 6: clamd on
a private network or a loopback sidecar, its port reachable from the web
app alone, its limits never below the 1.5.5 defaults, `AlertBrokenMedia`
off.

**On a development machine.** Nothing changes unless the ClamAV suite is
run: start a daemon on `127.0.0.1` and name its port in
`CLAMAV_TEST_PORT` (`docs/local-setup.md`, section 5).

**Rolling back.** To RD-4c's build: safe. Nothing stores anything new.
A photo a throwing scanner would have failed would again be left
`SCANNING`, as before.

## RD-5b — ClamAV in the web app

**No migration** (ADR-0164). Migration 34 stays the last.

**What changes at deploy.** Two optional settings, `CLAMAV_HOST` and
`CLAMAV_PORT`. Unset, the web app scans with the test scanner and a
production start is refused for it, as before. Set, it scans every upload
with the daemon they name, and a production start allows it; the start is
still refused for email until RD-6. A host with a port, or a port outside
1 to 65535 or without a host, is refused as the web app starts.

**For the first deployment that uses it.** ADR-0163 Decision 6, and an
operator who reads the web app's log for `A malware scan could not be
completed` and its `code`.

**On a development machine.** Nothing changes unless `CLAMAV_HOST` is set
(`docs/local-setup.md`). The browser test refuses both settings.

**Rolling back.** To RD-5a's build: safe. The two settings are no longer
read, and uploads are scanned by the test scanner again.

## RD-5c — the upload panel's Retry

**No migration** (ADR-0165). Migration 34 stays the last.

**What changes at deploy.** The Property page's upload panel: its Retry
tries the same photo, and is not offered on a quarantined or rejected
photo. Completing or retrying a `FAILED` photo is refused where the
Property has no place left. No setting changes. Photos an earlier Retry
left `PENDING_UPLOAD` still hold their places; nothing frees them.

**Rolling back.** To RD-5b's build: safe. Retry again asks for the file
and makes a new photo, and a failed photo completed again is not checked
against the limit.

## RD-6a — the SMTP email sender

**No migration** (ADR-0166). Migration 34 stays the last.

**What changes at deploy.** Nothing is built from it: the web app still
mails through the outbox or not at all, and a production start is still
refused for email. One dependency is added, `nodemailer` `10.5.0`, in
`@app/storage` alone.

**On a development machine.** `pnpm install` adds the dependency. The
adapter's tests make a certificate with `openssl` for each run, which must
be on the path.

**Rolling back.** To RD-5c's build: safe. Nothing stores anything new.

## RD-6b — Mailpit in CI

**No migration.** Migration 34 stays the last.

**What changes at deploy.** Nothing: the product is unchanged. CI's
`storage` job gains a Mailpit service container and a step running
`pnpm test:smtp`.

**On a development machine.** Nothing changes unless the SMTP suite is
run: start Mailpit on `127.0.0.1` and name its ports in
`MAILPIT_TEST_SMTP_PORT` and `MAILPIT_TEST_API_PORT`
(`docs/local-setup.md`, section 5).

**Rolling back.** To RD-6a's build: safe. Nothing stores anything new.

## RD-6c — the SMTP settings

**No migration** (ADR-0167). Migration 34 stays the last.

**What changes at deploy.** Eight optional settings. The schema checks
the seven SMTP ones, and nothing uses them yet, so the web app still
mails through the outbox or not at all, and a production start is still
refused for email. A production deployment that sets
`NODE_TLS_REJECT_UNAUTHORIZED`, to any non-empty value, no longer starts.

**On a development machine.** Nothing changes unless an SMTP setting is
set: then all seven are required, never beside `EMAIL_OUTBOX_DIR`. The
browser test refuses every one.

**Rolling back.** To RD-6b's build: safe. The settings are no longer
checked, and nothing stores anything new.

## RD-6d — SMTP in the web app

**No migration** (ADR-0168). Migration 34 stays the last.

**What changes at deploy.** With `SMTP_HOST` and its six companions set,
the web app sends every email through that server, and a production
start can pass for the first time. `SMTP_USER` and `SMTP_PASSWORD` come
from the secret manager; the web app alone needs outbound 465 or 587;
`SMTP_HOST` must have a certificate Node.js's bundled authorities trust,
since no setting of ours adds one; `EMAIL_FROM` must be on the domain the
service signs for. A passing start does not show that an email can be
delivered: nothing is tried until the first send. No deployment is to
set `SMTP_HOST` before RD-7 and RD-8 limit resets and invitations
(`TODO.md`); nothing in code enforces it.

**For the first deployment that uses it.** An operator reads `An email
was not accepted for delivery` and its `code` (component `email`), beside
the flow's own `PROVIDER_ERROR` line.

**On a development machine.** Nothing changes unless `SMTP_HOST` is set.
The browser test refuses every SMTP setting.

**Rolling back.** To RD-6c's build: safe. The settings are checked but no
longer used, and a production start is refused for email again.

## RD-7a — the rule of the abuse limits

**No migration** (ADR-0169). Migration 34 stays the last.

**What changes at deploy.** Nothing: no route uses the new code, and
nothing is limited yet.

**On a development machine.** Nothing changes.

**Rolling back.** To RD-6d's build: safe. Nothing stores anything new.

## RD-7b — the abuse-limit counters

**Migration 35** (`00000000000035_rate_limit_counters`, ADR-0169): one new
table, `rate_limit_counters`, keyed by `("policy", "subject")`, with an
index on `"expiresAt"`. Its CHECK, `rate_limit_counters_shape_check`, and
its fill factor of 80 are added by raw SQL: Prisma cannot express them,
so the schema drift check does not see them. No existing row is read or
changed.

**What changes at deploy.** The table is created empty. Nothing reachable
writes to it: no route builds the store until RD-7d.

**On a development machine.** `pnpm --filter @app/database run
db:migrate` applies it. The database suite gains
`tests/integration/rate-limit-store.db.test.ts`.

**Rolling back.** To RD-7a's build: leave the table, which that build
never reads. To remove it as well, drop it
(`DROP TABLE "rate_limit_counters";`) and delete migration 35's row from
`_prisma_migrations`, or a later deploy would not create it again.

## RD-7c — rate-limit settings and the client address

**No migration** (ADR-0170). Migration 35 stays the last.

**What changes at deploy.** A production start of the web app now needs
`FORWARDED_FOR_TRUSTED_ENTRIES`: how many entries at the right end of
`X-Forwarded-For` the deployment's own infrastructure writes, measured
there, never guessed. The five `RATE_LIMIT_*` settings are optional and
take their defaults; a value out of form is refused in every
environment, by the web app and the worker alike. Nothing is limited
yet: no route reads them until RD-7d.

**On a development machine.** Nothing changes unless a `RATE_LIMIT_*`
setting is set: a value out of form is then refused. The browser test
refuses the five limits and `FORWARDED_FOR_TRUSTED_ENTRIES` from the
shell.

**Rolling back.** To RD-7b's build: safe. The settings are no longer
checked, and a production start no longer needs the new one. Nothing
stores anything new.

## RD-7d — sign-in and wrong MFA codes are limited

**No migration** (ADR-0171). Migration 35 stays the last.

**What changes at deploy.** Sign-in is limited per typed address and,
where `FORWARDED_FOR_TRUSTED_ENTRIES` is set, per client address; wrong
MFA codes are limited per user, across sign-ins. The web app writes
`rate_limit_counters` from the first sign-in. The limiter opens a
database client of its own, of up to 3 connections, which count against
the database's connection budget beside the web app's own and the
readiness probe's.

**On a development machine.** Five wrong passwords for one address, or
five wrong codes for one user, within 15 minutes now hold the next
attempt for 15 minutes. `DELETE FROM "rate_limit_counters";` clears
every count.

**Rolling back.** To RD-7c's build: safe. Nothing is limited, and the
table's rows are left unread.

## RD-7e — reset and verification emails are limited

**No migration** (ADR-0172). Migration 35 stays the last.

**What changes at deploy.** Reset requests are limited per typed address
and, where `FORWARDED_FOR_TRUSTED_ENTRIES` is set, per client address;
verification emails, sign-up's included, per account address. A
completed reset clears the address's held sign-in. No deployment is to
set `SMTP_HOST` yet: the invitation limit waits for RD-8 (`TODO.md`).

**On a development machine.** A fourth reset request, or a fourth
verification email, for one address within the hour is refused until
the hour ends. `DELETE FROM "rate_limit_counters";` clears every count.

**Rolling back.** To RD-7d's build: safe. The emails are no longer
limited, and the table's rows for them are left unread.

## RD-8a — sign-up is limited per client address

**No migration** (ADR-0173). Migration 35 stays the last: the table's
CHECK takes the new policy's name.

**What changes at deploy.** Where `FORWARDED_FOR_TRUSTED_ENTRIES` is set,
sign-up is counted per client address, 60 an hour by default, failed
sign-ups included. `RATE_LIMIT_SIGN_UP_PER_IP` is optional and takes its
default; a value out of form is refused, by the web app and the worker
alike. Without a client address nothing is counted.

**On a development machine.** Nothing changes: the setting that gives a
client address stays unset, so sign-up is not counted. The browser test
refuses the new setting from the shell.

**Rolling back.** To RD-7e's build: safe, even with the new setting
set, which that build's schema does not know and ignores. Sign-up is no
longer limited, and the table's rows for it are left unread.

## RD-8b — uploads are limited per account

**No migration** (ADR-0173). Migration 35 stays the last: the table's
CHECK takes the new policy's name.

**What changes at deploy.** Upload links, retries and checks are counted
per signed-in account, 1,000 a day by default, failed ones included.
`RATE_LIMIT_UPLOAD` is optional and takes its default; a value out of
form is refused, by the web app and the worker alike. Signed-in routes
count on a second limiter database client, of up to 3 connections more,
which count against the database's connection budget.

**On a development machine.** A 1,001st upload request of one account
within 24 hours of its first is refused until those 24 hours end.
`DELETE FROM "rate_limit_counters";` clears every count.

**Rolling back.** To RD-8a's build: safe, even with the new setting set,
which that build's schema does not know and ignores. Uploads are no
longer limited, the second client is not opened, and the table's rows
for uploads are left unread.

## RD-8c — invitations are limited per account

**No migration** (ADR-0173). Migration 35 stays the last: the table's
CHECK takes the new policy's name.

**What changes at deploy.** Invitations are counted per signed-in
account, 50 a day by default, failed ones included, on the signed-in
limiter client. `RATE_LIMIT_INVITATION` is optional and takes its
default; a value out of form is refused, by the web app and the worker
alike. The reset and invitation limits that the RD-6d and RD-7e notes
above waited for are in place, so the condition of the rule that no
deployment sets `SMTP_HOST` is met; the email service and its sending
domain stay the product owner's (`TODO.md`).

**On a development machine.** A 51st invitation of one account within
24 hours of its first is refused until those 24 hours end.
`DELETE FROM "rate_limit_counters";` clears every count.

**Rolling back.** To RD-8b's build: safe only with `SMTP_HOST` unset,
since that build does not limit invitations and the rule that no
deployment sets `SMTP_HOST` applies to it again. The new setting may
stay set, which that build's schema does not know and ignores.
Invitations are no longer limited, and the table's rows for them are
left unread.

## RD-8d — analyses are limited per account

**No migration** (ADR-0173). Migration 35 stays the last: the table's
CHECK takes the new policy's name.

**What changes at deploy.** Analyses and refreshes are counted together
per signed-in account, 300 an hour by default, failed ones included, on
the signed-in limiter client. `RATE_LIMIT_ANALYSIS` is optional and
takes its default; a value out of form is refused, by the web app and
the worker alike.

**On a development machine.** A 301st analysis request of one account
within an hour of its first is refused until that hour ends.
`DELETE FROM "rate_limit_counters";` clears every count.

**Rolling back.** To RD-8c's build: safe, even with the new setting set,
which that build's schema does not know and ignores. Analyses are no
longer limited, and the table's rows for them are left unread.

## RD-8e — downloads are limited per account

**No migration** (ADR-0173). Migration 35 stays the last: the table's
CHECK takes the new policy's name.

**What changes at deploy.** Video downloads and photo download links are
counted together per signed-in account, 60 an hour by default, failed
ones included, on the signed-in limiter client. `RATE_LIMIT_DOWNLOAD` is
optional and takes its default; a value out of form is refused, by the
web app and the worker alike. Page renders that sign thumbnails or the
video preview are not counted.

**On a development machine.** A 61st download of one account within an
hour of its first is refused until that hour ends.
`DELETE FROM "rate_limit_counters";` clears every count.

**Rolling back.** To RD-8d's build: safe, even with the new setting set,
which that build's schema does not know and ignores. Downloads are no
longer limited, and the table's rows for them are left unread.

## RD-8f — video starts are limited per account

**No migration** (ADR-0173). Migration 35 stays the last: the table's
CHECK takes the new policy's name.

**What changes at deploy.** In production the start route still answers
404, before it counts. Where it is built (development with the test
provider), each start is counted per signed-in account, 30 an hour by
default, failed and refused ones included, on the signed-in limiter
client, before the start service. `RATE_LIMIT_GENERATION_START` is
optional and takes its default; a value out of form is refused at
startup, by the web app and the worker alike, in production too.

**On a development machine.** A 31st start of one account within an
hour of its first is refused until that hour ends, with no Unit reserved
and no job written. `DELETE FROM "rate_limit_counters";` clears every
count.

**Rolling back.** To RD-8e's build: safe, even with the new setting set,
which that build's schema does not know and ignores. Starts are no
longer limited, and the table's rows for them are left unread.

## RD-8g — Unit purchase approvals are limited per account

**No migration** (ADR-0173). Migration 35 stays the last: the table's
CHECK takes the new policy's name.

**What changes at deploy.** Each approval of an additional Unit package
is counted per signed-in account, 10 an hour by default, failed and
refused ones included, on the signed-in limiter client, before the
purchase service checks `billing.manage`. `RATE_LIMIT_UNIT_PURCHASE` is
optional and takes its default; a value out of form is refused, by the
web app and the worker alike. A body that is not a form returns to the
buy page as unreadable, where it failed before.

**On a development machine.** An 11th approval of one account within an
hour of its first is refused until that hour ends, with nothing bought
and no audit written. `DELETE FROM "rate_limit_counters";` clears every
count.

**Rolling back.** To RD-8f's build: safe, even with the new setting set,
which that build's schema does not know and ignores. Purchase approvals
are no longer limited, and the table's rows for them are left unread.

## RD-9a — the origin check compares with `APP_BASE_URL`

**No migration** (ADR-0174). Migration 35 stays the last.

**What changes at deploy.** `APP_BASE_URL` must be the exact public
origin customers open: `https`, the domain, no port. The 20 routes that
already check their origin now accept only that origin's posts; a
wrong value refuses every one of them with `403`, and reaching the
service at another address or over `http` refuses them there. Redirect
those at the front. A production server without the setting refuses
every checked change, the start that skips the start check included.
Each refusal is logged at `warn` as `ORIGIN_REFUSED` with its reason.

**On a development machine.** Without `APP_BASE_URL`, the host you open
is accepted, as before. With it, open the web app at exactly that
address: `127.0.0.1` for `localhost`, or another port, is refused. Run
`pnpm test` without `APP_BASE_URL` in the shell.

**Rolling back.** To RD-8g's build: safe. The host rule returns
everywhere, and nothing was stored.

## RD-9b — the signed-in work routes check their origin

**No migration** (ADR-0174). Migration 35 stays the last.

**What changes at deploy.** Uploads, photo analysis and review, video
project creation, storyboard composition and the organization's MFA
requirement now accept a post only from `APP_BASE_URL`'s origin, as the
20 routes RD-9a covered do. A wrong `APP_BASE_URL` now also stops
uploads and the review pages with `403`. Each refusal is logged at
`warn` as `ORIGIN_REFUSED`, with its reason and route.

**On a development machine.** Nothing new: open the web app at exactly
`APP_BASE_URL` where it is set. Run `pnpm test` without `APP_BASE_URL`
in the shell.

**Rolling back.** To RD-9a's build: safe. These 11 routes rely on
`SameSite=Lax` alone again, and nothing was stored.

## RD-9c — the sign-in and account routes check their origin

**No migration** (ADR-0174). Migration 35 stays the last.

**What changes at deploy.** Sign-in, sign-up, sign-out, the MFA code
step and MFA settings, organization creation, password reset and email
verification now accept a post only from `APP_BASE_URL`'s origin.
**`APP_BASE_URL` must be exactly the public origin customers open
(`https`, the domain, no port), or nobody can sign in:** every sign-in
answers `403`, and so does sign-up. Check it before the deploy, and
after it sign in once through the public address. Reaching the service
at another address or over `http` refuses sign-in there; redirect those
at the front. Each refusal is logged at `warn` as `ORIGIN_REFUSED`,
with its reason and route; a `NO_ORIGIN` on sign-in would be a browser
that sends no `Origin`.

**On a development machine.** Nothing new: open the web app at exactly
`APP_BASE_URL` where it is set, or sign-in is refused too. Run
`pnpm test` without `APP_BASE_URL` in the shell.

**Rolling back.** To RD-9b's build: safe. These 13 routes rely on
`SameSite=Lax` alone again, and nothing was stored.

## RD-9d — fixed security headers and the API policy

**No migration** (ADR-0174). Migration 35 stays the last.

**What changes at deploy.** Every answer carries `nosniff`,
`Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options:
DENY`, a `Permissions-Policy` and COOP and CORP `same-origin`; every
`/api` answer carries `default-src 'none'; frame-ancestors 'none';
sandbox`; `X-Powered-By` is gone. A build made under
`NODE_ENV=production` also sends `Strict-Transport-Security:
max-age=31536000`, for the app's own host only. HSTS follows the
`NODE_ENV` in effect when `next build` runs; `next build` sets it to
`production` only when it is unset, and a build run with another
`NODE_ENV` sends no HSTS. So build the production image with `NODE_ENV`
unset or `production` (RD-10 builds the images). These headers are
fixed by `next build`: rebuild to change them. No page
can be shown in another site's frame. Anything a load balancer or CDN
adds of the same names should be removed there, so one value is sent.

**On a development machine.** `next dev` sends the same headers but
HSTS, so `localhost` is never pinned to `https`.

**Rolling back.** To RD-9c's build: the headers go, and nothing was
stored. HSTS does not go: a browser that saw it keeps using `https` for
the app's host until `max-age` runs out, up to a year. That is harmless
while the service is served over `https` only, as production requires
(`APP_BASE_URL` is `https`); to end it early, deploy a build that sends
`Strict-Transport-Security: max-age=0` and let browsers revisit. It
never reaches other hosts of the domain: no `includeSubDomains`.

## RD-9e — the pages' Content Security Policy

**No migration** (ADR-0174). Migration 35 stays the last.

**What changes at deploy.** Every page answer carries one
`Content-Security-Policy` with a new nonce per request, set by
`apps/web/src/middleware.ts`: scripts only with the nonce or loaded by
one that has it, styles from the app or inline, images from the app or
`data:`, video, fonts and connections from the app only, no plugin, no
`<base>`, forms only to this origin, no frame and no framing. `/api`
keeps RD-9d's policy. The policy is enforced, with nowhere to report a
refusal. Anything the app loads from another site later (Stripe.js,
analytics, a chat, web fonts) is refused until the policy is changed
and reviewed. A load balancer or CDN must not add its own
`Content-Security-Policy` to pages, nor cache a page: each carries its
own nonce. An unknown address shows Next.js's prerendered "not found"
text without its scripts. `/favicon.ico`, which the app does not have,
and an unknown address under `/_next/` outside `/_next/static` get that
not-found page with no page policy at all, only RD-9d's fixed headers:
the middleware does not run there. A form redirected to the server's bind
address, which a redirect built from `request.url` names behind a
proxy, is now refused by the browser (`TODO.md`, "Open in RD-9").

**On a development machine.** `next dev` sends the same policy with
`'unsafe-eval'` for scripts and `ws: wss:` for its Fast Refresh socket.
A refused load shows in the browser's console as "Refused to ...", and
every browser test fails on one.

**Rolling back.** To RD-9d's build: the page policy goes, and nothing
was stored or is kept by a browser.

## RD-10a — the web app's container image, built and smoked in CI

**No migration** (ADR-0175). Migration 35 stays the last.

**What changes at deploy.** Nothing is deployed or pushed. `next build`
now also writes `apps/web/.next/standalone`, the server with only the
files it loads (`output: "standalone"`). `next start`, which nothing
runs, now only warns that it does not suit that output (read in
Next.js's source, not run).
`apps/web/Dockerfile`, built from the repository root with
`docker buildx build --platform linux/amd64 -f apps/web/Dockerfile .`,
makes the production
image: `node:22-trixie-slim` at one pinned digest, `ca-certificates`
from Debian, uid 1000, port 3000, `NODE_ENV=production`, and
`SSL_CERT_FILE` and `SSL_CERT_DIR` naming Debian's store. It carries no
setting of the app: whoever runs it gives every one, as a production
start requires (ADR-0151). Its entrypoint strips `NEXT_PHASE`; a
deployment must keep it, and should run it with a read-only root, as CI
does. The ignore file keeps every `.env` out of the context; the build
also refuses one at the three places Prisma reads and in `apps/web`,
whose `.env` and `.env.production` `next build` copies into the image.
CI's new `web-image` job builds and runs it on every push and
pull request, so a pull request shows 12 checks; "every check green"
is the merge rule.

**On a development machine.** Nothing changes for `pnpm dev`, the tests
or the browser test. Building the image needs Docker with BuildKit and
access to Docker Hub, Debian's mirror and the npm registry
(`docs/local-setup.md`, section 6).

**Rolling back.** To RD-9e's tree: the Dockerfile, the job and the
guard test go, and `next build` stops writing the standalone tree.
Nothing was stored, pushed or deployed.

## Next.js 15.5.28 — the security patch, with the image optimizer off

**No migration.** Migration 35 stays the last.

**What changes at deploy.** `next` is 15.5.28, a patch release that
fixes six of the nine advisories `pnpm audit --prod` found in 15.5.22:
all three critical, the high one and two moderate.
`next.config.mjs` sets `images: { unoptimized: true }`: `/_next/image`
answers `404` instead of fetching and resizing an image, and nothing in
the app used it. The web image is rebuilt from the updated lockfile; no
setting, page or header changes. The download route still sends
`Content-Length`.

**Not 15.5.29.** 15.5.29 drops the `Content-Length` a route handler
sets, which ADR-0115 Decision 3 relies on; the three advisories fixed
only there do not apply to this app (`docs/api-changes-next-15-5-28.md`).
They stay open in `TODO.md` ("Open in RD-10") with `sharp`, `zod`, and
the `postcss` that `next` pins with its `nanoid` and `source-map-js`.

**On a development machine.** Run `pnpm install` once after pulling:
the lockfile names `next` 15.5.28 and its `@next/*` packages.

**Rolling back.** To RD-10a's tree: `next` 15.5.22 and the image
optimizer return, with the nine advisories. Nothing was stored.

## RD-10b — route handlers redirect to a path

**No migration** (ADR-0175 Decision 7). Migration 35 stays the last.

**What changes at deploy.** Every redirect a route handler sends keeps
its status, `303`, and now names a path (`Location: /login`) instead of
an address built from `request.url`, which named the server's bind
address (`http://0.0.0.0:3000/login` on the image). Browsers resolve it
against the address they asked, so a proxy or load balancer in front of
the app needs no `Host` or `X-Forwarded-Host` rewriting for redirects,
and no setting is added. A client that reads `Location` itself must
resolve it against the request's address (RFC 9110, section 10.2.2);
the app's own pages and forms need nothing (`docs/api-changes-rd-10b.md`).
CI's `web-image` job now requires the path and the session cookie
deleted; the checks stay 12.

**On a development machine.** Nothing changes in running `pnpm dev`,
the tests or the browser test; the route tests now expect a path.

**Rolling back.** To the Next.js 15.5.28 tree: redirects name the
server's bind address again, which the browser refuses after a form
post (`form-action 'self'`). Nothing was stored.

## Unknown request failures logged

**No migration** (ADR-0177). Migration 35 stays the last.

**What changes at deploy.** A failure the app does not know, or a 5xx
`AppError`, taken by one of the logged catches now writes one `error`
line to stdout from the component `request`, with `route`, `requestId`,
`errorName`, `code` and, when present, `causeName`, and never the
error's message or anything of the request
(`docs/api-changes-unknown-failures.md`). No answer changes. A log
filter or alert can select `"component":"request"`, unthrottled during
an outage, but it sees only those failures: an error no catch takes
(the session lookups, the body reads outside a `try`, what the home
and Units pages rethrow) still reaches only Next.js's raw output, and a
Property page
writes one line for each organization it tries. Sign-in, its code step
and the JSON routes that call `limitJsonRequest` name a limiter that
cannot reach the database `errorName: RateLimiterUnavailable`,
`causeName: PrismaClientInitializationError` and `code: UNEXPECTED`,
not `P1001`; sign-up's line names its store's own error, and the lib
helpers' limiters log a code alone. CI's `web-image` job now requires
that line for a sign-in against its stand-in database; the checks stay
12.

**On a development machine.** Nothing to do. A route test whose
request fails this way prints one such line too (measured); `pnpm dev`
runs the same code (inferred, not measured).

**Rolling back.** To RD-10b's tree: such failures are answered as
before and the line is gone; those caught and answered are logged
nowhere again, and those rethrown (the generation start, the Unit
purchase, the security page) keep only Next.js's raw line. Nothing was
stored.

## RD-10c — the worker image's runtime layer

**No migration** (ADR-0176). Migration 35 stays the last.

**What changes at deploy.** Nothing is deployed or pushed.
`apps/worker/Dockerfile`, built from the repository root with
`docker buildx build --platform linux/amd64 -f apps/worker/Dockerfile .`,
makes the worker's image: ADR-0175's base at its one digest, Debian 13's
FFmpeg, the six disclosure images at `/app/assets/disclosure` with
their checksums, and uid 1000. It holds no worker code, and its default
command exits 2, saying that the worker has no production runtime until
part 2; a deployment of it before then runs nothing.
`worker-image-check` is its explicit check. CI's new `worker-image` job
builds it and its `media-test` stage on every push and pull request and
runs the media suites on that FFmpeg with no network, so a pull request
shows 14 checks; "every check green" stays the merge rule. FFmpeg
floats within Debian 13: a point release reaches CI's image at its next
build, where the suites run again; CI's build is never pushed, so the
image a deployment runs must be that build or one the suites run on
again (ADR-0176 Decision 3).

**On a development machine.** Nothing changes for `pnpm dev`, the tests
or the browser test. Building the image needs Docker with BuildKit and
access to Docker Hub, Debian's mirror and the npm registry
(`docs/local-setup.md`, section 7).

**Rolling back.** To the tree of the unknown-failure PR: the
Dockerfile, its ignore file, `apps/worker/image/`, the job and the
guard's worker rules go, and the composer's `-r` with its unit tests;
the checks return to 12. Nothing was stored, pushed or deployed.

## RD-11a — the production image against stand-ins

**No migration** (ADR-0178); nothing deployed or pushed. With CI's new
`production-mode` job a pull request shows 16 checks. **Rolling back:**
the job, the files under `tests/production/`, the guard's stand-in rules
and helpers (`STAND_IN_JOBS`, `dockerCommands`, `builds`, `ranImage`),
and the `TODO.md` flip, amendments and items of RD-11a go; 14 checks.

## RD-11b — the browser through the front

**No migration** (ADR-0178); nothing deployed or pushed; still 16
checks. **Rolling back:** the job's Chromium, browser, limit, outage,
report and artifact steps, its `runner.env` and `all-values` lines and
the last step's check, `playwright.production.config.ts`, the
`test:production` script, the Vitest exclude and the `tsconfig.json`
include, the spec, its support files, `log-report.mjs` and its test,
the guard's browser rules, `id`, `stop` and `start`, the CSP guard
test's production specs, the parameters added to `owner.ts`
(`pressVerify` with them) and `clamav.ts`, `api-changes-rd-11b.md`,
and the `TODO.md` flip, amendments and items of RD-11b go.

## RD-11c — the completion report

**No migration**; documents only (`docs/production-readiness-completion.md`
and `TODO.md` amendments). Nothing deployed or pushed; still 16 checks.
**Rolling back:** remove the report, its pointers in the Roadmap and the
gap analysis, and RD-11c's `TODO.md` amendments, flip and new item.

## PT-6a — CI once per commit

**No migration** (ADR-0179); nothing deployed or pushed. A pull request
now shows 8 checks, one run per commit, and a newer commit cancels its
pull request's run. **Rolling back:** the workflow's `push` trigger
returns to every branch, its comment and `concurrency` go, `database`
and `e2e` return to `postgres:16`, and `tests/ci-workflow.test.ts`,
ADR-0179, the part 2 gap analysis, the README and Roadmap lines and the
`TODO.md` flip of PT-6a go; 16 checks again.

## PT-6c — `sharp` 0.35.5 and two patch overrides

**No migration**; nothing deployed or pushed; still 8 checks. A
development machine runs `pnpm install`; an image built from this
lockfile holds `sharp` 0.35.5. **Rolling back:** the two `sharp`
versions, the `overrides` block of `package.json`, the `Exif` import
of `media-pipeline.integration.test.ts`, the lockfile,
`tests/dependency-overrides.test.ts`, `api-changes-pt-6c.md`, and the
Roadmap, gap analysis and `TODO.md` lines of PT-6c go; the 8
advisories come back.

## PT-6b — each image scanned in its job

**No migration** (ADR-0180); nothing deployed or pushed; still 8
checks. Each image job pulls two more images, Syft and Grype, and
fetches Grype's database. **Rolling back:** the two pins and the three
scan steps of each image job and their comments, the guard's scan
checks in `tests/container-images.test.ts`, `.github/scan/`, ADR-0180,
and the Roadmap, gap analysis and `TODO.md` lines of PT-6b go.

## PT-6d — `zod` 4.6.7

**No migration**; nothing deployed or pushed; still 8 checks. A
development machine runs `pnpm install`. An environment that sets a
number setting (`SESSION_TTL_SECONDS`, `USER_SESSION_TTL_SECONDS`,
`WAVESPEED_POLL_*_MS`) to 2^53 or more no longer starts.
**Rolling back:** `zod` returns to 3.25.76 in `packages/shared` and
the lockfile, `env.ts`, the `shape` reads of `env.test.ts` and
`tests/container-images.test.ts` and the `VIDEO_PROVIDER` line
`queue-status-dormancy.test.ts` looks for return, the PT-6d cases of
`env.test.ts` and `tests/dependency-overrides.test.ts` go, and
`api-changes-pt-6d.md` and the Roadmap, gap analysis and `TODO.md`
lines of PT-6d go; the advisory comes back.

## PT-7a — `severity` for Cloud Logging

**No migration** (ADR-0181); nothing deployed or pushed; still 8
checks. A log line names `severity` (`DEBUG`, `INFO`, `WARNING`,
`ERROR`) where it named `level` (`debug`, `info`, `warn`, `error`): a
query, alert or tool that reads `level` must read `severity` and the
upper-case names. None exists outside the repository, since no
environment is deployed (*inference*: the gap analysis lists no
infrastructure). `LOG_LEVEL` is unchanged. **Rolling back:**
`logger.ts` writes `level` again and drops no field,
`logger.test.ts` goes, the five `apps/web/src/lib` tests and
`tests/production/log-report.mjs` and its test read `level` again, and
ADR-0181, `api-changes-pt-7a.md` and the Roadmap, gap analysis and
`TODO.md` lines of PT-7a go.

## PT-7a2 — A log message is a constant

**No migration** (ADR-0182); nothing deployed or pushed; still 8
checks. No line written today changes: every message is a literal, and
no caller is known to log a URL with a user name or password
(*inference*). A logged URL with either now shows neither. **Rolling
back:** `logger.ts` writes the message as given, `redactUrl` returns a
URL with no query unchanged, the new cases in `logger.test.ts` and
`redact.test.ts` and `tests/observability/constant-log-messages.test.ts`
go, and ADR-0182, `api-changes-pt-7a2.md` and the Roadmap, gap analysis
and `TODO.md` lines of PT-7a2 go.

## PT-7a3 — Liveness names the Cloud Run revision

**No migration** (ADR-0183); nothing deployed or pushed; still 8
checks. `GET /api/health` gains `revision`, `null` wherever
`K_REVISION` is unset or not a revision's shape. No setting is added or
required. A monitor that compares the exact liveness body must accept
the new key; none is known (*inference*: nothing is deployed, and no
consumer in the repository reads the body). **Rolling back:**
`health.ts` drops `revision` and the second parameter of
`buildLiveness`, the new cases in `health.test.ts` go, and ADR-0183,
`api-changes-pt-7a3.md` and the Roadmap and `TODO.md` lines of PT-7a3
go.

## PT-7a4 — A production start refuses the settings that widen trust

**No migration** (ADR-0184); nothing deployed or pushed; still 8 checks.
An environment that sets `NODE_OPTIONS`, `NODE_USE_SYSTEM_CA` or
`OPENSSL_CONF` to a non-empty value no longer starts in production:
unset each, or set it
empty, before deploying this commit. A heap size or any other flag once
given through `NODE_OPTIONS` needs a new ADR first. No setting is added
or required, and `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE` and
`SSL_CERT_DIR` are unchanged. CI's web-image job gains one step.
**Rolling back:** `env.ts` drops the three keys and their refusal, the
new cases in `env.test.ts`, `startup.test.ts`, `bootstrap.test.ts` and
`container-images.test.ts` go, as do the CI step and the
`NODE_USE_SYSTEM_CA` entry in `BANNED_ENV`, and ADR-0184,
`api-changes-pt-7a4.md` and the Roadmap, `architecture.md`,
`.env.example` and `TODO.md` lines of PT-7a4 go.

## PT-7b1 — A request error Next.js answers is logged as one JSON line

**No migration** (ADR-0185); nothing deployed or pushed; still 8
checks. The web server writes one more `ERROR` line of the component
`request`, `"Next.js answered a request that failed"`, for each error
no catch took that Next.js reports to `onRequestError`, answered
500, or 200 for a payload request or a page whose shell was
already streamed (ADR-0185); Next.js's raw print to stderr
is unchanged. No setting is added or required. A log query that counts
`"component":"request"` lines now also counts these; one that counts
`"A request failed"` is unchanged. **Rolling back:** `instrumentation.ts`
drops `onRequestError`, `failure-log.ts` drops
`logUncaughtRequestFailure` and `uncaughtRequestFields`, their cases in
`failure-log.test.ts` and `instrumentation.test.ts` go,
`startup.test.ts` holds the hook to its earlier imports again, and
ADR-0185, `api-changes-pt-7b1.md` and the Roadmap, `architecture.md`,
`SaaSOperations.md` and `TODO.md` lines of PT-7b1 go.

## PT-7b2 — The web server prints no raw error or warning line

**No migration** (ADR-0186); nothing deployed or pushed; no setting is
added or required. In production the web server's `console.error` and
`console.warn` after its start write one JSON line each, component
`console`, `ERROR` or `WARNING`, to stdout; Next.js's raw print of an
uncaught error, with its message and stack, no longer reaches stderr.
A log query or alert that read raw stderr text must read
`"component":"console"` lines, which hold the error's name and stack
frames, never its message. `next dev`, tests and the worker are
unchanged. **Rolling back:** `instrumentation.ts` drops the bridge's
install and its test cases; `console-bridge.ts` and its test go;
`startup.test.ts` drops `lib/console-bridge.ts` and `node:util`;
`failureFields` and
`failureDigest` in `failure-log.ts` may stay: PT-7b1's
`uncaughtRequestFields` now uses them and keeps working; ADR-0186,
`api-changes-pt-7b2.md` and the PT-7b2 lines of the Roadmap,
`architecture.md`, `SaaSOperations.md`, the part 2 gap analysis and
`TODO.md` go, its two flipped items back to `[ ]`. The raw print
returns.

## PT-7b3 — The production-mode job answers one error no catch takes

**No migration** (ADR-0187); nothing deployed or pushed; no setting,
image or route changes. CI's `production-mode` job gains one step,
"Answer one error no catch takes", which expects `500`, and
`tests/production/log-report.mjs` requires its `console` and `request`
`TypeError` lines once each. **Rolling back:** the step goes from
`ci.yml` with its pin in `tests/container-images.test.ts`; the report
drops `UNCAUGHT` and its count, its header comment returns to its
PT-7b2 text, and its test the new cases and the pair in `CLEAN`; ADR-0187 and
`api-changes-pt-7b3.md` go, and the PT-7b3 lines of the Roadmap and
`TODO.md`; `architecture.md`'s production-mode row returns to its
PT-7b2 text. Dropping only the step fails the report, which requires
its two lines.
The browser tests' `next dev` gets a larger heap limit
(`devServerNodeOptions` in `tests/e2e/support/environment.ts`, used by
`playwright.config.ts`), and the `e2e` job's "Browser tests" step
fails a run in which `next dev` restarted near its heap limit. **Rolling
that back:** the step returns to `pnpm run test:e2e`, the web server's
`env` to `e2eEnvironment()`, and the function and its test go with the
"Amended in PT-7b3" note on the lost-press item of `TODO.md` and its
"Find what keeps" item.

## PT-7c1 — The 404 page renders per request, so its scripts carry the nonce

**No migration** (ADR-0188); nothing deployed or pushed; no setting,
image build step or route changes. The root layout exports
`dynamic = "force-dynamic"`, so a production build no longer writes
`/_not-found` as a file: each 404 is rendered per request, which costs
a render, and carries no `x-nextjs-cache` or `x-nextjs-prerender`.
**Rolling back** is a revert: the layout's line and
`layout-dynamic.test.ts` go; the `web-image` probe's 404 lines and
their pin in `tests/container-images.test.ts` go; the
`production-mode` spec's step 8 returns to its PT-7b3 text with its
`console.log`, and the pin of printed lines takes it back; ADR-0188,
`api-changes-pt-7c1.md` and the PT-7c1 lines of the Roadmap,
`architecture.md` and the part 2 gap analysis go, and the PT-7c1
amendments of `TODO.md`, its flipped item back to `[ ]`. The 404's
scripts are then refused again.
A production build also sends the API policy on `/_next/:path*` and
`/favicon.ico` (ADR-0188 Decision 4). **Rolling that back alone**
reverts the second commit and the review fix's matcher term:
`fixedHeaderRules` returns its two rules, the middleware's matcher
returns `_next(?:/|$)` to `_next/`, the tests in `next-config.test.ts`
and `middleware.test.ts` and the `web-image` probe's `/_next`,
`/_next/nothing` and `/favicon.ico` lines and their pin go, and the
`/_not-found` item of `TODO.md` returns to `[ ]` with its second
PT-7c1 amendment removed and the first one's last sentence back to
"`/favicon.ico` and an unknown `/_next/<path>` still get no
policy".

## PT-7c2 — Browsers report page policy violations to an endpoint that logs only categories

**No migration** (ADR-0189); nothing deployed or pushed; no setting or
image step changes. A new unauthenticated route, `POST /api/csp-report`,
exists and is reachable, though no page points at it until PT-7c3. The
web app now depends on `zod` 4.6.7, the version `packages/shared`
already pins, so `pnpm-lock.yaml` gains one importer entry (three
lines) for `apps/web`; the `zod@4.6.7` package entry already existed.
**Rolling back** is a revert: the route, `lib/csp-report.ts` and their
two test files go; `zod` leaves `apps/web/package.json` and the
lockfile; the same-origin guard's exception and its count (46 to 45),
the failure-log guard's `lib/csp-report.ts` entries and counts, its
erroring-stream test and the route count in the relative-redirect
guard (51 to 50) go; ADR-0189, `api-changes-pt-7c2.md`, and the PT-7c2
lines of `API.md`, `SecurityCompliance.md`, `architecture.md`, the
Roadmap, the part 2 gap analysis and `TODO.md` go.

## PT-7c3 — The page policy reports to the endpoint

**No migration** (no new ADR; ADR-0189's "Built in PT-7c3"); nothing
deployed or pushed; no setting, dependency or image step changes.
Browsers now post a refusal under the page policy to
`POST /api/csp-report`: Chromium by `report-to` over `https`, other
engines by `report-uri` *(inference for Firefox and Safari)*. Each
accepted request may write one `INFO` line of component `csp-report`,
now with the page's route pattern; `docs/SaaSOperations.md` has the
query and how to read it. **Rolling back** is a revert: the two
directives, the `Reporting-Endpoints` header and the `page` category
go with their tests; the e2e spec, the shared
`tests/e2e/support/dev-page-policy.ts` (its policy goes back into
`security-headers.spec.ts`), the guard's one exception, the
production-mode step, its pinned text and `log-report.mjs`'s required
lines go; `api-changes-pt-7c3.md` and the PT-7c3 lines of the Roadmap,
`API.md`, `SecurityCompliance.md`, `SaaSOperations.md`,
`architecture.md`, the part 2 gap analysis and `TODO.md` go.

## PT-7c4 — Pages upgrade insecure requests; HSTS for subdomains waits for the domain

**No migration** (ADR-0190); nothing deployed or pushed; no setting,
dependency or image step changes. The production page policy ends with
`upgrade-insecure-requests`. A production build served over plain
`http` and opened in a browser on a non-loopback name now loses its
own scripts and styles, which are asked over `https` (measured in
Chromium 153 on one name, `app.pt7c4.test`; a LAN address or another
hosts-file name by inference, and `*.localhost` names may not); no
supported path does that, and
`next dev` is unchanged. HSTS is unchanged. **Rolling back** is a
revert: the directive and its test go, the production literals in
`security-headers.test.ts` and the `production-mode` spec lose it, and
the HSTS grammar tests go; ADR-0190, `api-changes-pt-7c4.md` and the
PT-7c4 lines of the Roadmap, `local-setup.md`, `architecture.md`,
`SecurityCompliance.md`, the part 2 gap analysis and `TODO.md` go, its
flipped item back to `[ ]`.

## PT-8a — Migrations are append-only; CI checks the applied checksums

**No migration** (ADR-0191); nothing deployed or pushed; no setting,
image, route or dependency changes; still 8 checks. CI's `database`
job checks out the first parent too (`fetch-depth: 2`) with no Git
credentials kept, checks the applied checksums after the fresh apply,
and refuses a change to any migration the first parent held (see
"Schema/migration parity"). A pull request that edits, renames or
deletes a migration folder, or adds one that sorts before the last,
now fails that job. **Rolling back** is a revert: the checkout's
`with:` and the two steps go from `ci.yml`, the job's comment returns
to its earlier text, and `tests/migrations/` goes with its two scripts
and two tests; ADR-0191, `api-changes-pt-8a.md` and the PT-8a lines of
this file, the Roadmap, `local-setup.md`, the part 2 gap analysis and
`TODO.md` go, its new item included.

## PT-8b1 — CI upgrades a seeded database to the head's migrations

**No migration** (ADR-0191 Decision 4); nothing deployed or pushed; no
setting, image, route or dependency changes; still 8 checks. The
`database` job gains the step "Upgrade a seeded database to the head's
migrations" and the throwaway `UPGRADE_DATABASE_URL` (see
"Schema/migration parity"). A pull request whose new migration cannot
carry the seeded rows, changes a seeded value without listing it in
`check.sql`, or leaves a new table unseeded and unlisted, now fails.
**Rolling back** is a revert, allowed because this PR adds no
migration: the step, the job's variable and its comment go from
`ci.yml`; `upgrade.sh`, `seed/`, `seed-coverage.test.ts` and the two
workflow tests go; `api-changes-pt-8b1.md` and the PT-8b1 lines of this
file, the Roadmap, `local-setup.md`, the part 2 gap analysis and
`TODO.md` go.

## PT-8b2 — The seed covers every table

**No migration** (ADR-0191 Decision 4); nothing deployed or pushed; no
setting, image, route, CI step or dependency changes; still 8 checks.
`tests/migrations/seed/00000000000035.sql` gains 215 rows in the 21
tables PT-8b1 left, the property, media, storyboard, generation, FX,
Unit reservation and allocation tables; `seed/check.sql` checks them;
the PT-8b2 list leaves `seed-coverage.test.ts`, which now requires
every table to be seeded (`docs/api-changes-pt-8b2.md`). A pull request
whose new migration cannot carry these rows, or changes one of their
values without listing it in `check.sql`, now fails. **Rolling back**
is a revert, allowed because this PR adds no migration: the seed, the
check and the test return to PT-8b1's text; `api-changes-pt-8b2.md`
and the PT-8b2 lines of this file, the Roadmap, the part 2 gap analysis
and `TODO.md` go.

## PT-8c — The migration image

**No migration** (ADR-0192); nothing deployed or pushed; no setting,
route or dependency changes; **now 9 checks**. A new image,
`packages/database/Dockerfile` with its ignore file, holds the Prisma
CLI, its engines, `schema.prisma` and the migrations, and runs `migrate
deploy` by default (`docs/api-changes-pt-8c.md`). The new
`migrate-image` job builds it, checks it offline, compares its files
with the commit's by path and SHA-256, and scans it. Nothing runs it
against a database outside that job until PT-8d. A pull request whose
image would ship other migrations than its commit's, a client, an app
or a fetched engine now fails. **Rolling back** is a revert, allowed
because this PR adds no migration: the Dockerfile and its ignore file
go, the job goes from `ci.yml`, and `container-images.test.ts` returns
to PT-8b2's text; ADR-0192, `api-changes-pt-8c.md` and the PT-8c lines
of this file, the Roadmap, `infra/README.md`, `architecture.md`,
`local-setup.md`, the part 2 gap analysis and `TODO.md` go.

## PT-8d — `production-mode` migrates with the image

**No migration** (ADR-0192 Decision 6, "Built in PT-8d"); nothing
deployed or pushed; no setting, route, image or dependency changes;
still 9 checks. `production-mode` builds the migration image and runs
it on its internal network against its PostgreSQL: the first run must
find as many migrations as the checkout holds and apply each of them,
the second must find none pending, and `migrate status` must exit 0;
each log is printed only once no value of the run is in it
(`docs/api-changes-pt-8d.md`). The runner no longer migrates. A pull
request whose image cannot migrate an empty PostgreSQL 16, or ships a
different number of migrations than the checkout, now fails
`production-mode` too; only `migrate-image` compares the migrations
themselves, by path and SHA-256. **Rolling back** is
a revert, allowed because this PR adds no migration: it restores the
runner step "Apply the migrations and make the bucket from the
runner", the build step and `migrate.env` go from `ci.yml`, and
`container-images.test.ts` returns to PT-8c's text;
`api-changes-pt-8d.md` and the PT-8d lines of this file, the Roadmap,
`architecture.md`, the part 2 gap analysis and `TODO.md` go.

## Running migrations in production, and fixing forward

**Target procedure: not in force until PT-10/G1 provide the Job and G2
the rollout.** No production database, migration job or deploy exists:
the job is PT-10's (ADR-0192 Decisions 2 and 5), and its first run,
the deploy workflow and production are G1's, G2's and G3's (ADR-0193
Context). Each "Running" line is the intended design; the commands
are rehearsed in CI from PT-8f. Three of the rules for writing a
migration are checked today, by `tests/migrations/rules.test.ts`, for
every migration after `00000000000035_rate_limit_counters`: no
transaction statement, `CONCURRENTLY` alone, and the "Safe with the
previous build" line. ADR-0193 holds the rules. *Measured* below means
a run on a throwaway PostgreSQL 16.15 with the repository's Prisma
5.22.0: in the PT-8 research lab
(`/mnt/project-files/cto/part2/pt8/lab`, outside the repository, cited
by file name) or in PT-8e (its `pt8e/measured.md` there). PT-8e ran
Prisma from the repository, not from the image: the image's own
`migrate resolve` and `migrate diff` are not measured (PT-8d measured
its `deploy` and `status`).

**For any shared or production database, this section supersedes every
earlier "Rolling back" instruction in this file that drops objects,
deletes `_prisma_migrations` rows or reverts a merged migration.** Those
notes stay as written, as history. A merged migration is undone by a
new migration, never by a revert (ADR-0191 Decision 2).

### Before a release

- A merged migration is never edited, renamed or deleted (ADR-0191,
  `append-only.sh`); Prisma itself would not notice (ADR-0191 Context).
- Each migration's notes state, in a section naming its folder, `Safe
  with the previous build: yes` or `no`, the answer ending the line or
  followed by `.`, `,`, `;` or `:` and the reason, which does not
  begin with another answer (`or`, `yes`, `no`):
  - *yes* is an **expand** step: the build before it keeps working.
    New tables, nullable columns, columns with a default, non-unique
    indexes. A new unique index, CHECK or foreign key is *yes* only if
    the previous build cannot write a row it refuses.
    Code behind its schema tolerated a new table and column (measured
    in the PT-8 plan with `lab/bin/probe.cjs`). **Adding an enum value
    is an expand step**, safe with the previous build while no row
    holds the value;
  - *no* is a **contract** step: drops, renames, `NOT NULL` without a
    default. It ships in a later release, once no previous revision
    serves. The **first write of a new enum value** is a contract step
    too: a client that does not know a value fails on reading it
    (measured there with a pre-19 client and `VIEWER`), so the code
    that writes it waits until no previous revision serves.
- No explicit transaction: no `BEGIN`, `COMMIT`, `END` or other
  transaction statement outside a dollar-quoted body (an `END` closing
  a function's `BEGIN ATOMIC` body aside). Prisma runs a file as one
  implicit transaction; with a `COMMIT` or an `END` inside, a later
  failure keeps everything up to it (both measured in PT-8e). Migration
  19 is the historical exception.
- `CONCURRENTLY` only alone in its file. Beside another statement it
  fails with `P3018` and `25001` "CREATE INDEX CONCURRENTLY cannot run
  inside a transaction block" (`x8-conc-two.txt`); alone it applies
  (`x8-conc-alone.txt`).
- A refusal of bad data is a fail-closed `DO … RAISE EXCEPTION` that
  names the rows, as migration 9 does, never a silent rewrite.
- A file that changes data says in its notes which read-only query
  shows whether it ran: the catalog comparison below cannot see data.

### Running (intended design)

- The release's migration image runs `migrate deploy`, its default
  command, once per release as one job, before the new web revision
  takes traffic (ADR-0192 Decision 2).
- Exit 0 lets the rollout go on. Any other exit stops it, and the
  revision already serving keeps serving.
- The retry count and task timeout are the owner's (T8(k)). The CTO
  recommends to the owner a retry count of 0: a retry after a killed or
  timed-out run meets `P3009`, not a recovery (`e9-next.txt`,
  `x9-next.txt`). A timeout and a kill look the same: SIGTERM and
  SIGKILL of the CLI both left `finished_at` and `logs` NULL (`x9-*`,
  `e9-*`; SIGTERM again in PT-8e) *(inference: a task timeout ends the
  CLI with such a signal; not measured)*. The server goes on running
  the file after the CLI has gone, holding Prisma's lock, and may
  commit it seconds later (measured in PT-8e). No `lock_timeout` or
  `statement_timeout` is set; they are the owner's (T8(g)).
- Prisma's advisory lock is never turned off (ADR-0192 Decision 3).

### The commands

No address is ever on a command line (ADR-0191, `workflow.test.ts`).
Prisma runs from the release's image and reads `DATABASE_URL` from an
env file; `docker run` stands here for however PT-10's job runs it:

```bash
img() { docker run --rm --env-file migrate.env "$IMAGE" "$@"; }
img migrate status --schema /app/prisma/schema.prisma
img migrate resolve --applied "$NAME" --schema /app/prisma/schema.prisma
img migrate resolve --rolled-back "$NAME" \
  --schema /app/prisma/schema.prisma
img migrate diff --from-schema-datasource /app/prisma/schema.prisma \
  --to-schema-datamodel /app/prisma/schema.prisma --exit-code
```

The image has no psql or pg_dump. They run over the access path PT-10
and G1 provide, whose holder the owner names (T15), from a checkout of
the release's commit, reaching the server through libpq's environment
(`PGHOST`, `PGUSER`, `PGDATABASE`, a password file), as `checksums.sh`
does:

```bash
# the history, in a read-only transaction
PGOPTIONS='-c default_transaction_read_only=on' psql -X -w -c '
  SELECT migration_name, started_at, finished_at, rolled_back_at,
         applied_steps_count, logs IS NULL AS logs_null
  FROM _prisma_migrations ORDER BY started_at'
# the checksums: every finished row against the release's files
bash tests/migrations/checksums.sh packages/database/prisma/migrations
# a session still holding Prisma's advisory lock: no row means none
PGOPTIONS='-c default_transaction_read_only=on' psql -X -w -c "
  SELECT a.pid, a.usename, a.state, a.backend_start
  FROM pg_locks l JOIN pg_stat_activity a USING (pid)
  WHERE l.locktype = 'advisory' AND l.objid = 72707369"
# indexes a failed CONCURRENTLY build left: no row means none
PGOPTIONS='-c default_transaction_read_only=on' psql -X -w -c '
  SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid'
# the catalog, without the history table and pg_dump's random lines;
# a failed dump must stop here, not compare as an empty one
set -o pipefail
pg_dump -w --schema-only --no-owner --no-privileges \
  --exclude-table=_prisma_migrations | grep -vE '^\\(un)?restrict ' \
  > catalog.sql || { echo 'dump failed' >&2; exit 1; }
```

**The catalog comparison** dumps the database that way and compares it
with the same dump of a scratch database on a throwaway PostgreSQL 16,
never a production instance, built from the release's migrations up to
a named file, as `upgrade.sh` builds its prefix. `--no-owner
--no-privileges` matter across instances: two databases of one set,
owned by two roles, differed in 162 `OWNER TO` lines without them and
not at all with them (measured in PT-8e). `migrate diff` alone is never
the comparison: it misses CHECK constraints and partial indexes
(`x6-diff-after-drop.txt`, `x7-pgdump.diff`). The comparison is blind
in turn to data, privileges and ownership, so a file that changes
data, grants, revokes or changes an owner needs a check written for
that file; and pg_dump leaves out an INVALID index (measured in
PT-8e), so the `indisvalid` query runs beside it.

### Triage after a non-zero exit

1. Run nothing that writes until the row below says so.
2. `migrate status`. Its exit 0 alone proves nothing: after a `resolve
   --rolled-back` it printed "Database schema is up to date!" while the
   next deploy failed again (`x3-status2.txt`, `x3-deploy3.txt`).
3. Read the history. The row that matters is the newest one with
   `finished_at` and `rolled_back_at` NULL; on it, `logs` set means the
   file failed with an error, NULL means the run was cut off. A
   finished row's `logs` is NULL too (measured in PT-8e). That reading
   holds only for a file with no explicit transaction: a failure
   inside a `BEGIN … COMMIT` block, the shape of migration 19's whole
   file, gives no `P3018` and leaves `logs` NULL as well (measured in
   PT-8e), so for such a file the run's output and the server's log
   decide.

| Seen | Meaning (measured) | Do |
| --- | --- | --- |
| `P1001` | The server was not reached; nothing changed (`x5-p1001.txt`) | Fix the connection; run again |
| `P1002`, advisory lock | Another run holds Prisma's lock; after 10 s this one stopped, having changed nothing (`e3-locked.txt`, `e3s-b.txt`) | Find the other run and let it end; run again. Never turn the lock off |
| `P3018`, `logs` set, a file with no `COMMIT`, `END` or `CONCURRENTLY` | The file failed and rolled back whole (`e4-fail.txt`) | A data refusal (a `RAISE` as in 9, a constraint as in 34) **stops the release**: the data question goes to `TODO.md` and the owner. This procedure never says how to rewrite customer rows. Until the row is resolved every later run stops with `P3009`; that `resolve --rolled-back` is a break-glass action (Records), taken once the owner has answered. An SQL bug takes ADR-0193's exception path, only if the file never finished on any shared or production database; otherwise the release stops and the case goes to the CTO and the owner. The file is never edited in place *(rehearsed in CI since PT-8f: the codes, the history row, and the exception path to a passing deploy)* |
| No `P3018`: "current transaction is aborted", the row's `logs` NULL | A failure inside an explicit `BEGIN … COMMIT` block, as in migration 19, whose `COMMIT` is its last statement: nothing stayed, and the cause is in neither the output nor the history; the server's log held it (all measured in PT-8e) | Read the cause from the server's log, then as the row above: 19's cast refusing an unknown role value is a data refusal and stops the release |
| `P3018` in a file with a `COMMIT` or `END` before later statements | Everything up to it stayed, the rest rolled back (`e4b-fail.txt`; tables checked, and `END` measured, in PT-8e). No merged migration has this shape, and the rules refuse it in a later one | The release stops. The catalog comparison shows what stayed; the case goes to the CTO and the owner, as the first row splits it. It is never finished by hand into a `resolve --applied` *(rehearsed in CI since PT-8f, up to the comparison; nothing is resolved)* |
| `P3018`, `25001` | `CONCURRENTLY` beside another statement (`x8-conc-two.txt`); the file rolled back whole (measured in PT-8e) | The rules forbid this file: ADR-0193's exception path, on the first row's condition |
| `P3018` in a file holding one `CONCURRENTLY` statement | The build failed and left an INVALID index; after `resolve --rolled-back` the rerun failed with `42P07` "already exists" (measured in PT-8e, a unique index over duplicates, `23505`) | Find it read-only: `pg_index.indisvalid` false. `DROP INDEX CONCURRENTLY` on it is a manual production write (Records), done in either case. For a data refusal, the release then stops, as the first row says. For an SQL bug, once the replacing migration has merged through the exception path, `resolve --rolled-back` and run again |
| `P3009` on the next run; the cut-off run printed no code (killed or timed out) or `P1017` (ended on the server), not the "current transaction is aborted" error of the row above; the row's `logs` NULL | Cut off mid-file. The server may have committed the file (`e9-*`, `x9-*`) or rolled it back (the `P1017` case, measured in PT-8e), and may still be running it | The killed-run check below, then `resolve`; never by `migrate diff` |
| `P3009`, the row's `logs` set | An earlier `P3018` | That row, as above |

**The killed-run check.** First, read-only, the lock query above: as
long as any session holds or waits for Prisma's advisory lock, the
cut-off run's server session may still live and commit the file.
Until it returns no row, nothing is compared or resolved; a match made
while such a session lives proves nothing. A comparison made right after the CLI
was killed equalled "up to the one before", `resolve
--rolled-back` followed, the session then committed the file, and the
rerun failed with `P3018` `42P07` (measured in PT-8e). Ending such a
session with `pg_terminate_backend` is a manual production write
(Records). Then build two scratch databases from the release's set:
one up to and including the killed file, one up to the file before
it. Compare the database's catalog with each, and look for INVALID
indexes:

- equal to "up to the killed file": `resolve --applied <name>`, then
  run again for any later file;
- equal to "up to the one before": `resolve --rolled-back <name>`, then
  run again;
- equal to both, as for a file with no catalog effect: the file's own
  check decides; without one, stop;
- equal to neither, or an INVALID index: stop; nothing is resolved,
  and it goes to the owner.

A file that changes data also needs the check its notes give, since
the catalog cannot show data. The wrong choice is silent or fails
later. `--rolled-back` on a file that committed reran it into `P3018`
`42P07` (`e9b-wrong.txt`). `--applied` on a file that rolled back, one
adding only a CHECK constraint, passed `migrate status`,
`checksums.sh`, a redeploy and `migrate diff --exit-code`, with the
constraint missing for good; only the catalog comparison saw it
(measured in PT-8e).

### After any fix

All five, every time; none alone is proof:

- `migrate status` exits 0;
- `checksums.sh` exits 0 against the release's migrations;
- the catalog comparison with a scratch database built from the
  release's whole set finds no difference;
- the `indisvalid` query finds no INVALID index;
- `migrate diff --from-schema-datasource … --to-schema-datamodel …
  --exit-code` exits 0.

### A bad migration that already applied

- Never edit or delete it.
- Write a new numbered migration that corrects it, named without the
  banned words, through the normal pull request and CI.
- Data it destroyed comes back only from a backup or point-in-time
  copy restored into a scratch instance. Recovery targets are the
  owner's (T4), the backup window and point-in-time retention too
  (T13), and G1 tests a restore; none exists yet. Whether and how rows
  are copied back is the owner's decision, and the copy is a manual
  production write (Records).
- Rolling the app back is allowed only when that migration's notes say
  `Safe with the previous build: yes`.

### A merged migration whose SQL is wrong

If it never finished on any shared or production database, ADR-0193's
exception path applies: a reviewed allow-list file in the repository
names the migration and the new ADR that permits replacing it, and
`append-only.sh` honours exactly those names. Both are built in PT-8f;
until then, ADR-0191's rule holds: a new ADR and a guard change in the
same pull request. If it finished anywhere, it is corrected by a new
migration. If it finished on one shared database and fails on
another, neither works: the exception path is closed, and the failed
file sorts before any correction, so every run there meets `P3009`.
The release stops, and the case goes to the CTO and the owner.
*Built in PT-8f: the list is
`packages/database/prisma/migration-replacements.txt`, and CI's
append-only step gives the guard both ADR folders; see "PT-8f" below.*

### Records

Every `resolve`, every manual SQL statement and every
`pg_terminate_backend` in production is a privileged action under
`SaaSOperations.md`'s break-glass rule:
explicit reason, highly restricted, fully audited, post-event review.
How such an action is audited is not decided (`TODO.md`).

### Who decides

| Question | Who |
| --- | --- |
| The job's retry count and task timeout | The owner, T8(k); the CTO recommends a retry count of 0 |
| `lock_timeout` and `statement_timeout` for migrations | The owner, T8(g) |
| Who holds production database access | The owner, T15 |
| Restoring destroyed data and copying it back | The owner, T4 and T13; G1 tests a restore |
| A data refusal's data question | The owner, through `TODO.md` |
| Replacing a merged migration that never finished | A new ADR, reviewed as any; the allow-list from PT-8f |

## PT-8e — The forward-fix procedure, a target not in force

**No migration** (ADR-0193); nothing deployed or pushed; no setting,
route, image, CI step or dependency changes; still 9 checks. The
section above writes the procedure as a target, and
`tests/migrations/rules.ts` checks, offline, every migration after 35:
no explicit transaction, `CONCURRENTLY` alone, and the "Safe with the
previous build" line (`docs/api-changes-pt-8e.md`). No migration is
after 35, so only its synthetic cases bite today. **Rolling back** is
a revert, allowed because this PR adds no migration: the checker and
its test go; ADR-0193, `api-changes-pt-8e.md` and the PT-8e lines of
this file, `SaaSOperations.md`, the Roadmap, the part 2 gap analysis
and `TODO.md` go.

## PT-8f — CI rehearses fixing a failed migration forward

**No migration** (ADR-0193 Decisions 6 and 7); nothing deployed or
pushed; no setting, route, image or dependency changes; still 9
checks. The exception path is built: the allow-list
`packages/database/prisma/migration-replacements.txt`, empty but for
its header, and `append-only.sh`, which honours an entry only in the
pull request that adds it, for a folder the parent holds and an ADR new
in that pull request, and then lets only that `migration.sql` differ
(`docs/api-changes-pt-8f.md`). The guard sees no database: that the
migration never finished on any shared or production database is the
ADR's and its reviewers' to establish.

The `database` job gains "Rehearse fixing a failed migration forward",
`tests/migrations/rehearse.sh` on a throwaway `revt_rehearsal`
(`REHEARSAL_DATABASE_URL`). Of the procedure above, CI now rehearses
the triage rows "`P3018`, `logs` set, a file with no `COMMIT`…" (an
SQL bug, through the exception path: a catalog comparison before the
`resolve`, then a deploy, status, checksums, `indisvalid` and catalog
comparison that pass), "`P3018` in a file with a `COMMIT` or `END`…"
(up to the comparison that shows what stayed; nothing is resolved, as
the row says), and "`P3009`, the row's `logs` set" (an earlier
`P3018`). It does not rehearse the killed run, documented from the lab
only, a data refusal, `CONCURRENTLY`, or `migrate diff --exit-code`,
since the fixture's table is not in `schema.prisma`. A Prisma upgrade
that changes these codes or behaviours now fails the job.

**Rolling back** is a revert, allowed because this PR adds no
migration: the step, its variable and the append-only step's second
folder go from `ci.yml`; `append-only.sh` and `append-only.test.ts`
return to PT-8e's text, and the allow-list, `rehearse.sh`, its fixtures
and the workflow tests go; `api-changes-pt-8f.md` and the PT-8f lines
of this file, `local-setup.md`, the Roadmap, the part 2 gap analysis
and `TODO.md` go.

## PT-1 — No plan, no upload

**No migration** (ADR-0194); no setting, image, route shape or
dependency changes. "Has a plan" is that the organization's
`organization_subscriptions` row exists (migration 18's table, read
through `createSubscriptionRepository`), so the gate reads only what
the schema already holds. The new audit action `asset.upload_refused`
is a value of the free-text `audit_logs.action` column, not an enum.
No "Safe with the previous build" line is due, since no migration is
added.

**Rolling the app back past PT-1 reopens the gate**: the previous build
lets an organization with no plan upload again. It drops nothing and
needs no data change, but PT-10 and G2 must name PT-1 as a release not
to roll production back past (ADR-0194, "Consequences").

## PT-2a — The sizes a photo keeps

**Migration 36** (`00000000000036_media_asset_byte_facts`, ADR-0195):
`media_assets` gains three nullable `INTEGER` columns,
`declaredSizeBytes`, `originalSizeBytes` and `thumbnailSizeBytes`, and
one CHECK each that a value is above 0
(`media_assets_declared_size_check`, `media_assets_original_size_check`,
`media_assets_thumbnail_size_check`). The CHECKs are added by raw SQL:
Prisma cannot express them, so the schema drift check does not see
them. No explicit transaction and no `CONCURRENTLY` (ADR-0193).

Safe with the previous build: yes. That build neither reads nor writes
the new columns: Prisma names the columns it selects and inserts, so
its rows get NULL, which each CHECK accepts. A photo whose link that
build signed during the rollout has no declared size, and counts
nothing until it completes once PT-3a counts. A photo that build
completes to `READY` keeps NULL original and thumbnail sizes for good,
and counts its normalized size only. One it leaves `FAILED` gets both
sizes if the new build completes it again (`TODO.md`).

**What changes at deploy.** Adding the columns rewrites no row. Adding
the three CHECKs in one `ALTER TABLE` reads `media_assets` once under
its `ACCESS EXCLUSIVE` lock; every value is NULL at that moment. No
existing row is updated: a photo from before keeps NULL in all three
and counts its normalized size only (Q12). The PT-8b seed's rows carry
NULL there too, and `check.sql` reads only the columns it seeded, so
the upgrade check needs no change.

To see the new columns on any database, read-only:

```sql
SELECT status, count(*) AS photos,
       count("declaredSizeBytes") AS declared,
       count("originalSizeBytes") AS original,
       count("thumbnailSizeBytes") AS thumbnail
FROM media_assets GROUP BY status ORDER BY status;
```

**On a development machine.** `pnpm --filter @app/database run
db:migrate` applies it. The database suite gains
`tests/integration/media-asset-byte-facts.db.test.ts`.

**Rolling back.** To PT-1's build: safe; leave the columns, which it
never reads. Removing them would lose the only record of the
original's and thumbnail's sizes, so it is fixed forward instead
(ADR-0193): a later migration, never an edit of this one.

## PT-2b — An upload's refused original is not kept

**No migration** (ADR-0196); no setting, image, route shape or
dependency changes. The completion deletes an upload's `original.bin`
once the photo is `REJECTED` or `QUARANTINED`; `asset.rejected` and
`asset.quarantined` gain `originalDeleted` in their metadata, a value
inside the existing JSON column. No "Safe with the previous build"
line is due, since no migration is added.

**What changes at deploy.** The web app's account deletes objects on
every quarantine and upload rejection. It has been listed with
`storage.objects.delete` since RD-3a (above); PT-10's least-privilege
accounts must grant it. Without it each such original stays, the photo
is still answered, and one `ERROR` line with the code
`ORIGINAL_NOT_DELETED` and the asset's id is logged. Originals stored
before the deploy are not touched.

**Rolling back.** To PT-2a's build: safe, and nothing to undo. That
build keeps the originals of photos it refuses, as before; an original
this build deleted cannot be brought back (ADR-0196 Decision 5).

## PT-2c1 — The storage port's create-only write

**No migration**; no setting, image, route or dependency changes. The
web app's storage port gains `putObjectIfAbsent` on every store
(`docs/api-changes-pt-2c1.md`), and nothing calls it yet. No "Safe with
the previous build" line is due, since no migration is added.

**What changes at deploy.** Nothing a request reaches. When PT-2c2
routes the storage `PUT` through it, the web app's account needs only
`storage.objects.create`, which it already has; a create-only write
replaces nothing, so it needs no `storage.objects.delete` (inferred
from Google's documents, which ask that permission only of an
overwrite).

**Rolling back.** To PT-2b's build: safe, and nothing to undo.

## PT-2c2 — One upload link, one write

**No migration** (ADR-0197); no setting, image or dependency changes.
The storage `PUT` reads the photo's row by its key, an existing unique
column, and writes through PT-2c1's create-only write; a retry deletes
a stored original before it signs. No "Safe with the previous build"
line is due, since no migration is added.

**What changes at deploy.** The web app's account creates objects
create-only, which needs `storage.objects.create`, as before. It also
deletes on each retry, beside each refusal (PT-2b): PT-10's
least-privilege accounts must grant `storage.objects.delete`, or every
retry fails with nothing signed. Objects stored before the deploy are
not touched.

**Rolling back.** To PT-2c1's build: nothing to undo, but it reopens
the multi-write link (ADR-0197, Risks), so production must not roll
back past PT-2c2 (`TODO.md`, "Name the releases production must not
roll back past").

## PT-3a — Caps and the usage figure

**No migration** (ADR-0198); no setting, image, route or dependency
changes. The usage read is one `SELECT` over existing columns and
indexes. No "Safe with the previous build" line is due, since no
migration is added. Whether the read needs an index is measured in
PT-3a2, which would add migration 37 only if it does.

**What changes at deploy.** Nothing a request reaches: no web or worker
path builds the reader yet.

**Rolling back.** To PT-2c2's build: safe, and nothing to undo.

## PT-3a2 — The storage usage read's index

**Migration 37** (`00000000000037_media_asset_usage_index`, ADR-0199):
`CREATE INDEX CONCURRENTLY "media_assets_usage_idx"` on `media_assets`
(`organizationId`, `propertyId`, `status`, `deletionRequestedAt`,
`thumbnailKey`, `declaredSizeBytes`, `originalSizeBytes`, `sizeBytes`,
`thumbnailSizeBytes`), alone in its file, with no explicit transaction
(ADR-0193). Prisma declares it as an `@@index`, so the schema drift
check sees it; no `INCLUDE`, and no drift-check exception.

Safe with the previous build: yes. An index only: that build neither
names nor needs it, and its reads and writes go on while it builds.

**What changes at deploy.** The build reads `media_assets` twice and
waits for the transactions open on it, without blocking writes. If it
fails, it leaves an INVALID index of the same name; drop it with
`DROP INDEX CONCURRENTLY "media_assets_usage_idx";` before the
migration runs again. To see it, read-only:

```sql
SELECT indexrelid::regclass, indisvalid,
       pg_size_pretty(pg_relation_size(indexrelid))
FROM pg_index WHERE indexrelid::regclass::text = 'media_assets_usage_idx';
```

**The measurement.** `tests/integration/storage-usage-large.db.test.ts`,
opt-in: with `DATABASE_URL` set,
`MEASURE_LARGE_ORGANIZATION=1 pnpm exec vitest run --config
vitest.integration.config.ts tests/integration/storage-usage-large.db.test.ts`.
CI's `pnpm run test:db` skips it. The test prints the plan of one
first execution, a custom plan, on the cache the seed leaves, and the
ten Prisma times below. One organization of 10,000
Properties (100 deleted) with 20 photos each and two delivered jobs per
Property's project, among twenty organizations of 1,000 Properties:
600,000 photos, keys as long as the service makes them, then
`VACUUM (ANALYZE)`. Local PostgreSQL 16.15, 4 vCPU, `shared_buffers`
128 MB, `work_mem` 4 MB. The table below came from `psql` on that
seed, not from the test: the reader's statement prepared with its
organization as `$1`, each plan forced, then explained:

```sql
PREPARE u(text) AS SELECT ... ;  -- the statement, unchanged
SET plan_cache_mode = force_custom_plan;  -- or force_generic_plan
EXPLAIN (ANALYZE, BUFFERS) EXECUTE u('org_itest_large_0');
```

"Cold" is the first run after the server stopped, `sync; echo 3 >
/proc/sys/vm/drop_caches` as root, and the server started; "warm" is
the second of two runs straight after it. Milliseconds:

| Plan | Index | Photos | Videos | Total |
| --- | --- | --- | --- | --- |
| custom, cold | none | 290 | 124 | 415 |
| custom, warm | none | 54 | 85 | 139 |
| generic, cold | none | 924 | 324 | 1,249 |
| generic, warm | none | 169 | 96 | 265 |
| custom, cold | usage | 533 | 137 | 671 |
| custom, warm | usage | 62 | 102 | 165 |
| generic, cold | usage | 553 | 355 | 910 |
| generic, warm | usage | 90 | 111 | 202 |

Without the index, the photo part is a parallel sequential scan of the
whole table (30,000 pages, 29,808 of them read from outside shared
buffers, warm), or, on the generic plan, a nested loop probing
`media_assets_organizationId_propertyId_status_idx` once per Property
and fetching 198,000 table rows. With it, the custom plan is a
parallel index-only scan of 6,692 index pages (7,190 pages with the
Properties), and the generic plan one index-only scan of the same
range hash-joined to the Properties; `Heap Fetches: 0` on both. The
video part is unchanged by the index. On the custom plan it scans
`generation_jobs` and `generation_deliverable_compositions`
sequentially; on the generic plan it probes
`generation_jobs_videoProjectId_idx` and the compositions'
`deliverableVersionId` key once per project (9,900 loops each). Both
sort 19,800 rows and spill 3,368 kB to disk.

Ten reads through Prisma, which prepares the statement, so PostgreSQL
plans it generically from the sixth run on:

- No index (two runs): 143, 136, 142, 137, 144, 288, 249, 246, 246,
  260; and 122, 123, 125, 130, 122, 264, 239, 240, 245, 241.
- With it (two runs): 175, 143, 130, 136, 144, 149, 146, 143, 144,
  146; and 139, 103, 102, 118, 126, 162, 132, 132, 122, 147.

Table reads dominate the photo part without the index, and the read a
connection settles on halves with it, so the index is added (CTO call
C11). The custom plan is slower with it, warm by about 25 ms in all
and cold by 243 ms on the photo part (ADR-0199, Risks).

**On a development machine.** `pnpm --filter @app/database run
db:migrate` applies it.

**Rolling back.** To PT-3a's build: safe; leave the index, which it
never names. Dropping it is a later migration, never an edit of this
one (ADR-0193).

## PT-3b1 — The storage cap at the upload link

**No migration** (ADR-0200); no setting, image or dependency changes.
The locked admission is a `SELECT ... FOR NO KEY UPDATE` on the
existing `organizations` row, PT-3a's usage read and the existing
insert or update, in one READ COMMITTED transaction. No "Safe with the
previous build" line is due, since no migration is added.

**What changes at deploy.** An organization's upload links and `FAILED`
retries are refused past its plan's cap, and wait on one another for
the usage read's length. No pool size and no transaction limit is set,
so Prisma's defaults apply.

**The measurement.** `tests/integration/storage-usage-large.db.test.ts`,
opt-in as in "PT-3a2" (`MEASURE_LARGE_ORGANIZATION=1`), now also asks
twenty links of the large organization at once through
`createWithinCap` against Standard's cap, on a `PrismaClient` with no
pool setting, and prints each call's time and outcome. Same seed and
machine as PT-3a2 (PostgreSQL 16.15, 4 vCPU), warm, with migration 37.
Milliseconds, in the order the calls were made:

- Run 1: 1,310, 2,931, 158, 297, 435, 1,159, 573, 848, 1,653, 1,927,
  707, 1,025, 1,449, 1,787, 2,110, 2,298, 3,096, 2,440, 2,584, 2,720;
  all written, all settled in 3,097 ms. Ten plain reads before it:
  115 to 170 ms.
- Run 2: 344, 174, 1,192, 1,497, 521, 2,161, 2,711, 2,843, 696, 879,
  3,002, 3,131, 1,026, 1,325, 1,690, 1,865, 2,037, 2,283, 2,418,
  2,556; all written, all settled in 3,131 ms. Ten plain reads: 120 to
  175 ms.

The calls finish about 120 to 210 ms apart: one usage read each, one
at a time. No call failed, so neither Prisma's wait for a connection nor
its transaction limit (inferred: 2 s and 5 s) was hit, and no new
deadline goes to the owner. The last call waited for nineteen reads;
were each read as slow as PT-3a2's first read after a cold start,
671 ms, it would pass both (inferred, not run). The nearer limit was
the wait for a connection (inferred): Prisma's default pool here is 9
(4 CPUs x 2 + 1), so 11 of the 20 calls wait for one, and at about
150 ms a read the last gets one after about 1.6 s, against 2 s. The
default pool scales with the host's CPUs, so on a smaller web host
that wait is the first limit reached (inferred).
The upload panel now asks one link at a time, so twenty at once needs
twenty members or tabs, or a client other than the panel.

**Rolling back.** To PT-3a2's build: nothing to undo in the database,
but uploads past the cap open again. Production is not to roll back
past PT-3b1 (`TODO.md`).

## PT-3b2 — The completion admitted against the storage cap

**No migration** (ADR-0201); no setting, image or dependency changes.
The admission at `READY` is the same `SELECT ... FOR NO KEY UPDATE` on
the existing `organizations` row as PT-3b1's, the usage read with one
photo's row left out by its id, and the existing conditional update,
in one READ COMMITTED transaction. No "Safe with the previous build"
line is due, since no migration is added.

**What changes at deploy.** Every photo's completion takes its
organization's lock at `READY`, and a `FAILED` photo's also at its
first write, each for one usage read. The extra filter on the photo's
id was not measured on PT-3a2's seed. No pool size or transaction limit
is set.

**Rolling back.** To PT-3b1's build: nothing to undo in the database,
but completions can take usage past the cap again. Production is not to
roll back past PT-3b2 (`TODO.md`).

## PT-3c — A member deletes a photo or a Property

**No migration** (ADR-0202); no setting, image or dependency changes.
The two routes write through the existing conditional updates:
`media_assets` to `DELETION_PENDING` with `deletionRequestedAt`, and
`properties` to `DELETED`. No "Safe with the previous build" line is
due, since no migration is added.

**What changes at deploy.** Members can mark photos and Properties
deleted. Nothing is physically deleted; every row and object stays.

**Rolling back.** To PT-3b2's build: nothing to undo in the database.
Rows marked deleted stay deleted and uncounted, with no route to
delete more, so an organization at 100% cannot free space again.

## PT-3c2 — A Property's deletion in one transaction

**No migration** (ADR-0202 Decision 5); no setting, image or
dependency changes. The three writes a deletion made one after the
other, the Property's status, its photos' deletion requests and the
audit row, are one READ COMMITTED transaction. No "Safe with the
previous build" line is due, since no migration is added.

**What changes at deploy.** Nothing a member sees. A failure in any of
the three writes leaves none of them.

**Rolling back.** To PT-3c's build: nothing to undo in the database.
Deletions go back to three separate writes.

## PT-4 — The 100% storage block on video start

**No migration** (ADR-0203); no setting, image or dependency changes.
The start reads the existing usage statement outside a transaction and
writes one `audit_logs` row per refused start, whose action is a free
string. No "Safe with the previous build" line is due, since no
migration is added.

**What changes at deploy.** Nothing in production, which builds no
start (ADR-0111). Where the start is built, an organization at or
above its cap is refused new starts.

**Rolling back.** To PT-3c2's build: nothing to undo in the database.
Starts are no longer refused for space; `generation.start_refused`
rows stay.

## PT-5a — The storage usage figure on the Units page

**No migration** (ADR-0204); no setting, image or dependency changes.
The Units page reads the existing usage statement outside a
transaction and writes nothing. No "Safe with the previous build" line
is due, since no migration is added.

**What changes at deploy.** An `OWNER`, `ADMIN` or `BILLING` member
sees the organization's storage figure on the Units page, at one usage
read per render.

**Rolling back.** To PT-4's build: nothing to undo in the database.
The figure is no longer shown.

## PT-5c — The storage notices and the blocked upload control

**No migration** (ADR-0204 Decision 5); no setting, image or dependency
changes. The dashboard and the Property page read the existing usage
statement outside a transaction and write nothing. No "Safe with the
previous build" line is due, since no migration is added.

**What changes at deploy.** Members see the 80%, 90% and Full notices
by role and `asset.upload`, at one usage read per organization card
and per Property page render for a member a notice can reach. The
upload panel is disabled with no plan or at 100%, for a member
holding `asset.upload`.

**Rolling back.** To PT-5a's build: nothing to undo in the database.
The notices go, the panel is no longer blocked, and the server still
refuses as before.

## PT-9a1 — The ops command's arguments

**No migration** (ADR-0205); no setting, image or dependency changes,
and no database code changes. No "Safe with the previous build" line
is due, since no migration is added.

**What changes at deploy.** Nothing in production, which runs no ops
command yet (PT-9b to PT-10). Where `provision-subscription` is run,
an argument holding an address with a user or password, a control,
line-separator or bidirectional character in a free-text option, or
an organization id outside `[A-Za-z0-9_-]` is refused with exit 2.

**Rolling back.** To PT-5c's build: nothing to undo in the database.
The command prints Node.js's own argument messages again.

## PT-9a2 — How the ops command's run ends

**No migration** (ADR-0205); no setting or image changes. One
workspace dependency is added (`@app/shared` to `@app/ops`). No "Safe
with the previous build" line is due, since no migration is added.

**Database code.** The `subscription.provisioned` audit insert selects
only the new row's `id`. The statement still inserts the same row; it
returns one column instead of all of them, and nothing read the rest.

**What changes at deploy.** Nothing in production, which runs no ops
command yet (PT-9b to PT-10). Where `provision-subscription` is run, a
run that throws exits 3 with a fixed line and a code, never a stack or
the host, and a refused environment, a missing `DATABASE_URL`
included, exits 4 before any database client is made.

**Rolling back.** To PT-9a1's build: nothing to undo in the database.
A run that throws exits 1 again, with Node.js's own stack.

## PT-9b — The ops image

**Not applicable: no migration** (ADR-0206); no database code,
setting or route changes, nothing deployed or pushed; **now 10
checks**. No "Safe with the previous build" line is due, since no
migration is added. One exact development dependency is added
(`esbuild` 0.28.1 to `@app/ops`, already locked as `tsx`'s).

**What changes.** A new image, `apps/ops/Dockerfile` with its ignore
file, holds the bundled `provision-subscription`, `@prisma/client`
with its generated client and one engine, and nothing else of the
repository; its entrypoint is the command
(`docs/api-changes-pt-9b.md`). The new `ops-image` job builds it,
checks its files, runs it offline six times to fixed exit codes, the
last to `P1001`, and scans it. A pull request whose image would ship
the Prisma CLI, migrations, TypeScript, a second engine or a dead
link, or whose command would echo a refused address, now fails.

**What changes at deploy.** Nothing: production runs no ops job until
PT-10, which encodes ADR-0206 Decision 4.

**Rolling back** is a revert, allowed because this PR adds no
migration: the Dockerfile and its ignore file go, the job goes from
`ci.yml`, `esbuild` leaves `apps/ops/package.json` and its importer
entry `pnpm-lock.yaml`, and `container-images.test.ts` returns to
its text before PT-9b; ADR-0206, `api-changes-pt-9b.md` and the PT-9b lines of
this file, the Roadmap, `infra/README.md`, `tests/README.md`,
`architecture.md`, the part 2 gap analysis and `TODO.md` go.

## PT-9c1 — Production-mode provisions through the ops image

**Not applicable: no migration** (ADR-0206 "Built in PT-9c1"); no
application, database code, setting or route changes, nothing deployed
or pushed; still 10 checks. No "Safe with the previous build" line is
due, since no migration is added.

**What changes.** A new file,
`infra/database/provision-subscription-grants.sql`, holds the
privileges of the role that runs `provision-subscription` (ADR-0206
Decision 4's table): it makes no role and holds no credential.
`production-mode` builds the ops image too, makes a role of the run
alone after the migrations, with a random password masked and listed,
applies that file to it, and writes its address to `ops.env` in the
job's folder, mode `0600`. The production spec gives its plan through
the image as that role, three times (`docs/api-changes-pt-9c1.md`).

**What changes at deploy.** Nothing: production makes no role and runs
no ops job until PT-10, which applies the same file.

**Rolling back** is a revert, allowed because this PR adds no
migration: the grants file goes, the two steps leave `production-mode`,
the spec gives its plan with `pnpm` again,
`tests/production/support/ops.ts` goes, `run.ts` and
`container-images.test.ts` return to their text before PT-9c1, and
`api-changes-pt-9c1.md` and the PT-9c1 lines of this file, the Roadmap,
`tests/README.md`, the part 2 gap analysis and `TODO.md` go.

## PT-9c2 — The operator procedure and the owner's answers of 2026-12-02

**Not applicable: no migration** (ADR-0207); documentation only, no
code, database code, setting, route, image or CI change, nothing
deployed or pushed; still 10 checks. No "Safe with the previous
build" line is due, since no migration is added.

**What changes.** ADR-0207 records the owner's answers, and
`docs/operator-procedures.md` is the target procedure for giving a
customer's organization its plan in production, not in force until
PT-10 and G1 provide the job. Its preconditions are PT-10's and G1's
to meet: the ops job and its role from
`infra/database/provision-subscription-grants.sql`, retries 0 and a
300-second timeout, the S9 proof of the execution record, the
break-glass audit mechanism, and PT-9e's closed purchase page. A
mistaken provision is corrected only under owner-approved break-glass,
recorded in an exception ADR (ADR-0207, Q6).

**What changes at deploy.** Nothing.

**Rolling back** is a revert: ADR-0207, `operator-procedures.md`,
`api-changes-pt-9c2.md`, `local-setup.md`'s section 9 and the PT-9c2
lines of this file, the Roadmap, `architecture.md`, `infra/README.md`,
the part 2 gap analysis and `TODO.md` go.

## PT-9d1 — The Enterprise agreed monthly amount

**Migration 38** (`00000000000038_enterprise_agreed_monthly_amount`,
ADR-0208): `organization_subscriptions` gains one nullable `INTEGER`
column, `agreedMonthlyAmountYenExTax`, and two CHECKs in one
`ALTER TABLE`: `organization_subscriptions_agreed_amount_plan_check`
(NULL or `planKey = 'ENTERPRISE'`) and
`organization_subscriptions_agreed_amount_check` (NULL or `>= 0`). The
CHECKs are added by raw SQL: Prisma cannot express them, so the schema
drift check does not see them. No explicit transaction and no
`CONCURRENTLY` (ADR-0193).

Safe with the previous build: yes. That build neither reads nor writes
the new column: Prisma names the columns it selects and inserts, so a
row it writes gets NULL, which both CHECKs accept. Its operator
command still provisions Enterprise with no amount; Enterprise is not
provisioned in production until PT-9d1 and PT-9d2 merge (ADR-0207,
Q2(a)), and such a row elsewhere stays a conflict for every later run
(ADR-0208, "Risks").

**What changes at deploy.** Adding the column rewrites no row. Adding
the two CHECKs reads `organization_subscriptions`, one row per
organization with a plan, once under its `ACCESS EXCLUSIVE` lock;
every value is NULL at that moment. No existing row is updated, so no
read-only verification query is needed. The PT-8b seed's Enterprise
row keeps NULL, and `check.sql` reads only the columns it seeded, so
the upgrade check needs no change. The ops role's grants are
table-level on this table and need no change.

**On a development machine.** `pnpm --filter @app/database run
db:migrate` applies it. `tests/integration/units-provisioning.db.test.ts`
covers the amount: stored, audited and stated for Enterprise, required
for it and refused for the other plans, a replay with the same amount
writing nothing, a different amount refused, and each CHECK refusing a
raw insert that breaks it.

**Rolling back.** To PT-9c2's build: safe; leave the column, which it
never reads. Removing it would lose the only record of an Enterprise
plan's agreed amount, so it is fixed forward instead (ADR-0193): a
later migration, never an edit of this one.

## PT-10a1 — Pinned OpenTofu, its provider and the offline check

**Not applicable: no migration** (ADR-0212); no application, database
code, setting or route changes, nothing applied, deployed or pushed;
**now 11 checks**. No "Safe with the previous build" line is due,
since no migration is added.

**What changes.** A new OpenTofu root, `infra/tofu/`, pins OpenTofu
1.13.11 and the Google provider 8.12.0 by checksum and lock-file
hashes, enables ten Google APIs in code and has no backend. The new
`infrastructure` job runs `infra/policy/preflight.ts` before the
provider is fetched, fetches it on the runner, then formats,
validates and plans it on fake inputs with no network and no
credential (`docs/api-changes-pt-10a1.md`).

**What changes at deploy.** Nothing: nothing applies the code until
G1, under the owner's authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration: `infra/tofu/`, `infra/policy/` and `tests/infra/` go, the
job leaves `ci.yml`, `container-images.test.ts`, `.gitignore` and
`tsconfig.json` return to their text before PT-10a1, and ADR-0212,
`api-changes-pt-10a1.md` and the PT-10a1 lines of this file, the
Roadmap, `infra/README.md`, the part 2 gap analysis and `TODO.md` go.

## PT-10a2 — The infrastructure policy engine core

**Not applicable: no migration** (ADR-0214); no application, database
code, setting or route changes, nothing applied, deployed or pushed;
**still 11 checks**. No "Safe with the previous build" line is due,
since no migration is added.

**What changes.** `infra/policy/check-plan.ts` reads the offline plan
and refuses, by rule id, what P1, P12 and P13 forbid. CI's
`infrastructure` job plans each negative fragment too and runs the
engine in a new step with no network
(`docs/api-changes-pt-10a2.md`).

**What changes at deploy.** Nothing: nothing applies the code until
G1, under the owner's authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration: the engine, its three lists, `tests/infra/policy.test.ts`,
its fixture and `tests/infra/negative/` go, the preflight's location
check and its cases leave `preflight.ts` and `preflight.test.ts`, the
job's new lines leave `ci.yml` and `container-images.test.ts`, and
ADR-0214, `api-changes-pt-10a2.md` and the PT-10a2 lines of this file,
the Roadmap, `architecture.md`, `infra/README.md`, `tests/README.md`,
the part 2 gap analysis and `TODO.md` go.

## PT-10a3 — The approved-values list and P7

**Not applicable: no migration** (ADR-0214, "Built in PT-10a3"); no
application, database code, setting or route changes, nothing applied,
deployed or pushed; **still 11 checks**. No "Safe with the previous
build" line is due, since no migration is added.

**What changes.** `infra/approved-values.json`, empty, and P7 in the
policy engine, with its field list, classification and citation
check; P1 refuses an API turned off on destroy; the preflight reads
disguised location keys and refuses any template or heredoc in a
root file, a for expression's `=>` on a line after its key and an
iterator named `var`; CI's policy step passes the provider's
schema (`docs/api-changes-pt-10a3.md`).

**What changes at deploy.** Nothing: nothing applies the code until
G1, under the owner's authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration: `approved-values.json`, `schema-fields.json`,
`time-fields.json`, `not-time.json`, `schema-good.json` and
`timeouts.tf.fragment` go, P7 and P1's new check leave the engine and
`policy.test.ts`, the preflight's key reading and its cases leave
`preflight.ts` and `preflight.test.ts`, the step's schema lines leave
`ci.yml` and `container-images.test.ts`, and `api-changes-pt-10a3.md`
and the PT-10a3 lines of ADR-0214, this file, the Roadmap,
`infra/README.md`, `tests/README.md`, the part 2 gap analysis and
`TODO.md` go.

## PT-10a4 — The network, the private bucket and the image registry

**Not applicable: no migration** (ADR-0215); no application, database
code, setting or route changes, nothing applied, deployed or pushed;
**still 11 checks**. No "Safe with the previous build" line is due,
since no migration is added.

**What changes.** `infra/tofu/` plans a VPC, a subnet, a reserved
range and its peering, one private bucket and one Docker repository;
P5 in the policy engine; the owner's Q2 values on
`infra/approved-values.json`; the preflight refuses a `dynamic`
block (`docs/api-changes-pt-10a4.md`).

**What changes at deploy.** Nothing: nothing applies the code until
G1, under the owner's authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration: `network.tf`, `storage.tf`, `registry.tf`, ADR-0215 and
`api-changes-pt-10a4.md` go, the six types leave
`resource-types.json`, `schema-fields.json`, `time-fields.json`,
`not-time.json` and the fixtures, the entries leave
`approved-values.json`, P5 leaves the engine and `policy.test.ts`,
the `dynamic` refusal leaves `preflight.ts` and `preflight.test.ts`,
and the PT-10a4 lines of this file, the Roadmap, `infra/README.md`,
`tests/README.md`, the part 2 gap analysis and `TODO.md` go.

## PT-10a5 — Secret containers, accounts and the bucket role

**Not applicable: no migration** (ADR-0215, "Built in PT-10a5"); no
application, database code, setting or route changes, nothing
applied, deployed or pushed, and no secret value anywhere; **still 11
checks**. No "Safe with the previous build" line is due, since no
migration is added.

**What changes.** `infra/tofu/` plans nine secret containers, three
accounts, a custom role on the bucket, ten bindings and the default
accounts deprivileged; P2 and P6 in the policy engine; the owner's
V28 on `infra/approved-values.json`; a third negative fragment
(`docs/api-changes-pt-10a5.md`).

**What changes at deploy.** Nothing: nothing applies the code until
G1, under the owner's authorization A2. At G1 a person adds each
secret's value by hand.

**Rolling back** is a revert, allowed because this PR adds no
migration: `secrets.tf`, `iam.tf`, `iam.json`, `secrets.json`,
`database-url.tf.fragment` and `api-changes-pt-10a5.md` go, the image
guard's `BANNED_ENV` returns to its own text, the six types leave
`resource-types.json` and the fixtures and their fields leave
`schema-fields.json`, `time-fields.json` and `not-time.json`, the
V28 entries leave `approved-values.json`, P2 and P6 leave the engine
and `policy.test.ts`, the preflight's refused calls leave it and
`preflight.test.ts`, and the PT-10a5 lines of ADR-0215, this file, the
Roadmap, `infra/README.md`, `tests/README.md`, the part 2 gap
analysis and `TODO.md` go.

## PT-10a6 — Cloud SQL and the `TEMPORARY` revoke

**Not applicable: no migration** (ADR-0216); no application or
database code, setting or route changes, nothing applied, deployed or
pushed; **still 11 checks**. No "Safe with the previous build" line is
due, since no migration is added. `revoke-public-temporary.sql` is no
migration: it changes a database privilege, not the schema, and is
applied by a person at G1 and by CI's `production-mode`, never by the
migration image.

**What changes.** `infra/tofu/` plans one Cloud SQL instance and one
database, with three new sizing inputs; P15 in the policy engine, and
P6 refuses a custom role not at `GA`; the owner's V16 to V22 on
`infra/approved-values.json`; `production-mode` applies the revoke
file after the grants file; a fourth negative fragment
(`docs/api-changes-pt-10a6.md`).

**What changes at deploy.** Nothing: nothing applies the code until
G1, under the owner's authorization A2. At G1 a person applies the
grants and revoke files to the production database.

**Rolling back** is a revert, allowed because this PR adds no
migration: `database.tf`, `revoke-public-temporary.sql`,
`second-database.tf.fragment`, ADR-0216 and `api-changes-pt-10a6.md`
go, the three inputs leave `variables.tf`, `ci-fixture.tfvars` and
`inputs.json`, the two types leave `resource-types.json` and the
fixtures and their fields leave `schema-fields.json`,
`time-fields.json` and `not-time.json`, the V16 to V22 entries leave
`approved-values.json`, P15 and P6's stage check leave the engine and
`policy.test.ts`, P2's `root_password_wo` leaves both, the revoke line
leaves `ci.yml` and `container-images.test.ts`, and the PT-10a6 lines
of this file, the Roadmap, `infra/README.md`, `tests/README.md`, the
part 2 gap analysis and `TODO.md` go. A database where the revoke was
applied gets it back with `GRANT TEMPORARY ON DATABASE <name> TO
PUBLIC`.

## PT-10a7 — The 7-year record, app logs in the region, the break-glass audit

**Not applicable: no migration** (ADR-0217); no application or
database code, setting or route changes, nothing applied, deployed or
pushed; **still 11 checks**. No "Safe with the previous build" line is
due, since no migration is added. The pgaudit flags are Cloud SQL
settings, not the schema; the extension and the break-glass role's
setting are a person's G1 step, never the migration image's.

**What changes.** `infra/tofu/` plans two log buckets, two sinks, two
`_Default` exclusions, a log view and two audit configs, and two
database flags on the instance; P16 in the policy engine, P6 allows
the listed audit configs, and P7 reads a database flag by its name;
the owner's V29, V29b, V30 and V29c on `infra/approved-values.json`,
and V22 listed by flag name; a fifth negative fragment
(`docs/api-changes-pt-10a7.md`).

**What changes at deploy.** Nothing: nothing applies the code until
G1, under the owner's authorization A2. At G1 a person creates the
`pgaudit` extension and sets `pgaudit.log = 'all'` on the break-glass
role alone, and proves that each filter keeps what it is to keep.

**Rolling back** is a revert, allowed because this PR adds no
migration: `logging.tf`, `logging.json`, `token-urls-kept.tf.fragment`,
ADR-0217 and `api-changes-pt-10a7.md` go, the two flags leave
`database.tf`, the five types leave `resource-types.json` and the
fixtures and their fields leave `schema-fields.json`,
`time-fields.json` and `not-time.json`, the V29, V29b, V30 and V29c
entries leave `approved-values.json` and V22 returns to its one
entry, `audit` leaves `iam.json`, P16, P6's audit configs and P7's
named entries leave the engine and `policy.test.ts`, and the PT-10a7
lines of this file, the Roadmap, `infra/README.md`, `tests/README.md`,
the part 2 gap analysis and `TODO.md` go. Nothing applied needs
undoing.

## PT-10a8 — Our ClamAV image and the twelfth check

**Not applicable: no migration** (ADR-0218); no application or
database code, setting or route changes, nothing applied, deployed or
pushed; **now 12 checks**. No "Safe with the previous build" line is
due, since no migration is added.

**What changes.** A new image, `infra/clamav/Dockerfile`, with our
`clamd.conf` and its own ignore file; the `clamav-image` job; P9's
file half in the policy engine, and P7 reads the image's two files;
the owner's V31 and V32 on `infra/approved-values.json`
(`docs/api-changes-pt-10a8.md`).

**What changes at deploy.** Nothing: no environment runs the image
until PT-10a10's sidecar is applied at G1, under the owner's
authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration: `infra/clamav/`, ADR-0218 and `api-changes-pt-10a8.md` go,
the job leaves `ci.yml` and the image guard, the V31 and V32 entries
leave `approved-values.json`, P9 and P7's file entries leave the
engine and `policy.test.ts`, and the PT-10a8 lines of this file, the
Roadmap, `docs/architecture.md`, `infra/README.md`, `tests/README.md`,
the part 2 gap analysis and `TODO.md` go. Nothing applied needs
undoing.

## PT-10a9 — `production-mode` on our ClamAV image

**Not applicable: no migration** (ADR-0218, "Built in PT-10a9"); no
application or database code, setting or route changes, nothing
applied, deployed or pushed; **still 12 checks**. No "Safe with the
previous build" line is due, since no migration is added.

**What changes.** CI's `production-mode` job builds our ClamAV image
and runs clamd in the web container's network namespace, where the
web app scans on `127.0.0.1:3310`; the official image's stand-in
leaves that job, and the image guard's three stand-in rules hold the
new steps (`docs/api-changes-pt-10a9.md`).

**What changes at deploy.** Nothing: no environment runs the image
until PT-10a10's sidecar is applied at G1, under the owner's
authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration: `production-mode` gets the stand-in back, the guard's
rules and the new test go, as do `api-changes-pt-10a9.md`, ADR-0218's
"Built in PT-10a9" section and the PT-10a9 lines of this file, the
Roadmap, `infra/README.md`, `tests/README.md`, the part 2 gap analysis,
`architecture.md` and `TODO.md`. Nothing applied needs undoing.

## PT-10a10 — The web service with its ClamAV sidecar, behind `workloads`

**Not applicable: no migration** (ADR-0219). No application or
database code, setting or route changes. Nothing is applied, deployed
or pushed, and there are **still 12 checks**. No "Safe with the
previous build" line is due, since no migration is added.

**What changes.** `infra/tofu/web.tf` plans the web service and its
ClamAV sidecar when `workloads` is on, as CI's fixture sets it. The
policy engine holds them with P3, P9's plan half, P10 and P14, and
the owner's V1 to V6 are on the list
(`docs/api-changes-pt-10a10.md`).

**What changes at deploy.** Nothing yet. The first apply is G1's,
under the owner's authorization A2, with `workloads` off; the service
comes once its images and secret versions exist. Its ingress blocks
direct internet requests, and no load balancer or invoker grant
exists before PT-10a11.

**Rolling back** is a revert, allowed because this PR adds no
migration. The service, its eighteen inputs, the fixture's values,
`web-env.json`, the type's lists, the twelve entries, the rules and
their tests leave. So do `api-changes-pt-10a10.md`, ADR-0219 and the
PT-10a10 lines of this file, the Roadmap, `infra/README.md`,
`tests/README.md`, the part 2 gap analysis and `TODO.md`. Nothing
applied needs undoing.

## PT-10a11 — The load balancer: one global entrance, HTTPS only, the `run.app` address off

**Not applicable: no migration** (ADR-0219, "Built in PT-10a11"). No
application or database code, setting or route changes. Nothing is
applied, deployed or pushed, and there are **still 12 checks**. No
"Safe with the previous build" line is due, since no migration is
added.

**What changes.** `infra/tofu/load-balancer.tf` plans one global
external Application Load Balancer when `workloads` is on: HTTPS on
443 with a Google-managed certificate for `var.domain`, port 80 only
redirecting, no CDN, no backend bucket, logging off. The service's
`run.app` address and invoker check are off. P4 holds it, P13 admits
its global types alone, the preflight reads the backend service's
`backend` as no state backend, and the owner's V7 to V10 are on the
list (`docs/api-changes-pt-10a11.md`).

**What changes at deploy.** Nothing yet. The first apply is G1's,
under the owner's authorization A2, with `workloads` off. Once on,
the owner's DNS points `var.domain` at `web_address`, and Google
issues the certificate only after that resolves.

**Rolling back** is a revert, allowed because this PR adds no
migration. The load balancer, the service's two settings, the
output, the types' lists, the six entries, P4, P13's global list, the
preflight's one exception, the fragment and their tests leave. So do
`api-changes-pt-10a11.md`, ADR-0219's "Built in PT-10a11" section and
the PT-10a11 lines of this file, the Roadmap, `infra/README.md`,
`tests/README.md`, the part 2 gap analysis and `TODO.md`. Nothing
applied needs undoing.

## PT-10a12 — The migrate and ops jobs, each as its own account, images from the project's registry

**Not applicable: no migration** (ADR-0220). No application or
database code, setting or route changes. Nothing is applied, deployed,
run or pushed, and there are **still 12 checks**. No "Safe with the
previous build" line is due, since no migration is added.

**What changes.** `infra/tofu/jobs.tf` plans, with `workloads` on,
the jobs `vtv-migrate-job` and `vtv-ops-job`, each one task as its own
account, `DATABASE_URL` its one name, from its own secret by
reference. Neither stores a command or arguments, and neither has an
execution token, so no apply starts a run. P11 holds every image to a
digest in the project's own registry, and CI also plans and checks
the fixture with `workloads` off (`docs/api-changes-pt-10a12.md`).

**What changes at deploy.** Nothing yet. The first apply is G1's, with
`workloads` off. Once on, the migrate job runs the image's own
`migrate deploy` only when a person starts it; the release order is
PT-10a13's, and who may run the ops job is PT-10a12b's.

**Rolling back** is a revert, allowed because this PR adds no
migration. The jobs, the two inputs, the fixture's registry paths,
`jobs.json`, the type's lists, V12 to V15, P11, the job halves of P1,
P3, P6, P7 and P14, CI's second plan and their tests leave. So do
`api-changes-pt-10a12.md`, ADR-0220 and the PT-10a12 lines of this
file, the Roadmap, `infra/README.md`, `tests/README.md`, the part 2
gap analysis and `TODO.md`. Nothing applied needs undoing.

## PT-10a12b — The ops runners: run the ops job only, read only its own 7-year record

**Not applicable: no migration** (ADR-0220, "Built in PT-10a12b"). No
application or database code, setting or route changes. Nothing is
applied, deployed, run or pushed, and there are **still 12 checks**.
No "Safe with the previous build" line is due, since no migration is
added.

**What changes.** `infra/tofu/runners.tf` plans the runner role
`vtvOpsRunner` and, with `workloads` on, binds it to each of
`var.ops_runners` on `vtv-ops-job` alone, and gives each runner the
view `vtv-ops` alone by a conditioned `roles/logging.viewAccessor`.
`vtv-ops-records`, kept 2557 days, now holds the ops job's entries and
the view; `vtv-records` keeps the migrate job's and the break-glass
entries. P8 holds the run model and P6 the two bindings
(`docs/api-changes-pt-10a12b.md`).

**What changes at deploy.** Nothing yet. G1 applies, and proves the
permission names, the view's condition and that a run with overrides
is recorded.

**Rolling back** is a revert, allowed because this PR adds no
migration. The role, the two bindings, `vtv-ops-records` and its
sink, the narrowed `vtv-records` filter, the view's move, the two
types' lists, the V29 and V30 entries, P8, P6's runner lines and their
tests leave. So do `api-changes-pt-10a12b.md`, ADR-0220's "Built in
PT-10a12b" section and the PT-10a12b lines of this file, the Roadmap,
`infra/README.md`, `tests/README.md`, the part 2 gap analysis and
`TODO.md`. Nothing applied needs undoing.

## PT-10a13 — The release procedure, the bootstrap order and the G1 check list (targets, not in force until G1)

**Not applicable: no migration.** Documentation only: no application,
database or infrastructure code, setting, rule or route changes.
Nothing is applied, deployed, run or pushed, and there are **still 12
checks**. No "Safe with the previous build" line is due, since no
migration is added.

**What changes.** `docs/release-procedure.md` is the target order of
a release and of the first one: the migrate job runs from the
release's image, once, before the web revision, as "Running
migrations in production, and fixing forward" above already says,
with the owner's retries 0 (V14) and 1800 s (V15). It names the
roll-back floor, PT-2d's merge `4c218694`. `docs/g1-check-list.md`
lists what G1 proves (`docs/api-changes-pt-10a13.md`).

**What changes at deploy.** Nothing yet. G1 follows the procedure
under the owner's authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration. `docs/release-procedure.md`, `docs/g1-check-list.md`,
`docs/api-changes-pt-10a13.md`, the section appended to
`docs/operator-procedures.md` and the PT-10a13 lines of this file,
the Roadmap, `infra/README.md`, the part 2 gap analysis and `TODO.md`
leave. Nothing applied needs undoing.

## PT-10a14 — The engine's real-plan mode: a plan of real inputs can pass, a fixture value cannot

**Not applicable: no migration.** The policy engine gains a real-plan
mode, `--real` (ADR-0221); no application, database or OpenTofu code
changes, CI's call is unchanged, and there are **still 12 checks**. No
"Safe with the previous build" line is due, since no migration is
added.

**What changes at deploy.** Nothing yet. The release procedure's
engine step uses `--real` at G1, under the owner's authorization A2.

**Rolling back** is a revert, allowed because this PR adds no
migration. The engine's mode, its tests, ADR-0221,
`docs/api-changes-pt-10a14.md` and the PT-10a14 lines of this file,
the release procedure, the G1 check list, the Roadmap,
`infra/README.md`, `tests/README.md`, the part 2 gap analysis and
`TODO.md` leave. Nothing applied needs undoing.

## PT-10b1 — Two upload log lines for alerting: MALWARE_FOUND in the quarantine branch and IMAGE_NOT_PROCESSED in the image catch

**Not applicable: no migration.** The upload's completion writes two
new `WARNING` lines (ADR-0222); no database code, stored value, route,
OpenTofu code or CI step changes, and there are **still 12 checks**.
The production-mode job's log report, run by an unchanged step,
requires the one `MALWARE_FOUND` line its browser test causes.
No "Safe with the previous build" line is due, since no migration is
added.

**What changes at deploy.** The web app writes one line of the
component `assets` for each quarantine and each photo whose image
could not be processed. Nothing counts them before PT-10b4 and G1.
In CI, `tests/production/log-report.mjs` requires exactly one
`MALWARE_FOUND` line in the production-mode web log.

**Rolling back** is a revert, allowed because this PR adds no
migration. The two lines, their tests, the log report's
`MALWARE_FOUND` entry and its tests, ADR-0222,
`docs/api-changes-pt-10b1.md` and the PT-10b1 lines of this file,
`docs/SaaSOperations.md`, the Roadmap, the part 2 gap analysis and
`TODO.md` leave. Nothing stored needs undoing.

## PT-10b2 — The three monitoring resource types allowed and fully classified; the Monitoring API enabled

**Not applicable: no migration.** No database code, stored value,
route, app code or CI step changes, and there are **still 12 checks**.
The policy engine admits the alert policy, the log-based metric and
the notification channel, and the code enables
`monitoring.googleapis.com` (ADR-0223). No "Safe with the previous
build" line is due, since no migration is added.

**What changes at deploy.** Nothing: nothing is applied before G1,
and no monitoring resource is declared. In CI, the `infrastructure`
job plans the eleventh API; no fragment is added.

**Rolling back** is a revert, allowed because this PR adds no
migration. The three types, the eleventh API, the regenerated field
list and the classification, P7's rule text, the tests and fixtures,
ADR-0223, `docs/api-changes-pt-10b2.md` and the PT-10b2 lines of this
file, `infra/README.md`, `tests/README.md`, `docs/architecture.md`,
the Roadmap, the part 2 gap analysis, `docs/release-procedure.md`,
`docs/g1-check-list.md` and `TODO.md` leave. Nothing applied
needs undoing.

## PT-10b3 — Alert recipients as an input and email notification channels, with P17.1 and the items moved from PT-10b2

**Not applicable: no migration.** No database code, stored value,
route, app code or CI step changes, and there are **still 12 checks**.
The code gains the input `alert_recipients` and one email channel per
recipient with `workloads` on, and the engine P17.1, the uptime check
and the snooze as triggers, P2's `sensitive_labels` and P13's text
(ADR-0223, "Built in PT-10b3"). No "Safe with the previous build" line
is due, since no migration is added.

**What changes at deploy.** Nothing: nothing is applied before G1.
G1's input file gains `alert_recipients`, the owner's answer to Q1;
a real plan holding those addresses is personal data
(`docs/release-procedure.md`). In CI, the `infrastructure` job plans
two fake channels and runs two more fragments.

**Rolling back** is a revert, allowed because this PR adds no
migration. The input, the channels, `monitoring.json`, P17, the
triggers, P2's field, P13's text, the tests, fixtures and fragments,
ADR-0223's appended section, `docs/api-changes-pt-10b3.md` and the
PT-10b3 lines of this file, `infra/README.md`, `tests/README.md`,
`docs/release-procedure.md`, `docs/architecture.md`, the Roadmap, the
part 2 gap analysis and `TODO.md` leave. Nothing applied needs
undoing.

## PT-10b4 — Six project-scoped log-based counters M1 to M6 for the upload path, P17.2 and P17.3, and a test that their source lines exist

**Not applicable: no migration.** No database code, stored value,
route, app code or CI step changes; **still 12 checks**. The code
gains six log-based counters with `workloads` on and the engine P17.2
and P17.3 (ADR-0223, "Built in PT-10b4"). No "Safe with the previous
build" line is due, since no migration is added.

**What changes at deploy.** Nothing is applied before G1. In CI, the
`infrastructure` job plans six more resources with `workloads` on.

**Rolling back** is a revert, allowed because this PR adds no
migration: the counters, `monitoring.json`'s `metrics`, P17.2 and
P17.3, the tests, the fixture and this PR's documents leave. Nothing
applied needs undoing.

## PT-10b5 — Engine checks P17.4 to P17.6 for alert policies, on fixture policies only

**Not applicable: no migration.** No database code, stored value,
route, app code or CI step changes; **still 12 checks**. The engine
gains P17.4 to P17.6 for alert policies, and `monitoring.json` an
empty `policies` map, keyed by address (ADR-0223, "Built in PT-10b5").
No "Safe with
the previous build" line is due, since no migration is added.

**What changes at deploy.** Nothing is applied before G1, and no
policy is declared. In CI, the `infrastructure` job plans one more
negative fragment, `log-match`, which P17 alone must refuse.

**Rolling back** is a revert, allowed because this PR adds no
migration: P17.4 to P17.6, the empty list, the fragment, the tests and
this PR's documents leave. Nothing applied needs undoing.

## PT-11a1 — First-deployment check suite: runner, on/off gate, report and probe

**Not applicable: no migration.** No database code, stored value,
route or CI step changes; **still 12 checks**. The code gains the
first-deployment run's gate, report and runner in `apps/ops`, and the
probe's subpath in `@app/storage` (ADR-0225). No "Safe with the
previous build" line is due, since no migration is added.

**What changes at deploy.** Nothing. No image bundles the new files:
the ops image bundles `provision-subscription.ts` alone, and nothing
runs the suite before PT-11a5's entry and image.

**Rolling back** is a revert, allowed because this PR adds no
migration: the three files, the probe, the subpath, the dependency,
the guards' entries and this PR's documents leave. Nothing applied
needs undoing.

## PT-11b1 — Prisma's TLS behaviour measured in the database job

**Not applicable: no migration.** No database code, stored value or
route changes; **still 12 checks**. The `database` job gains two
steps: two PostgreSQL servers of its own image that take TLS alone,
with certificates made at the job's start, and `pnpm run test:dbtls`,
which pins what Prisma 5.22.0 verifies (ADR-0226). F8 applies the
migrations to one of those servers, a throwaway of the job. No "Safe
with the previous build" line is due, since no migration is added.

**What changes at deploy.** Nothing. No image, address or setting of
a deployed container changes; the addresses' form is PT-11b2 and
PT-11b3's.

**Rolling back** is a revert, allowed because this PR adds no
migration: the two steps, the certificate script, the test, its
configuration, the guard's entry and this PR's documents leave.
Nothing applied needs undoing.

## PT-11b7 — A ClamAV outage in the production-mode job

**Not applicable: no migration.** No database code, stored value or
route changes; **still 12 checks**. No "Safe with the previous build"
line is due, since no migration is added. **No API change**, so no
`docs/api-changes-pt-11b7.md`: not applicable. No ADR: the CTO's
decisions give PT-11b7 none (section 2's split table; C-14 for the
step), and none of the choices below changes a rule.

**What the job does now.** After "Run the browser through the front",
three steps:

1. "Stop our clamd, then send a photo": `docker stop clamd`; it
   asserts that readiness answers `200` with its five checks, each
   ok, as at the first check (it asks the database and the storage,
   never clamd), and that the web
   app's connect to `127.0.0.1:3310` ends `ECONNREFUSED`; then
   `pnpm run test:scanner-outage --grep @scanner-down`.
2. "Start our clamd again": `docker start clamd`, then the first
   start's wait word for word (200 tries a second apart, an 8-minute
   step) but reading `docker logs --since` the time taken just before
   the start, as a restarted container keeps its earlier log (F8);
   then the first start's freshclam and namespace checks.
3. "Check the photo again with clamd back": the `@scanner-back` run,
   then the signed-in state's file is deleted whatever the run's
   outcome. "Stop the stand-ins" deletes the job's folder as before.

`@scanner-down` sends one PNG to the Property the browser spec made
and asserts: the completion answers `FAILED`, "Malware scan could not
be completed", `sendAgain` false; the panel shows it failed with Retry
and not ready; after a reload the Property page lists it `FAILED`,
none `READY`, and its `Photos (used/limit)` count is unchanged; the
emulator holds its `original.bin` alone, equal to the bytes sent; the
link route refuses both variants, `422` "Asset is not available for
download". `@scanner-back` sends, from the Property page, the request
the panel's Retry sends for such a photo (the completion route, no
file, no new link; never the retry route, which deletes the
original), and asserts `READY` at 640×480, the count one higher, two
derived objects beside the original, and a thumbnail link signed.

**The signed-in state.** The browser spec's last step saves it to
`signed-in.json` in the job's own folder (`$RUNNER_TEMP/rd11`, mode
`0700`), mode `0600`, written once, outside `playwright-report/`, its
session listed for the log check. Both outage runs load it and sign
in no more, so "Hold the sign-in limit" still counts the browser
spec's sign-ins alone. The photo's ids pass in `scanner-outage.json`
beside it.

**Two configurations.** `playwright.production.config.ts` gains
`grepInvert: /@scanner-/`, so the default run excludes both tags.
Playwright 1.56.1 applies a configuration's `grepInvert` under the
command line's `--grep` too: on the build machine,
`pnpm run test:production --grep @scanner-down --list` printed "No
tests found" and exited 1. So the outage runs use
`playwright.scanner-outage.config.ts`, the production configuration
for `scanner-outage.spec.ts` alone without `grepInvert`, through the
script `test:scanner-outage`; `--list` with each tag printed one test.

**The log report** requires one `WARNING` line of component
`malware-scan` with code `ECONNREFUSED` and M1's message "A malware
scan could not be completed", as it requires the quarantine line;
any other `malware-scan` warning still fails it, and the quarantine
line stays required exactly once, so no `MALWARE_FOUND` may come of
the outage.

**No new number.** Each run's step takes the browser step's 20
minutes; the restart takes the first start's 8 minutes, 200 tries and
1 s; readiness is asked with the database outage step's
`--max-time 20`. The job's 60 minutes stay. The build machine has no
Docker daemon, so these steps have not run: CI's run of this PR is
their first, and its step times are recorded from it, not here.

**What changes at deploy.** Nothing. No image, setting or deployed
container changes.

**Rolling back** is a revert, allowed because this PR adds no
migration: the three steps, the spec, the second configuration and
script, the saved state, the log report's line, the guards' entries
and this PR's documents leave. Nothing applied needs undoing.

## PT-11a2 — PUT twice and first-wins write on the emulator

**Not applicable: no migration.** No database code, stored value or
route changes; **still 12 checks**. No "Safe with the previous build"
line is due, since no migration is added. The package interfaces that
change are in `docs/api-changes-pt-11a2.md`. No ADR: the CTO's
decisions give PT-11a2 none (section 2's split table), and the choices
below apply ADR-0225's frame and calls C-3 to C-5 and C-16. The probe's
two lists add to C-3's closed list of probe functions, as S15's CL0 and
the plan's CL1 require; the CTO kept them (`TODO.md`, "The probe
lists outside the run's prefix once"). PT1's `fail` for an
organization policy and LP3's missing status depart from plan rows;
the CTO kept both in decisions.md's amendment of 2026-12-07. These
decided choices and the open ones are in `TODO.md`, "Open in PT-11a2".

**The checks** (`apps/ops/src/first-deployment/checks.ts`), in the
order `FIRST_DEPLOYMENT_CHECKS` lists them:

| Check | What it does | Outcome |
|---|---|---|
| CL0 | counts the objects listed under `g1-checks/` | `observed`, `leftovers` |
| LP3 | reads a key never written | `pass` when absent |
| LP4 | deletes a key never written | `pass` when it ends |
| PT1 | create-only write, then the probe's second | `pass`: `412`, `conditionNotMet`, first bytes kept |
| PT2 | create-only write, delete, write again | `observed`, both kinds and the bytes kept |
| WF1 | eight first-wins writes of files, one key | `pass`: one stored, seven already stored or a transport code, the winner's bytes |
| CL1 | deletes every key listed under the run's prefix | `pass` when the list is then empty |

Any outcome of PT1, WF1, LP3 or CL1 other than its pass is `fail`;
a check that throws is `error`, as ADR-0225 prints it. The transport
codes WF1 counts are the eight `E` codes of `report.ts`'s list
(ADR-0225); F22 names `transportCode`, whose other codes WF1 counts as
`other` (`TODO.md`, "WF1 counts eight transport codes").

**No new number.** The probe's lists are asked as the adapter's list
is, with `GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS` (C-16). The objects
are 2 to 16 bytes; the test takes `vitest.gcs.config.ts`'s 30 s.

**What was run.** `first-deployment.gcs.test.ts` ran on the build
machine against `fake-gcs-server` 1.56.1, the version CI's `storage`
job pins, built with Go 1.26.11 from the machine's Go module cache
with downloads turned off, on `127.0.0.1:4443` with the memory
backend: both tests passed. CI's `storage` job runs it in
`pnpm run test:gcs` with no workflow change.

**What changes at deploy.** Nothing. No image, setting or deployed
container changes.

**Rolling back** is a revert, allowed because this PR adds no
migration: the checks, their tests, the probe's two lists, the
guards' entries and this PR's documents leave. Nothing applied needs
undoing.

## PT-11a3 — Resumable upload precondition on the emulator

**Not applicable: no migration.** No database code, stored value or
route changes; **still 12 checks**. No "Safe with the previous build"
line is due, since no migration is added. The package interfaces that
change are in `docs/api-changes-pt-11a3.md`. No ADR: the CTO's
decisions give PT-11a3 none (section 2's split table), and the choices
below apply ADR-0161, ADR-0225's frame and calls C-3, C-5 and C-16.
The choices the plan left open are in `TODO.md`, "Open in PT-11a3",
with the CTO's calls of 2026-12-08.

**Split at the named seam.** The decisions' row holds RP1 to RP6b, WF2
and WF3. Past the 800 changed lines at which a PR splits, RP3 to RP6b,
with the probe's status query, single cancel and wrong-MD5 last chunk
they need, move to PT-11a3b, and WF2 and WF3 move to PT-11a3b by the
CTO's order at the named seam. The PR was 1,060 changed lines then.

**The checks** (`apps/ops/src/first-deployment/checks.ts`), in the
order `FIRST_DEPLOYMENT_CHECKS` lists them after WF1:

| Check | What it does | Outcome |
|---|---|---|
| RP1 | uploads A and B on one key, by the staging sink's client: A1, A2, B1, B2, B completed, A completed | `pass`: B stored, A refused for its precondition, B's bytes read |
| RP1b | upload A, first part sent; create-only write; A completed | `pass`: the write stores, A refused, the write's bytes read |
| RP2 | resumable start on a stored key | `observed`: its status and `location` |
| CL1 | one cancel to each session the probe holds, then deletes the run's keys | `pass` when each cancel is answered as one, no start's `Location` was refused, and the list is then empty |

**No new number.** The resumable start and each cancel are given
`GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS`, as the adapter's are; a chunk
carries bytes and is given none (C-16). RP1's and RP1b's parts are
256 KiB, the adapter's own constant (F2).

**What was run.** `first-deployment.gcs.test.ts` ran on the build
machine against `fake-gcs-server` 1.56.1, the version CI's `storage`
job pins, built with Go 1.26.11 from the machine's Go module cache
with downloads turned off, on `127.0.0.1:4443` with the memory
backend: both tests passed, RP1 and RP1b among them. After review,
with RP1 and RP1b on the staging sink's client, it was run again the
same way and both passed. After WF2 and WF3 moved to PT-11a3b, it
was run again the same way and both passed, CL1 deleting six
objects. CI's `storage` job runs it in `pnpm run test:gcs` with no
workflow change.

**What changes at deploy.** Nothing. No image, setting or deployed
container changes.

**Rolling back** is a revert, allowed because this PR adds no
migration: the checks, the probe's steps, the shared session rule (the
adapter's own again), their tests, the guard's entries and this PR's
documents leave. Nothing applied needs undoing.

## PT-11a3b — Resumable steps and racing writes on the emulator

**Not applicable: no migration.** No database code, stored value or
route changes; **still 12 checks**. No "Safe with the previous build"
line is due, since no migration is added. The package interfaces that
change are in `docs/api-changes-pt-11a3b.md`. No ADR: the CTO's
decisions give PT-11a3's row none, and the choices below apply
ADR-0160, ADR-0161, ADR-0225's frame, calls C-3, C-5 and C-16, and the
CTO's calls of 2026-12-08 on PT-11a3. The choices the plan left open
are in `TODO.md`, "Open in PT-11a3b", each with the CTO's call of
2026-12-08.

**Split at the named seam.** The CTO's amendment of 2026-12-08 moves
RP3 to RP6b, WF2 and WF3 here, under the ~800 rule. RP3 to RP6b, with
the probe's three steps, came to about 650 changed lines with their
documents. WF2 and WF3 as PT-11a3 first had them are the 192 lines of
code its commit `ddcf65c6` removed; with their documents, about 230
more, an estimate, not a build, passing 800. They move to
**PT-11a3c**, this PR's named seam, so its title's racing writes are
not in it.

**The checks** (`apps/ops/src/first-deployment/checks.ts`), after RP2
and before CL1, each on a session the probe opens at its own key:

| Check | What it does | On `google` | On `emulator` |
|---|---|---|---|
| RP3 | last chunk with a wrong MD5 | `pass`: `400`, nothing stored | `not-measurable` |
| RP4 | 256 KiB chunk, then a status query | `observed`: status, `Range`, stored | `not-measurable` |
| RP5 | first chunk of 1,000 bytes | `observed`: status, `Range` | `not-measurable` |
| RP6 | 256 KiB chunk, cancel, last chunk | `pass`: `499`, a `4xx`, nothing stored | `not-measurable` |
| RP6b | 256 KiB chunk, create-only write, last chunk, cancel after a `412` | `observed` | `observed` |

A start that opens no session is `fail` with its status and
`location: false`. On the emulator each line still carries what it
answered; plan section 4.4's CI column reads RP3 to RP6 as not
measurable. RP6b records the `DELETE` after a last chunk refused `412`
(F19).

**No new number.** The status query and the cancel are given
`GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS`, as the adapter's questions
are; a chunk carries bytes and is given none (C-16). The parts are the
adapter's 256 KiB constant; RP5's 1,000 bytes are the size the
PT-11a3 lab script measured.

**What was run.** `first-deployment.gcs.test.ts` ran on the build
machine against `fake-gcs-server` 1.56.1, the version CI's `storage`
job pins, built with Go 1.26.11 from the machine's Go module cache
with downloads turned off, on `127.0.0.1:4443` with the memory
backend: both tests passed. It saw a wrong-MD5 last chunk `200` and
stored; a status query after 262,144 bytes `200`, finishing the
object, with `Range: bytes=0-262144`, one byte more; a 1,000-byte
chunk `308` with `bytes=0-999`; a cancel `499`, then a last chunk
`200`, stored; and after a last chunk refused `412`, a cancel `499`.
CL1 cancels RP2's and RP5's sessions and deletes ten objects. CI's
`storage` job runs it in `pnpm run test:gcs` with no workflow change.
Mutations (`pt11/lab/PT-11a3b/`, outside the repository): 36, each
applied alone with the unit and emulator tests run; 35 caught, and the
36th, RP3 passing whatever is stored, after a unit case was added.

**What changes at deploy.** Nothing. No image, setting or deployed
container changes.

**Rolling back** is a revert, allowed because this PR adds no
migration: the five checks, the probe's three steps, their tests and
this PR's documents leave. Nothing applied needs undoing.

## PT-11a3c — Racing writes WF2 and WF3 on the emulator

**Not applicable: no migration.** No database code, stored value or
route changes; **CI still runs 12 checks**. No "Safe with the previous
build" line is due, since no migration is added. The package interfaces that
change are in `docs/api-changes-pt-11a3c.md`. No ADR: the CTO's
decisions give PT-11a3's row none, and this PR takes no new decision;
it applies ADR-0160, ADR-0225's frame, calls C-3, C-5 and C-16, F22,
and the CTO's calls of 2026-12-08 on PT-11a3 and PT-11a3b. ADR-0227
stays free. The choices the plan left open are in `TODO.md`, "Open in
PT-11a3c".

**What it restores.** WF2 and WF3 as PT-11a3's first build had them,
removed by its commit `ddcf65c6` at the CTO's split and moved here by
PT-11a3b's named seam: the two checks, the probe's `putWithWrongMd5`,
`whenRefused` and `REFUSED_WRITE_BYTES`, and their tests, adapted to
the probe PT-11a3b left. WF3 was the named seam of this PR and was not
needed: the PR stays under the ~800 rule.

**The checks** (`apps/ops/src/first-deployment/checks.ts`), after WF1
and before RP1, plan section 4.3's order:

| Check | What it does | On `google` | On `emulator` |
|---|---|---|---|
| WF2 | create-only write, three bytes, a wrong MD5 | `pass`: `400`, nothing stored | `not-measurable` |
| WF3 | create-only write of 8 MiB to a stored key | `observed`: `early` | `observed` |

WF2's rule is narrow: any answer but `400` with nothing stored fails.
On the emulator its line still carries what it answered, as RP3's
does. WF3's `early` is `true` when its answer came before the request
had read its whole body, `false` when after, and `unknown`, with no
status, when it ended with one of `report.ts`'s eight transport codes
(F22). Neither opens a session; CL1 deletes their keys with the rest.

**No new number.** Both writes carry bytes and are given no limit, as
the adapter's are (C-16). WF3's 8 MiB is the size of the plan's
largest object, streamed with no MD5 in 256 KiB pieces (the resumable
chunk quantum), unlike the worker's create-only write, which streams
its file and sends its MD5. WF3's question, whether `412` comes before
the body, does not turn on the hash.

**What was run.** `first-deployment.gcs.test.ts` ran on the build
machine against `fake-gcs-server` 1.56.1, the version CI's `storage`
job pins, built with Go 1.26.11 from the machine's Go module cache
with downloads turned off, on `127.0.0.1:4443` with the memory
backend: both tests passed. It saw WF2's write answered `200` and its
key stored, and WF3's answered `412` after the request had read its
whole body (`early: "false"`); CL1 deletes twelve objects. A script
outside the repository (`pt11/lab/PT-11a3c/measure-emulator.mjs`)
read that WF2's key then held its three bytes, and that WF3's key
still held the one byte written first. CI's `storage` job runs the
test in `pnpm run test:gcs` with no workflow change.
Mutations (`pt11/lab/PT-11a3c/`, outside the repository): 26 on the
build, all caught in one full run; after review added three assertions,
the 26 and three more, 29, each applied alone to the working tree
with the first-deployment and `google-cloud-storage` unit tests and
the emulator tests run and the file restored, all 29 caught in one
full run.

**What changes at deploy.** Nothing. No image, setting or deployed
container changes.

**Rolling back** is a revert, allowed because this PR adds no
migration: the two checks, the probe's two writes, their tests and
this PR's documents leave. Nothing applied needs undoing.

## PT-11a4 — Streamed reads and least privilege on the emulator

**Not applicable: no migration.** No database code, stored value or
route changes; **CI still runs 12 checks**. No "Safe with the previous
build" line is due, since no migration is added. The package interfaces
that change are in `docs/api-changes-pt-11a4.md`. No ADR: the CTO's
decisions give PT-11a4's row none, and this PR takes no new decision;
it applies ADR-0156, ADR-0157, ADR-0225's frame, calls C-3, C-5 and
C-16, F3, F4, F5 and S16, and the CTO's calls of 2026-12-08. ADR-0227
stays free. The choices the plan left open are in `TODO.md`, "Open in
PT-11a4", each ticked with the CTO's call of 2026-12-08.

**The named seam was used.** SR1 to SR4, LP1 and LP2 with their probe
functions, tests and the emulator test came to 833 changed lines
before any document, past the ~800 rule, so the PR stops at its named
seam: TK1 to TK4, the token facts in `access-token.ts` and the
metadata stand-in's email path move to **PT-11a4b**, unbuilt.

**The checks** (`apps/ops/src/first-deployment/checks.ts`): LP1 and LP2
after CL0, SR1 to SR4 after RP6b and before CL1, plan section 4's
order. The list holds twenty-three.

| Check | What it does | On `google` | On `emulator` |
|---|---|---|---|
| LP1 | permission test, 64 names | `pass`: the four held alone | `not-measurable` |
| LP2 | bucket metadata read | `pass`: `403`, `STORAGE_FORBIDDEN` | `not-measurable` |
| SR1 | read pinned to a generation written over | `pass`: `404`, or old bytes | `pass` |
| SR2 | overwrite, then delete, mid-read | `pass`: old bytes, or cut | `pass` |
| SR3 | keys the size question names | `observed` | `not-measurable` |
| SR4 | bytes 100 to 199, pinned | `observed` | `observed` |

LP1 prints counts (`asked`, `held`, `missing`, `surplus`), never a
name; G1-07 still reads the policies. LP2's reason is observed. SR2
reads through the adapter's `readObject`; it passes when each read is
every old byte (`whole`) or old bytes alone then the read's own error
with one of the adapter's codes (`cut`, the code printed), and fails on
any other byte, a clean end short of the size, no read, or a cut whose
code is `other`, `CONFIGURATION_ERROR`, `INTERNAL_ERROR` or
`FACTS_REFUSED`. An overwrite or a delete that fails is the line's
`error`, never a cut. `overwriteAt` and `deleteAt` are the bytes the
read had handed over when the change was made.

**The run's writes under `g1-checks/`** (the CTO's binding call of
2026-12-08): every byte any write of the run sends, stored or refused,
with WF3's 8 MiB counted as if stored, is 23 MiB and 2,153 bytes
(24,119,401 bytes), under Q1's 24 MiB (25,165,824) by 1,046,423 bytes.
It is 8 MiB (WF3), twelve 256 KiB chunks, 3 MiB (RP1 four, RP1b two,
RP3 one, RP4 one, RP6 two, RP6b two), 12 MiB (SR2's two 6 MiB
objects), and 2,153 bytes of small writes (PT1 6, PT2 4, WF1 128, WF2
3, WF3's first write 1, RP1b 2, RP2 1, RP5 1,000, RP6b 1, SR1 6, SR3 1,
SR4 1,000). It is counted by hand from `checks.ts`, not measured.
SR2's second read is of the bytes its overwrite stored, so SR2 writes
two objects, not three; three 6 MiB objects would pass the bound.

**What was run.** `first-deployment.gcs.test.ts` ran on the build
machine against `fake-gcs-server` 1.56.1, the version CI's `storage` job
pins (PT-11a3's build, Go 1.26.11), on `127.0.0.1:4443` with the memory
backend: both tests passed, and the whole `test:gcs` set passed five
times in a row on the first commit and again after the review fix
changed SR2's read. It saw the permission test answered `404` (LP1), the
bucket read `200` (LP2), a generation written over `404` (SR1), each of
SR2's reads stream every old byte to the end after its change, `fields`
not applied, 15 keys beyond the three asked (the answer names no
`contentEncoding`) (SR3), and the range `206` with `bytes 100-199/1000`
and a length of 100 (SR4); CL1 deletes fifteen objects. SR2's
`overwriteAt` and `deleteAt` vary from run to run; the test requires
each above 0 and below 6 MiB, which says the change was made before the
read had every byte, not that the emulator had not yet sent them. A
script outside the repository (`pt11/lab/PT-11a4/measure-emulator.mjs`)
read the same answers, SR2's aside. CI's `storage` job runs the test in
`pnpm run test:gcs` with no workflow change. Mutations
(`pt11/lab/PT-11a4/`, outside the repository): 39, each applied alone to
the working tree with the first-deployment and `google-cloud-storage`
unit tests and the emulator tests run and the file restored, all 39
caught in one full run. Review added two unit tests (SR2's failing
overwrite and delete; SR2's cut codes), one row in the permission test's
refusal table (an array body) and seven mutations for them; the 39 (one
moved to the fixed text) and the seven, 46, were run again the same way,
all 46 caught in one full run. No test was added after it.

**Gap analysis: not applicable.** `docs/gap-analysis.md` is Phase 0's
and no PT-11 milestone amends it; PT-11's gap analysis is the plan's,
outside the repository.

**What changes at deploy.** Nothing. No image, setting or deployed
container changes.

**Rolling back** is a revert, allowed because this PR adds no
migration: the six checks, the probe's four functions, their tests and
this PR's documents leave. Nothing applied needs undoing.

## PT-11a4b — The token checks on the emulator

**Not applicable: no migration.** No database code, stored value or
route changes; **CI still runs 12 checks**. No "Safe with the previous
build" line is due, since no migration is added. The package interfaces
that change are in `docs/api-changes-pt-11a4b.md`. No ADR: the CTO's
decisions give this row none; it applies ADR-0158, ADR-0225's frame,
calls C-3, C-5 and C-16, F6, F21, S17, S18 and B-8, and the CTO's
amendment of 2026-12-08. ADR-0227 stays free. The choices the plan
left open are in `TODO.md`, "Open in PT-11a4b".

**The checks** (`apps/ops/src/first-deployment/checks.ts`): TK1 to TK4
after SR4 and before CL1, plan section 4's order. The list holds
twenty-seven.

| Check | What it does | On `google` | On `emulator` |
|---|---|---|---|
| TK1 | account by name, then a list with the token | `pass` on `200` | `not-measurable` |
| TK2 | held token's time left, scopes | `observed` | `not-measurable` |
| TK3 | `/etc/resolv.conf`: counts, `ndots` | `observed` | `observed` |
| TK4 | a token that ends (B-8) | `not-run` | `not-run` |

TK1 prints `account` as `vtv-web-run`, `other` or `unanswered`, never
the email. TK2 prints `expiresInSeconds`, the seconds left on the
token the metadata server holds and hands back (ADR-0158), its full
lifetime only when just made, and, when the scopes path answers, three
booleans and a count of others, else `scopes: "not-measurable"` (F6);
no rule decides it (S17). TK3 prints
`ndots`, `searchDomains`, `searchFirst` and `file`, never a name. The
metadata server is asked on Google's origin alone, with the token
request's own 3-second limit; no new limit or wait. The checks write
nothing: the run's writes stay 24,119,401 bytes, under Q1's 24 MiB.

**The stand-in.** `tests/production/metadata-server.mjs` answers the
email path, asked with Google's flavor, with `vtv-web-run@rd11.test`;
`production-mode` still checks only its token lines and that no
`Authorization` came. It also logs `{"listening":true}` once it
listens, which `metadata-server.test.ts` waits for, with no poll and
no timer; that test runs it at a port found free on `127.0.0.1` (it
listens on every interface, as in the job) and asks it with
`access-token.ts`'s two functions, as the probe calls them, and a
`POST` to the email path, answered `404`.

**What was run.** `first-deployment.gcs.test.ts` ran on the build
machine against `fake-gcs-server` 1.56.1 (PT-11a3's build), memory
backend, `127.0.0.1:4443`: both tests and the whole `test:gcs` set
passed. TK3's line is asserted against the machine's own file, read by
the same function. Mutations (`pt11/lab/PT-11a4b/`, outside the
repository): 37, each applied alone with the first-deployment,
`google-cloud-storage` and stand-in unit tests and the emulator tests
run and the file restored; 35 caught in the first full run. The two
missed (a `domain` line of two names; TK3 reading another file, which
the emulator test followed) gained a test row and a literal path, and
all 37 were caught in a second full run. In review, the email path
answering any method was missed; a `POST` row now catches it.

**Size.** Code and tests, the files outside Markdown, are 579 changed
lines (595 with `tests/README.md`), past the ~500 the CTO set; the
stand-in's test is 93 of them. No seam was used: TK3 and TK4 apart
would save about 120 lines and leave TK1 and TK2 without their
neighbours. With the documents the PR was 795, under 800, before
the CTO's calls of 2026-12-08 were recorded, which took it just past.

**Gap analysis: not applicable.** `docs/gap-analysis.md` is Phase 0's
and no PT-11 milestone amends it.

**What changes at deploy.** Nothing. No image, setting or deployed
container changes.

**Rolling back** is a revert, allowed because this PR adds no
migration: the four checks, the two token functions, the probe's two
functions, the stand-in's email path, their tests and this PR's
documents leave. Nothing applied needs undoing.

## PT-11a5 — The check image and its CI job

**Not applicable: no migration.** No database code, stored value or
route changes, so no "Safe with the previous build" line is due; **CI
now runs 13 checks**, `checks-image` the 13th. ADR-0227 records the
image, its entry and its job; the package interface that changes is
in `docs/api-changes-pt-11a5.md`; the choices it left open are in
`TODO.md`, "Open in PT-11a5", each ticked with the CTO's call of
2026-12-08.

**What was run.** On the build machine (Docker 29.9.2): the bundle by
the Dockerfile's own esbuild command and the image's own stage built on
it; the build stage could not run there (the machine's proxy re-signs
TLS), and the SBOM and the scan run first in CI. The job's four
checking steps ran on that image, each exit 0. Mutations
(`pt11/lab/PT-11a5/`, outside the repository): 45 to the code, each
caught in the last run, two only once a test ran the entry with the
gate open; eleven to the built image or its bundle, each caught by the
step that must catch it.

**Size.** Code and tests, the files outside Markdown, are 525 changed
lines, past the ~500: the job is 187 of them, its scan steps copied
word for word from the ops image's, and the test pins each new step's
commands. The named seam, the refusal runs, would save about 60 and
leave the refusals the decisions name untested. With the documents
the PR was 797 lines before the CTO's calls and is past 800 after
them.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
CI and infrastructure rows gain italic amendments;
`docs/gap-analysis.md` is Phase 0's.

**What changes at deploy.** Nothing: the image is built and scanned in
CI alone. **Rolling back** is a revert, allowed because this PR adds
no migration: the image, its entry, its job, their tests and this
PR's documents leave, and CI runs 12 checks again.

## PT-11a6 — The check image runs in production-mode

**Not applicable: no migration.** No database code, stored value or
route changes, so no "Safe with the previous build" line is due. CI
still runs 13 checks; `production-mode` gains two steps and the
emulator one setting, listed in `docs/api-changes-pt-11a6.md`. No ADR:
the decisions give this milestone none, and nothing here forces one.
The choices it left open are in `TODO.md`, "Open in PT-11a6", each
ticked with the CTO's call of 2026-12-08.

**What was run.** On the build machine (Docker 29.9.2): the check
image's own stage built on the bundle made by the Dockerfile's own
esbuild command, as in PT-11a5 (the build stage cannot run behind the
machine's TLS-re-signing proxy); the job's metadata stand-in and the
emulator started as the job starts them, with the job's authority and
leaf; then the new step, extracted from `ci.yml`, run seven times with
`bash -e`, each exit 0, its table equal to
`tests/production/check-image-outcomes.txt`. The web app, the browser
and the rest of the job were not run there. The table, the streams'
scan and the stand-in's lines are first run in CI, on GitHub's runner.

**Measured.** Every line prints `target: google` and `runtime:
cloud-run-job`, as C-2 reads; decisions' a6 line expects `runtime:
other`; by the CTO's call of 2026-12-08 C-2 stands, and the job, not
the line, tells the run from G1 ("Open in PT-11a6"). Ten
checks pass, eleven are observed, TK4 is not run, and five fail: F1's
four (LP2 with no IAM, WF2 and RP3 with the hash ignored, RP6 with a
cancel that cancels nothing) and LP1, for the same lack of IAM
(ADR-0156); exit 1, standard error empty. The stand-in was asked the token three
times, the email and the scopes once each, always with Google's
flavor and never with `Authorization`. On fake-gcs-server 1.56.1 a
resumable upload's `Location` follows the origin asked, set or not;
the external URL names only the links in an object's record, which
no code of ours reads (measured in review: unset, they name the
server's own address).

**Mutations** (`pt11/lab/PT-11a6/`, outside the repository): 40,
each caught. Thirty-two change the workflow, the table, the stand-in
or another file and must fail `container-images.test.ts`: a flag, the
network, the limits, the listed values, the exit, the table's rows and
summary, and the switch named in a config, a script, another step, the
job's env, the ops Dockerfile or an untracked file. Eight change the
step or the table and must fail the step itself, run against the
stand-ins: a disagreeing table, a listed word, no authority, no
execution name, no `/tmp`, and a fourth path, a credential or a second
email ask sent to the stand-in.

**Size.** Code and tests, the files outside Markdown, are 281 changed
lines, under the ~500; with the documents the PR is about 480. The
named seam, the name guard moving to PT-11a6b, was not needed.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
CI row gains an italic amendment; `docs/gap-analysis.md` is Phase 0's.

**What changes at deploy.** Nothing: the image runs against stand-ins
in CI alone. **Rolling back** is a revert, allowed because this PR
adds no migration: the two steps, the setting, the table, the tests
and this PR's documents leave.

## PT-11b2 — production-mode talks to its database over TLS

**Not applicable: no migration.** No database code, stored value or
route changes, so no "Safe with the previous build" line is due. CI
still runs 13 checks; `production-mode` gains a server, a network and
two steps, listed in `docs/api-changes-pt-11b2.md`. No ADR: the
decisions give this milestone none (ADR-0226 holds what Prisma
verifies). The choices it left open are in `TODO.md`, "Open in
PT-11b2", each ticked with the CTO's call of 2026-12-08.

**What was run.** On the build machine (Docker 29.9.2), with the
job's pinned PostgreSQL, emulator, Mailpit and Node.js images pulled
by digest through `mirror.gcr.io`: the web, migration and ops images'
own stages, built on what their build stages make, made on the host
(the web app by `pnpm --filter @app/web build`, the ops bundle by the
Dockerfile's own esbuild command, the Prisma folders copied as the
Dockerfiles copy them), with the host's CA bundle copied in for the
`ca-certificates` install, as the build stages and `apt-get` cannot
run behind the machine's TLS-re-signing proxy. Then these steps,
extracted from `ci.yml` and run with `bash -e`, each exit 0: the
settings, the stand-ins, the migrations, the bucket, the web app
behind the front, the server's log, the provisioning role, the two
new steps and the database outage. The ops image ran three times by
the spec's own argument list in place of the browser. Not run there:
the browser, our clamd, the check image, the sign-in limit, the
error and report steps and the whole log report; CI's run is the
first whole run, on GitHub's runner.
The review's one step change, the read step printing the plain
connection's error through `shown` in place of `cat`, was checked
with a scratch file, not against the stand-ins again.

**Measured.** Prisma 5.22.0 with the three parameters connects by
`db.rd11.test` (migrations applied, readiness 200, the ops role's
three runs). A plain connection is refused, "no encryption". The web
app's backends read `rd11|2|t` before the outage and `rd11|1|t` after
it; readiness recovered on its second try, and its warnings stayed
P1001. Against the unrelated authority's server the migrations exit 1
with `certificate verify failed ... (unable to get local issuer
certificate)`, the ops command 3 with P1011 and the web app 503 with
P1011 logged. The server logs each TLS connection as `SSL enabled
(protocol=TLSv1.3, cipher=TLS_AES_256_GCM_SHA384, bits=256)`.

**Mutations** (`pt11/lab/PT-11b2/`, outside the repository): 47, each
caught. Thirty-six change the workflow, the SQL file or the ops helper
and must fail `container-images.test.ts`. Ten change a step and must
fail it against the stand-ins: the SQL raising, a row or a log line
read the other way, a plain check asking for TLS, the own read sent
to the other server or a refused run sent to the job's own server,
another code expected. One
starts the other server with the job's own leaf: the step fails, as a
client that verified nothing would be let in.

**Size.** Code and tests, the files outside Markdown, are 473 changed
lines, under the ~500; with the documents the PR is about 700. The named
seam, the unrelated authority's runs moving to PT-11b2b, was not
needed.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
CI row gains an italic amendment; `docs/gap-analysis.md` is Phase 0's.

**What changes at deploy.** Nothing: the servers, leaves and
addresses are CI's alone. **Rolling back** is a revert, allowed
because this PR adds no migration.

## PT-11b3 — production refuses a database address that does not verify

**Not applicable: no migration.** No schema, stored value or route
changes, so no "Safe with the previous build" line is due. No ADR:
the decisions give this milestone none (ADR-0226 holds the facts the
rule rests on). The choices it left open are in `TODO.md`, "Open in
PT-11b3", each ticked with the CTO's call of 2026-12-08.

**What an operator's address must now hold.** In production,
`database-url-web`, `database-url-ops` and any address a worker is
given must hold `sslmode=require`, `sslaccept=strict` and `sslcert`
naming the absolute path of the database's CA file, each once, the
five TLS keys in lower case and unencoded; otherwise the web app, the
worker and the ops command refuse to start, naming the condition and
never the address. `database-url-migrate` is read by Prisma's CLI alone, which
no rule of ours reaches: a person checks it with
`check-database-address` (S7), which answers `ok` or `refused` and
opens no connection. The CA's file reaches Cloud Run in PT-11b4 and
PT-11b5; until then no deployed address can name it, and nothing is
deployed before G1.

**What was run.** `pnpm run typecheck`, `lint` and `test` on the
build machine; the ops command by `tsx` with a stand-in address on
port 1: with the three parameters and the machine's CA bundle it ends
`Not completed (P1001)`, exit 3; without them it prints the three
`Not started:` lines, exit 4. The images were not built or run on
the build machine, so the `web-image` and `ops-image` steps first run
in CI. No database
code changes, so `test:db` was not run.

**Mutations** (`pt11/lab/PT-11b3/`, outside the repository): 23 on
the rule, the schema, the ops check and the form check, and 7 on the
workflow's lines against `container-images.test.ts`; each was caught,
one (a fragment read as the query) only after its test was made
stricter.

**What changes at deploy.** A production start with an address that
does not verify is refused. **Rolling back** is a revert, allowed
because this PR adds no migration.

## PT-11b4 — The database CA's secret container and its readers

**Not applicable: no migration.** No schema, stored value, route or
application code changes, so no "Safe with the previous build" line
is due. ADR-0228 records the delivery: a tenth secret container,
`database-server-ca`, with no version in the code, read by the web,
migrate and ops accounts by the secret accessor role alone, and the
engine's changes to P2, P6, P8 and P12's fixture. The choices it
left open are in `TODO.md`, "Open in PT-11b4", each ticked
with the CTO's call of 2026-12-08.

**What was run.** `pnpm run typecheck`, `lint` and `test` on the
build machine, and the policy and preflight suites in `tests/infra/`.
OpenTofu is not on the build machine and no Docker daemon runs there,
so the `infrastructure` job's steps did not run: the fixture's
container and readers are written by hand as `tofu show -json` writes
the other bindings, and CI's offline plan, with `tofu fmt`, `validate`
and the new fragment's single-rule refusal, is their first run. No database
code or page changes, so neither `test:db` nor an end-to-end spec was
run.

**Mutations** (`pt11/lab/PT-11b4/`, outside the repository):
21 on the engine's new lines, the lists, the two OpenTofu files and the
fixture file, each applied alone against the policy suite. One, a
binding by a wider role counted as reading, survived the first run;
a case where the ops account's only binding on the CA is a wider role
was added, and it was caught. Review added three on the rule texts
of P2, P6 and P8, caught by a new case naming the CA in each. Each of
the 24 is caught.

**Size.** Code and tests, the files outside Markdown, are about 340
changed lines (about 255 without the hand-written plan fixture), under
the ~500; with the documents the PR is about 670. The named seam, the
P12 key and its tests moving to PT-11b4b, was not needed.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
infrastructure row gains an italic amendment; `docs/gap-analysis.md`
is Phase 0's.

**What changes at deploy.** Nothing is applied before G1. At G1 the
input file's `secret_versions` must name the CA's version, which a
deployer adds from standard input (PT-11b8). **Rolling back** is a
revert, allowed because this PR adds no migration.

## PT-11b5 — The database CA's read-only secret volume and mount

**Not applicable: no migration.** No schema, stored value, route or
application code changes, so no "Safe with the previous build" line
is due. ADR-0228 names this milestone's work; no new ADR. The web
service and the migrate and ops jobs each gain one secret volume of
`database-server-ca`, one item `server-ca.pem` at the version's
number from `secret_versions`, never `latest`, mode 292 (octal 0444)
for the volume and the item, mounted on the web container and each
job's one container at `/database-server-ca`, with no `sub_path`. P3
admits that volume and mount on those three alone and refuses any
other. The choices it left open are in `TODO.md`, "Open in
PT-11b5", each ticked with the CTO's call of 2026-12-08.

**What was run.** `pnpm run typecheck`, `lint` and `test` on the
build machine, and the policy and preflight suites in `tests/infra/`.
OpenTofu is not on the build machine and no Docker daemon runs there,
so the `infrastructure` job's steps did not run: the fixture's
volumes and mounts are written by hand as `tofu show -json` writes
the other blocks, and CI's offline plan, with `tofu fmt` and
`validate`, is their first run. No database code or page changes, so
neither `test:db` nor an end-to-end spec was run.

**Mutations** (`pt11/lab/PT-11b5/`, outside the repository): 16 on
the engine's new lines, the rule text, the two OpenTofu files and the
fixture file, each applied alone against the policy suite's PT-11b5
and PT-10a12 blocks. Each is caught.

**No negative fragment.** A fragment is a new file in a copy of the
root, so it can only declare a new resource; a new Cloud Run service
or job is refused by P1 (not the listed one) as well as by P3, and
CI requires one rule alone. F18's cases are the policy suite's, each
written and planned, as PT-10a12's sandbox and volume cases were.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
infrastructure row gains an italic amendment; `docs/gap-analysis.md`
is Phase 0's.

**What changes at deploy.** Nothing is applied before G1. From G1 the
web service and both jobs start only once the CA's version named in
`secret_versions` exists and the account can read it, as for their
other secrets; each address's `sslcert` names
`/database-server-ca/server-ca.pem` (PT-11b8 writes step 5).
**Rolling back** is a revert, allowed because this PR adds no
migration.

## PT-11b6 — The database server's CA mode, Google's shared CA

**Not applicable: no migration.** No schema, stored value, route or
application code changes, so no "Safe with the previous build" line
is due. ADR-0229 records the decision. The instance in
`infra/tofu/database.tf` writes `server_ca_mode =
"GOOGLE_MANAGED_CAS_CA"`, Google's shared CA, the owner's answer to
Q2 after PT-11b1 measured that Prisma's strict mode refuses a
certificate naming no host (ADR-0226). P15 requires the mode written
once as that constant and planned so, and refuses a CA pool. The
choices it left open are in `TODO.md`, "Open in PT-11b6", each
ticked with the CTO's call of 2026-12-08.

**What was run.** `pnpm run typecheck`, `lint` and `test` on the
build machine, and the policy and preflight suites in `tests/infra/`.
OpenTofu is not on the build machine, so the `infrastructure` job's
steps did not run: the fixture's mode is written by hand as
`tofu show -json` writes the other values, and CI's offline plan,
with `tofu fmt` and `validate`, is its first run. No database code or
page changes, so neither `test:db` nor an end-to-end spec was run.

**Mutations** (`pt11/lab/PT-11b6/`, outside the repository): 12 on
the engine's new lines, the rule text, `database.tf` and the fixture,
each applied alone against the policy suite's P15 and PT-11b6
blocks. Each is caught; one, the written check reading only the
first block, was caught only once a case of a second written block
was added.

**No negative fragment.** A fragment is a new file in a copy of the
root, so it can only declare a new resource; it cannot change the one
instance, and a second instance would test P15's count, not the
mode. The mode's cases are the policy suite's, written and planned,
as PT-10a12's and PT-11b5's were.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
infrastructure row gains an italic amendment; `docs/gap-analysis.md`
is Phase 0's.

**What changes at deploy.** Nothing is applied before G1. From G1 the
instance is created with the shared CA, which cannot be moved back to
the per-instance CA (inferred). Its server certificate names the
instance's DNS name, not its private IP (inferred), so no strict
address connects until PT-11b6b's private DNS name and PT-11b8's
addresses dialling it. The shared CA lasts about a year (inferred);
reading its end date at each release is PT-11b8's. **Rolling back** is a revert,
allowed because this PR adds no migration and nothing is applied.

## PT-11b6b — The database's private DNS name

**Not applicable: no migration.** No schema, stored value, route or
application code changes, so no "Safe with the previous build" line
is due. No new ADR: ADR-0229 chose the shared CA, and this milestone
builds the private name that choice needs (Q2, answered 2026-12-07).
`infra/tofu/dns.tf` declares one private Cloud DNS zone, seen from the
one network alone and named from the instance's `sql-psa.goog.` DNS
name, and one `A` record in it holding the instance's private IP;
`apis.tf` enables `dns.googleapis.com`, the twelfth API. P15 holds the
two, P13's text names them global, and P7 lists the record's `ttl` as
the owner's, none written. The choices it left open are in `TODO.md`,
"Open in PT-11b6b": six ticked with the CTO's call of 2026-12-08, the
TTL waiting on the owner.

**What was run.** `pnpm run typecheck`, `lint` and `test` on the
build machine, and the policy and preflight suites in `tests/infra/`.
OpenTofu is not on the build machine, so `tofu fmt`, `validate` and
the offline plan did not run, and the two types' schema was read from
the provider's source at its tag v8.12.0, not cut from an offline
schema; CI's `infrastructure` job is their first plan, and P7 refuses
any difference from the pinned schema either way. No database code or
page changes, so neither `test:db` nor an end-to-end spec was run.

**Mutations** (`pt11/lab/PT-11b6b/`, outside the repository): 25 on
the engine's new lines, each applied alone against the new block. 23
were caught at once. One, refusing an empty written expression that
held a constant beside its references, was caught once a case of a
name written as such a choice was added. One, the written network
count read as "more than one" in place of "not one", is equivalent:
no network written leaves no reference, which is refused already.
After review the written references were pinned exactly and the
planned address compared with the instance's; six more mutations,
including the five the review found surviving, were each caught.

**What changes at deploy.** Nothing is applied before G1. From G1's
first apply the zone and the record are created with the instance,
`workloads` on or off, once Cloud DNS is on (bootstrap step 2). With
no TTL written, the first apply plans none, and whether Cloud DNS
takes the record is not known (inferred); the TTL is the owner's to
give (`TODO.md`, "Open in PT-11b6b"). No address dials the
name before PT-11b8 writes the addresses' form. The zone costs a
small monthly sum (inferred). **Rolling back** is a revert, allowed
because this PR adds no migration and nothing is applied.

## PT-11a7 — The check job as code

**Not applicable: no migration.** No schema, stored value, route or
application code changes, so no "Safe with the previous build" line is
due. ADR-0230 records the decisions. `infra/tofu/jobs.tf` declares
`vtv-checks-job`, planned only with `workloads` and the new input
`first_deployment_checks` both on, as the web account, from the new
input `checks_image`, with the switch and the bucket's name alone, no
`vpc_access`, secret or volume, one task, `deletion_protection =
false`, and the owner's Q3 answer: no retry (V44) and 300 s (V45). The
input's own `validation` refuses it outside staging. The engine's P1,
the jobs' shape and P14 read the job from `jobs.json`. The choices it
left open are in `TODO.md`, "Open in PT-11a7".

**What was run.** `pnpm run typecheck`, `lint` and `test`, and
OpenTofu offline: OpenTofu 1.13.11 and the Google provider 8.12.0,
fetched from their releases and each checked by SHA-256 against CI's
pin, the release's list and the lock file's hash, ran under a user
namespace with no network and no credential. `tofu fmt -check`,
`validate`, and plans of the fixture (the job planned), with
`workloads` off and with the input off (no job), and with
`environment = "production"`, the input on (refused by the
validation, `workloads` on or off) and off; the engine on each plan
and on each of the twelve fragments' plans, each refused by its one
rule. The fixture's entries for the job were copied from that plan.
No database code or page changes, so neither `test:db` nor an
end-to-end spec was run.

**Mutations** (`pt11/lab/PT-11a7/`, outside the repository): 18 on
the engine's new lines, `jobs.json`, `jobs.tf`, `variables.tf`, the
owner's list and the C-7 guard's files, each applied alone against
its suite, and 11 more on the lines that pass the job's removal.
Each is caught.

**No negative fragment.** A fragment is a new file in a copy of the
root, so it can only declare a new resource, and P1 refuses a new
Cloud Run job as not on `jobs.json`; the job's refused shapes are the
policy suite's, written and planned, as PT-10a12's and PT-11b5's
were. The rest are PT-11a8's.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
infrastructure row gains an italic amendment; `docs/gap-analysis.md`
is Phase 0's.

**What changes at deploy.** Nothing is applied before G1. The input
file of every apply must name both inputs: OpenTofu refuses a plan
without them. With the input off no job exists; turned on in staging
for G1, the next apply creates the job and no apply runs it. Turned
off, the next plan destroys it, the job's delete alone, and the
engine passes that plan (ADR-0230 Decision 5), so step 8b's apply
removes it. Until PT-11a8, a real plan needs a real digest for
`checks_image` even with the input off. **Rolling back** is a revert,
allowed because this PR adds no migration and nothing is applied.

## PT-11a8 — The check job's engine rules

**Not applicable: no migration.** No schema, stored value, route,
application code or OpenTofu code changes, so no "Safe with the
previous build" line is due. No new ADR: ADR-0230 is merged, and its
"Not here" names these rules as this milestone's;
`docs/api-changes-pt-11a8.md` records them. P1 refuses `vpc_access` on
the check job, written or planned. Under `--real`, P12 refuses
`first_deployment_checks` on unless `environment` is `staging`, with
`workloads` on or off, and admits `checks_image`'s digest of zeros
while the job is not planned, `workloads` or the input planned off;
every other image input keeps ADR-0221 Decision 4's rule. The choices
it left open are in `TODO.md`, "Open in PT-11a8", each ticked with the
CTO's call of 2026-12-08; step 8b's input file holds zeros.

**What was run.** `pnpm run typecheck`, `lint` and `test`, and
OpenTofu offline, as for PT-11a7: OpenTofu 1.13.11 and the Google
provider 8.12.0, each checked by SHA-256 against CI's pin, the
release's list and the lock file's hash, under a user namespace with
no network and no credential. `tofu fmt -check` and `validate` pass.
On placeholder inputs that are no one's (the policy suite's real-plan
swap), the engine under `--real` passes staging with the input on, the
input off with the check image's zeros in staging and in production,
`workloads` off with every image's zeros, and the plan removing the
job, made from a hand-written state holding the job alone, with zeros
or a digest; it refuses the input on with zeros by P12, and
production with the input on, whose plans OpenTofu's validation marks
errored, by P12 (`workloads` on or off; on, P1 too, as the errored plan
holds no job). The base engine passed that errored plan with
`workloads` off. A lab copy of `jobs.tf` giving the job `vpc_access`
was refused by P1 alone, written and planned, in both modes. CI's two
plans pass and the twelve fragments are each refused by their one rule.
No database code or page changes, so neither `test:db` nor an
end-to-end spec was run.

**Mutations** (`pt11/lab/PT-11a8/`, outside the repository): 23 on
the engine's new lines, each applied alone with the policy suite run
whole, on the blobs the commit holds. 22 were caught at once; one
named an anchor twice and was not applied, and caught when rerun with
a unique one.

**No negative fragment.** A fragment is a new file in a copy of the
root and can only declare a new resource; a second job with
`vpc_access` meets P1, P6, P7 and P11 together, and production with
the input on is refused by OpenTofu before the engine runs. The cases
are the policy suite's.

**Gap analysis.** `docs/production-readiness-part2-gap-analysis.md`'s
infrastructure row gains an italic amendment; `docs/gap-analysis.md`
is Phase 0's.

**What changes at deploy.** Nothing is applied before G1. A real plan
with the check job not planned, the bootstrap's and production's, may
now hold the check image's digest of zeros; step 8b's may hold zeros
or G1's digest; a real plan with the input on outside staging is
refused by the engine as by OpenTofu; a check job given `vpc_access`
is refused. PT-11a9 writes which input file holds what. **Rolling
back** is a revert, allowed because this PR adds no migration and
nothing is applied.

## PT-12a1 — Upload lifecycle writes check the row's time stamp

**Not applicable: no migration.** No schema or stored value changes,
so no "Safe with the previous build" line is due. ADR-0231 records
the CTO's call C-1: every write of the upload path matches the row's
`updatedAt`, passed as its own argument, as well as its status. The
column is `timestamp(3)` and Prisma already writes it on every update,
so the compare needs no new column or index;
`docs/api-changes-pt-12a1.md` lists the changed signatures. The
choices it left open are in `TODO.md`, "Open in PT-12a1", each ticked
with the CTO's call of 2026-12-09.

**What was run.** `pnpm run typecheck`, `lint` and `test`, and
`pnpm run test:db` against a local PostgreSQL 16 with the migrations
applied, as the `database` job runs it, the new
`tests/integration/lifecycle-stamp.db.test.ts` included. With the
stamp taken out of the repository's `where` and of the check under the
lock, each of its seven tests failed. No page changes, so no
end-to-end spec was run.

**What changes at deploy.** No row is abandoned before PT-12a2. A
request whose photo another attempt wrote between its read and its next
write (a Retry writing it at `PENDING_UPLOAD` again, or a Complete
ending it at `FAILED` again) now answers the existing refusal, "This
asset changed or deletion was requested while the operation was in
progress", at that write, even when the row is back at the status it
read, instead of going on from its old snapshot, unless that other write
fell in the same millisecond as the write before it and so left the
stamp unchanged (ADR-0231 Decision 3). **Rolling back** is a revert,
allowed because this PR adds no migration.

## PT-12a2 — Uploads left unfinished are ended on the next upload request

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. ADR-0232 records the CTO's calls C-2 to
C-7 and the product owner's answers to Q1 and Q2 of 2026-12-09: the
three upload requests end the organization's photos left
`PENDING_UPLOAD`, `UPLOADED` or `SCANNING` for more than
`UPLOAD_ABANDONED_AFTER_SECONDS` (default 900) as `FAILED`, any original
kept, with one `asset.failed` entry each in the same transaction. The
statement reads `media_assets_organizationId_propertyId_status_idx`,
which migration 1 made; it needs no new column or index.
`docs/api-changes-pt-12a2.md` lists what changes; the choices it left
open are in `TODO.md`, "Open in PT-12a2", each ticked with the CTO's
call of 2026-12-09.

**What was run.** `pnpm run typecheck`, `lint` and `test`, and
`pnpm run test:db` against a local PostgreSQL 16 with the migrations
applied, as the `database` job runs it. A scratch database test, not
committed (the database tests are PT-12a3's), ran the statement in a
UTC and an `Asia/Tokyo` session, twice at once, and through the
service; the plan and times in ADR-0232 Decision 4 came from a seeded
organization on the same server. No page changes, so no end-to-end
spec was run.

**What changes at deploy.** The first upload request in each
organization after the deploy ends every photo stuck in those states
for more than 15 minutes, however old, with one entry and one
`UPLOAD_ABANDONED` warning each: an organization with many stuck rows
writes them all in that request. **Rolling back** is a revert,
allowed because this PR adds no migration; photos already ended stay
`FAILED` with any files they have, which the previous build completes
and retries as any `FAILED` photo, the new text included.

## PT-12a3 — Database and route tests for ending uploads left unfinished

**Not applicable: no migration.** No schema or production code changes,
so no "Safe with the previous build" line is due, and no ADR;
`docs/api-changes-pt-12a3.md` records that nothing a client sees
changes.
`tests/integration/abandoned-uploads.db.test.ts` runs ADR-0232's
statement against PostgreSQL: `PENDING_UPLOAD`, `UPLOADED` and
`SCANNING` past the age end `FAILED` with their reasons, their keys kept
and one `asset.failed` entry each, and only they are answered;
`PROCESSING`, `READY`, rows under the age, a photo asked to be deleted,
a deleted Property's and another organization's are left; a UTC and an
`Asia/Tokyo` session decide the same; two calls at once end each row
once. POST Complete on a stale `SCANNING` photo, through the web app's
own composition, ends it and scans its kept original again. The Property
page's test shows a render ends nothing. The choices it left open are in
`TODO.md`, "Open in PT-12a3": the four for the product owner stay open,
and the four for the CTO are each ticked with the CTO's call of
2026-12-09.

**What was run.** `pnpm run typecheck`, `lint` and `test`, and
`pnpm run test:db` against a local PostgreSQL 16 with the migrations
applied, without the Cloud Storage emulator the `database` job also
starts (the new file stubs the environment, so it uses local storage
either way). Comparing in the session's zone instead fails the
`Asia/Tokyo` test, and dropping the row lock and the status check fails
the two-call test (each tried once, then put back). A scratch database
test, not committed, timed `abandonStale` on one organization of stale
rows against Prisma's 5 s interactive transaction limit: 20,000 rows
took 1.3 to 1.5 s, 50,000 about 3.4 s, and 100,000 about 6 s, failing
with `P2028` and ending nothing, twice. No page changes, so no
end-to-end spec was run.

**What changes at deploy.** Nothing: tests and docs only. **Rolling
back** is a revert.

## PT-12b1 — Replacing recovery codes is limited per account

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. The new policy name,
`mfa-recovery-codes.user`, passes the counter table's CHECK, which
takes any `a.b` name (ADR-0173 Decision 5). ADR-0233 records the
product owner's Q3 answer of 2026-12-09 and the three limits;
`docs/api-changes-pt-12b1.md` the route's new 429. The choices left
open are in `TODO.md`, "Open in PT-12b1", each ticked with the CTO's
call of 2026-12-09.

**What changes at deploy.** One optional setting,
`RATE_LIMIT_MFA_RECOVERY_CODES`, default `5/900`; infra sets none, so
the default runs. Counts start at zero at the deploy; from then on the
sixth replacement of one account within 15 minutes is refused. The
previous build never writes the new policy's rows; after a rollback,
other keys' hits delete them once expired (ADR-0169 Decision 6).
**Rolling back** is a revert.

**What was run.** `pnpm run typecheck`, `lint` and `test`. No database
code changed, so `pnpm run test:db` was not run; no page changed, so no
end-to-end spec was run.

## PT-12b1b — Composing a storyboard is limited per account

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. The new policy name,
`storyboard-compose.user`, passes the counter table's CHECK, which
takes any `a.b` name (ADR-0173 Decision 5). ADR-0233, merged in
PT-12b1, records the product owner's Q3 answer of 2026-12-09 and this
limit; `docs/api-changes-pt-12b1b.md` the route's new 429 and the
compose panel's text. The choice it left open is in `TODO.md`, "Open
in PT-12b1b", ticked with the CTO's call of 2026-12-09.

**What changes at deploy.** One optional setting,
`RATE_LIMIT_STORYBOARD_COMPOSE`, default `30/3600`; infra sets none,
so the default runs. Counts start at zero at the deploy; from then on
an account past the limit within the hour is refused until its window
ends. The previous build never writes the new policy's rows; after a
rollback, other keys' hits delete them once expired (ADR-0169
Decision 6). **Rolling back** is a revert.

**What was run.** `pnpm run typecheck`, `lint` and `test`. No database
code changed; `pnpm run test:db tests/integration/rate-limit-store.db.test.ts`
was run against a local, migrated PostgreSQL 16 and passed. The compose panel's
text changed, so `tests/e2e/make-and-download-a-video.spec.ts`, which
composes a storyboard, was run against a local, migrated PostgreSQL 16
and passed; the Chromium used was a newer local build than the one
this Playwright version names, as the pinned build is not installed
here.

## PT-12b2 — Cancelling an invitation is limited per account

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. The new policy name,
`invitation-cancel.user`, passes the counter table's CHECK, which takes
any `a.b` name (ADR-0173 Decision 5). ADR-0233, merged in PT-12b1,
records the product owner's Q3 answer of 2026-12-09 and this limit;
`docs/api-changes-pt-12b2.md` the route's new answer and the members
page's text. It leaves no choice open: the text without a wait
follows ADR-0172 Decision 2, as sending's does.

**What changes at deploy.** One optional setting,
`RATE_LIMIT_INVITATION_CANCEL`, default `50/86400`; infra sets none,
so the default runs. Counts start at zero at the deploy; from then on
an account past the limit within the day is refused until its window
ends. The previous build never writes the new policy's rows; after a
rollback, other keys' hits delete them once expired (ADR-0169
Decision 6). **Rolling back** is a revert.

**What was run.** `pnpm run typecheck`, `lint` and `test`. No database
code changed, so `pnpm run test:db` was not run. The members page's
text changed and the cancel route now counts on the database, so
`tests/e2e/sign-up-and-upload.spec.ts`, which invites and then cancels,
was started four times, each against a fresh local, migrated
PostgreSQL 16. The first launched no browser (the pinned build's path
was missing) and ran no step. The second failed at the invite step,
before any cancel, after `next dev` reported "Fast Refresh had to
perform a full reload due to a runtime error". The third and fourth
passed, with no code changed after the second. The Chromium used was
the local headless shell of build 1243, newer than the 1194 this
Playwright version names, as the pinned build is not installed here.
After review, only `tests/api/invitation-routes.test.ts` and docs
changed: `pnpm run typecheck`, `lint` and `test` were run again; the
browser test was not, as no page or route code changed.

## PT-13a1 — One email send has a deadline of 30 seconds

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. ADR-0234 records the product owner's
Q4 answer of 2026-12-09 (yes, 30 seconds) and the deadline;
`docs/api-changes-pt-13a1.md` the sender's new limit and failure code.

**What changes at deploy.** No setting. Each SMTP send not accepted
within 30 seconds of its start is ended and fails with the code
`SMTP_SEND_DEADLINE`, which M6 counts as an outage; every flow answers
it as it answers any failed send. **Rolling back** is a revert; the
previous build has no deadline for a whole send.

**What was run.** `pnpm run typecheck`, `lint` and `test`. The first
`test` run failed one test outside this change,
`tests/production/metadata-server.test.ts`, whose last expected log
line of its stand-in was not yet read; that file then passed alone, and
a second whole `test` run passed. The two deadline tests were also run
with the `signal` line taken out, and each failed at Vitest's 5 s
limit. No database code changed, so `pnpm run test:db` was not run; no
page changed, so no end-to-end spec was run. No mail left the machine:
the tests speak to a stand-in on `127.0.0.1`.

After review, the stand-in that only began its answer became one that
trickles it, the limits were pinned, and docs changed. Run again:
`pnpm run typecheck`, `pnpm run lint`, `pnpm run test` and
`python3 mdcols5.py origin/main`, the CTO's 80-column check. The
trickle test was run alone with the `signal` line taken out, and
failed at Vitest's 5 s limit; and with one line in place of the
trickle, and failed as `ETIMEDOUT`, the idle limit's code. Each file
was put back after. A Node.js 22 process holding only
`AbortSignal.timeout(30_000)` was run, and exited at once.

## PT-13b1 — The first storage token is asked again on 429 and 503

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. ADR-0235 records the product owner's
Q5 answer of 2026-12-09 (yes) and the rule;
`docs/api-changes-pt-13b1.md` the token's new option and constants.
The choices it left open are in `TODO.md`, "Open in PT-13b1", ticked
with the CTO's call of 2026-12-09.

**What changes at deploy.** No setting. A request that needs a first
Cloud Storage token while the metadata server answers `429` or `503`
asks again, by gaxios, up to 3 times, and may wait up to about 14 s
instead of failing at about 3 s. A renewal while the held token lasts,
the probe and every store request are asked once, as before.
**Rolling back** is a revert; the previous build asks once.

**What was run.** `pnpm run typecheck` (the first run failed on a
spread of a union type in the new test, fixed; then passed), `pnpm run
lint`, `pnpm run test` and the CTO's 80-column check, `mdcols5.py` in
the CTO's tools folder outside the repository, run with `python3` and
`origin/main`. The new token tests were also run three at once, each
passing. Each of these was run once with one line changed, then put
back: `noResponseRetries` set to 2 failed the test of failures asked
once; the probe without `{ retries: 0 }` failed the probe's single-ask
test; a `retryBackoff` comment added to `client.ts` failed the guard;
and `statusCodesToRetry` changed still passed, since the request's own
status check, which fails only on `429` and `503`, is what lets gaxios
ask again, and the list is a second guard. No database code changed,
so `pnpm run test:db` was not run; no page changed, so no end-to-end
spec was run. No metadata server or Google endpoint was reached and no
credential was used: the tests speak to stand-ins on `127.0.0.1`.

After review, the late `503` of the fresh-limit test came earlier, and
docs changed. Run again: `pnpm run typecheck`, `pnpm run lint`,
`pnpm run test` and the same 80-column check. The new token tests were
run three at once again, each passing. Before the test changed,
`google-cloud-storage.test.ts` was run with `statusCodesToRetry`'s
`503` range widened to `500` to `503`, and passed, for the reason
above; the file was put back after. A reviewer also ran the database
package's `db:migrate`, then `pnpm run test:db`, against a scratch
PostgreSQL 16 on `127.0.0.1`; both passed.

With the CTO's calls, two code comments were narrowed. Run again:
`pnpm run typecheck`, `pnpm run lint`, the storage and guard test
files, and the same 80-column check.

## PT-13c1 — The password reset's answer timing is kept as it is

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. ADR-0236 records the product owner's
Q6 answer of 2026-12-09 (A) and the risk it accepts;
`docs/api-changes-pt-13c1.md` says nothing in the API changes.

**What changes at deploy.** Nothing: no code, setting or infrastructure
value changes. **Rolling back** is a revert of documents alone.

**What was run.** `pnpm run typecheck`, `pnpm run lint`, `pnpm run
test` and the CTO's 80-column check, `mdcols5.py` in the CTO's tools
folder outside the repository, run with `python3` and `origin/main`;
each passed. No source file changed, so `pnpm run test:db` and the
end-to-end specs were not run.

## PT-14a1 — The worker's environment schema and start check

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. ADR-0237 records the worker's schema,
the start check's rules and its one line;
`docs/api-changes-pt-14a1.md` the new exports. The choices it left
open are in `TODO.md`, "Open in PT-14a1", ticked with the CTO's calls of
2026-12-09.

**What changes at deploy.** Nothing: no file calls the start check
until PT-14a2, the worker image still refuses by default, and no
setting is added. The web app's schema accepts and refuses as before.
**Rolling back** is a revert.

**What was run.** `pnpm run typecheck`, `pnpm run lint` and
`pnpm run test`. The first full test run failed two guards: the log-message
guard (the line's message was a named constant, not a literal; made a
literal) and the DS-1 guard (the start check read the disclosure
images' table in an application; it now asks the composer's own check,
ADR-0237 Decision 6). Then all three passed, and the CTO's 80-column
check, `mdcols5.py` run with `python3` and `origin/main`, passed. Three
changes were each made once and put back, and each failed the new
tests: the ambient `NODE_ENV` taken from the parsed environment, the
route refusal read from `VIDEO_PROVIDER`, and the trust-widening rule
left out of the loader. No database code changed, so
`pnpm run test:db` was not run; no page changed, so no end-to-end spec
was run.

**What was run after review.** The refusal's names were cut to the
worker schema's keys (C-1), and tests were added for an unset address
alone, an emulator's endpoint, a complete start through
`checkWorkerStart`, and an empty images directory. Four changes were
each made once and put back, and each failed the tests: the endpoint
left out of the store rule, the address rule judged only without a
bucket, a start accepted with the route refusal alone, and the default
directory read in place of the given one. Then `pnpm run typecheck`,
`pnpm run lint` and `pnpm run test` passed, and `mdcols5.py`, run with
`python3` and `origin/main`, passed. No database code or page changed,
so `pnpm run test:db` and the end-to-end specs were not run.

## PT-14a2 — The worker starts on its start check

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. `docs/api-changes-pt-14a2.md` records
the start file's words, lines and exit codes and what was removed. The
choices it left open are in `TODO.md`, "Open in PT-14a2", ticked with
the CTO's calls of 2026-12-09.

**What changes at deploy.** Nothing: the worker's image runs no worker
code and still refuses by default (ADR-0151 Decision 4), and no setting
is added. On a workstation the worker has no `dev` or `start` script;
the development pipeline is unchanged. **Rolling back** is a revert.

**What was run.** `pnpm run typecheck`, `pnpm run lint` and
`pnpm run test` passed, and the CTO's 80-column check, `mdcols5.py` in
the CTO's tools folder outside the repository, run with `python3` and
`origin/main`, passed. Before them, the outbox test failed on its old
anchor, `apps/worker/src/bootstrap.ts`, and passed on `main.ts`. Four
changes to `main.ts` were each made once and put back, and each failed
the new tests: `pass` accepted with words after it, the catch around
the check taken out, the words echoed in the refusal line, and exit
code 4 set for refused words. `main.ts` was also run with `tsx` through
a pipe: no word and an unknown word wrote `worker arguments refused`
and exited 2; `pass` wrote `worker start refused` and exited 4. No
database code changed, so `pnpm run test:db` was not run; no page
changed, so no end-to-end spec was run.

**What was run after review.** The `pass` test now stands in for the
composer's check, so it no longer depends on the machine; made to count
the images as reviewed, it failed. The import pin now also counts bare
`import` statements; a copy of `main.ts` with one more was caught.
`pnpm run typecheck`, `pnpm run lint` and `pnpm run test` passed again,
and so did the 80-column check.

## PT-14b1 — The worker's store

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. ADR-0238 records the worker's store,
its refusals and its random signing secret;
`docs/api-changes-pt-14b1.md` the new exports.

**What changes at deploy.** Nothing: no file calls `createWorkerStore`
until the production assembly (PT-14a3), the worker image still
refuses by default, and no setting is added. **Rolling back** is a
revert.

**What was run.** `pnpm run typecheck`, `pnpm run lint` and
`pnpm run test` passed, and the CTO's 80-column check, `mdcols5.py` in
the CTO's tools folder outside the repository, run with `python3` and
`origin/main`, passed. Four changes to `store.ts` were each made once
and put back, and each failed the new tests: the ambient `NODE_ENV`
left out of the refusal, an endpoint let through, a fixed secret in
place of the random one, and a base path passed to the views. No
database code changed, so `pnpm run test:db` was not run; no page
changed, so no end-to-end spec was run.

After review, an endpoint is refused with `NonProductionAdapterError`
where either `NODE_ENV` value says production, as the plan said, and
with `CONFIGURATION_ERROR` elsewhere. Five changes to `store.ts` were
each made once and put back, and each failed the tests: Google's
origin let through as an endpoint, the secret written to the console,
the endpoint's refusal reading the configured value alone, and the
ambient one alone, and an endpoint refused with `CONFIGURATION_ERROR`
alone. `pnpm run typecheck`, `pnpm run lint` and `pnpm run test`
passed again, and so did the 80-column check.

## PT-14a3 — The production worker's assembly

**Not applicable: no migration.** No schema changes, so no "Safe with
the previous build" line is due. ADR-0239 records the assembly, its
eight steps, its program paths and the guards' admissions;
`docs/api-changes-pt-14a3.md` the new exports.

**What changes at deploy.** Nothing: no file calls
`assembleProductionWorker`; of the production folder, `main.ts` still
loads only the start check, which refuses every production start; the
worker image still refuses by default; and no setting is added. The
development pipeline keeps its bare program names. **Rolling back** is
a revert.

**What was run.** `pnpm run typecheck`, `pnpm run lint` and
`pnpm run test` passed, and the CTO's 80-column check, `mdcols5.py` in
the CTO's tools folder outside the repository, run with `python3` and
`origin/main`, passed. Before the guards admitted the assembly, it
failed twelve tests in the eight dormancy test files that now name it.
These changes were each made once and put back, and each failed the
guard named: the assembly building a process runner (the
managed-output and media validation guards), media failure
resolution's runner, the launch's repository or the S3 staging sink
(each one's own guard) or the test provider's route kit (the kit's own
test), or calling `.settleAttemptFailure(` (K's guard) or `.runOnce(`
(F's, J's, media validation's and media recovery's); a lease handed
to another runner, or a null lease or retry delay let through (the
assembly's test); and a constructor the assembly builds added to G's
banned list without its admission (G's guard). `pnpm run test:db` was
run once, by a reviewer on a local PostgreSQL before the split and the
review fixes, and passed; no database code changed after it. No page
changed, so no end-to-end spec was run.

## PT-14a3b — The worker's two guards

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0240 records the two guards; `docs/api-changes-pt-14a3b.md` says
there is no API change.

**What changes at deploy.** Nothing: the PR adds two test files and
docs, and no production code changes. **Rolling back** is a revert.

**What was run.** Both guards passed on the PR's tree before any change (5
tests). Each change below was made once, the two guard files run, and the change
put back; each failed only the test named. Reconciliation guard, "nowhere else
in production": the production assembly's admission removed; a new file in
`apps/worker/src` naming `createReconciliationMaintenance`; that builder
imported under another name in a package; an `.mjs` file calling
`createSubmissionOutcomeService(`; a builder named after a quoted `//` on the
same line; a builder called in `apps/web/next.config.mjs`. "Which runs none of
it": `.runOnce(`, `?.runOnce?.(` or a destructured `runOnce` added to the
production assembly. Folder guard, "is imported by the worker's start file
alone": a single-quoted re-export of the assembly from a new file in
`apps/worker/src`; a `require(` of the folder from a `.cjs` file there; a
backtick `import(` from an `.mjs` file there; a side-effect import by
`@app/worker/src/production/…` from a package; a relative import from `tests`;
an import from a new file at the repository's root; an import and a re-export by
the bare path `apps/worker/src/production/…`, from `apps/worker/src` and from a
package; a side-effect import not at the start of its line; an import after a
quoted `//` on the same line; a `typeof import(` of the folder as a value; an
import through the web app's `@/` alias, `@/../../worker/src/production/…`;
`main.ts`'s admission removed. "Holds exactly its files": an unlisted file added
to the folder; a listed file removed from the list. "Loads no provider": a
provider class that is not the test kit imported from `@app/video-providers` in
the folder, the development pipeline loaded there, or the test provider's kit
named there. Two controls passed, as the rules say they should: a builder named
only in a comment, and a `typeof import()` of the folder as a type argument from
another file. After the last change was put back, both guards passed again.
`pnpm run typecheck`, `pnpm run lint` and `pnpm run test` passed, and so did the
CTO's 80-column check, `mdcols5.py` in the CTO's tools folder outside the
repository, run with `python3` and `origin/main`. No database code changed, so
`pnpm run test:db` was not run; no page changed, so no end-to-end spec was run.

## PT-14b2 — The reconciliation policy and pass-size settings

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0241 records the settings; `docs/api-changes-pt-14b2.md` lists the
internal changes. TODO "Open in PT-14b2" is ticked with the CTO's
calls of 2026-12-09.

**What changes at deploy.** Nothing runs differently: no production
start of the worker exists yet, and every one is refused for want of a
route. **Before a production start**, an operator must set
`RECONCILIATION_WINDOW_MS`, `STALE_SUBMITTING_AFTER_MS` and
`WORKER_PASS_ITEMS` in the worker's environment, each a whole number in
decimal digits alone: a window no longer than the domain's ceiling, a
threshold strictly less than the window, and a pass size from 1 to the
smallest of the eight steps' ceilings. None has a default, and no
production value is written in the repository, whose tests use
fixtures: the values are the owner's, asked on the
card of 2026-12-09 (Q1 and Q3), and set where the job is declared. A
missing or malformed one refuses the start as `ENVIRONMENT_INVALID`
with its name. **Rolling back** is a revert.

**What was run.** Each change below was made once, the worker's and
the schema's tests run, and the change put back; each failed one or two
of the new tests ADR-0241 lists, and no other: the production
requirement dropped; the digits rule widened to allow a leading zero,
or padding; the policy refusal skipped; the pass size allowed one past
the ceiling; the composition step's entry in `WORKER_STEP_CEILINGS`
swapped for `MAX_COMPOSITION_PLAN_BATCH_SIZE`; the line's reason
dropped; and, after review, `acceptedWorkerStart` handing on a pass
size of 1, skipping its pass-size check, or skipping its policy check.
`pnpm run typecheck`, `pnpm run lint` and `pnpm run test`
passed, and so did the CTO's 80-column check, `mdcols5.py` in the
CTO's tools folder outside the repository, run with `python3` and
`origin/main`. No database code changed, so `pnpm run test:db` was not
run; no page changed, so no end-to-end spec was run.

## PT-14b3 — The six lease and retry settings

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0242 records the settings; `docs/api-changes-pt-14b3.md` lists the
internal changes. TODO "Open in PT-14b3" is ticked with the CTO's
calls of 2026-12-09.

**What changes at deploy.** Nothing runs differently: no production
start of the worker exists yet, and every one is refused for want of a
route. **Before a production start**, an operator must set, beside
PT-14b2's three, `MEDIA_VALIDATION_LEASE_MS`,
`MEDIA_VALIDATION_RETRY_DELAY_MS`, `COMPOSITION_LEASE_MS`,
`COMPOSITION_RETRY_DELAY_MS`, `DELIVERABLE_VALIDATION_LEASE_MS` and
`DELIVERABLE_VALIDATION_RETRY_DELAY_MS` in the worker's environment,
each a whole number of milliseconds in decimal digits alone, within
the range of the validator of the runner it is given to. None has a
default, and no production value is written in the repository, whose
tests use fixtures: the values are the owner's, asked on the card of
2026-12-09 as Q2 and not yet answered, and set where the job is
declared. A missing or malformed one refuses the start as
`ENVIRONMENT_INVALID` with its name; one out of its range, as
`WORK_VALUES_INVALID` with its name in `workSettings`. **Rolling
back** is a revert.

**What was run.** Each change below was made once, the schema's and the
worker's tests run, and the change put back; each failed one to three of
the tests ADR-0242 lists: the six dropped from the production
requirement; one of them read by coercion in place of the digits rule;
composition's lease judged by media validation's validator;
`WORK_VALUES_INVALID` never added; the lease and the retry delay swapped
in the shape handed on; `acceptedWorkerStart` skipping its check of the
six; the line dropping `workSettings`; the problem judged before the
pass size's; an unset value given a value by the check; and the assembly
giving composition the final validation's lease. Beyond those, no other
test failed, save two of PT-14a3's, which also caught the last. In
review, the final validation's lease judged by media validation's
validator passed every test; the fixed-probe test was added, and fails
on it alone. `pnpm run typecheck`, `pnpm run lint` and `pnpm run test`
passed, and so did the CTO's 80-column check, `mdcols5.py` in the CTO's
tools folder outside the repository, run with `python3` and
`origin/main`. No database code changed, so `pnpm run test:db` was not
run; no page changed, so no end-to-end spec was run.

## PT-16a — The work-defects table

**Migration 39** (`00000000000039_work_defects`, ADR-0243): two enums,
`WorkDefectStep` and `WorkDefectFamily`; one table, `work_defects`;
its unique key on `step`, `subjectId`, `family` and `code`; two
indexes, on `createdAt` and on `organizationId` with `createdAt`; and
one CHECK, `work_defects_code_check`, which holds each family to its
own closed codes. The CHECK is added by raw SQL: Prisma cannot express
it, so the schema drift check does not see it. No explicit
transaction and no `CONCURRENTLY` (ADR-0193): the table is empty when
its indexes are made.

Safe with the previous build: yes. That build neither reads nor
writes the new table, and nothing it does touches the two new types.
Nothing in this build writes the table either: its repository has no
caller until PT-16b.

**What changes at deploy.** Creating the table and its indexes reads
and rewrites no existing row and takes no lock on an existing table.
No read-only verification query is needed. The upgrade rehearsal
seeds seven rows at level 39 (`tests/migrations/seed/00000000000039.sql`)
and `check.sql` checks them, found by their organization, after the
head's migrations. No grants file changes: the ops role is given
nothing on the table, and the worker job's role, with `INSERT` and no
`UPDATE` or `DELETE` on it, is the job-declaration row's (C-17).

**On a development machine.** `pnpm --filter @app/database run db:migrate`
applies it. `tests/integration/work-defects.db.test.ts` covers it: a record
written once, a repeat writing nothing, a row per code and per family of a
shared code, a wrong pair refused by the domain and by the CHECK, each row
keeping its organization, and a second organization's record of the same subject
writing nothing.

**Rolling back.** To PT-14b3's build: safe; leave the table, which it
never reads. Dropping it would lose every defect recorded since, so it
is fixed forward instead (ADR-0193): a later migration, never an edit
of this one.

**What was run.** Each change below was made once, the new tests run, and the
change put back; each failed one test: a code left out of the CHECK; the
repository counting through Prisma's model; its conflict turned into an update.
`pnpm run typecheck`, `pnpm run lint`, `pnpm run test` and the CTO's 80-column
check passed. Against a local PostgreSQL 16, the `database` job's steps passed:
the migrations applied, their checksums, the drift check, the append-only check
against `origin/main`, the upgrade rehearsal with both seeds, the forward-fix
rehearsal and `pnpm run test:db`. No page changed, so no end-to-end spec was
run.

**TODO.** "Open in PT-16a" holds seven items: five ticked with the CTO's calls
of 2026-12-09, and two left open, how long records are kept and the recovery
cycle in the key, which is PT-22b's.

## PT-16b — Defects recorded by the composition plan, composition and the final validation

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0244 records the change; `docs/api-changes-pt-16b.md` lists the
internal changes. The composition plan, composition and the final
validation write to `work_defects`, migration 39's table (PT-16a),
which the previous build has and does not read.

**What changes at deploy.** Nothing runs differently in production: no
production start of the worker exists yet, and every one is refused
for want of a route. In development, the pipeline's three steps now
record the defects they catch. **Before a production start**, the
worker job's database role needs `INSERT` on `work_defects` and no
`UPDATE` or `DELETE`, which is the job-declaration row's (C-17);
without it every record fails, is swallowed, and changes nothing else.
**Rolling back** is a revert; rows already recorded stay, and the
previous build ignores them.

**What was run.** Each change below was made once, the tests run, and
the change put back; each failed one to three of the tests ADR-0244
lists: composition recording nothing; composition recording any error as
a settlement defect; the final validation naming composition's step; the
final validation naming the job for the version; the composition plan
naming another subject; a recorder's error not swallowed; the recorder
dropped from the production assembly's required dependencies; the final
validation not given it in the production assembly; and composition not
given it in the development assembly. `pnpm run typecheck`,
`pnpm run lint` and `pnpm run test` passed, and so did the 80-column
Markdown check. Against a local PostgreSQL 16, the migrations applied to
an empty database and `pnpm run test:db` passed, the development
pipeline's runs among them, now with the recorder. No page changed, so
no end-to-end spec was run.

## PT-15a — The one-pass command

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0245 records the change; `docs/api-changes-pt-15a.md` lists the
internal changes. Nothing new is read or written in the database; a
pass touches only what the eight steps already do.

**What changes at deploy.** Nothing runs differently in production:
the worker image carries no code yet (PT-15b1 and PT-15b2), and the
start check refuses every production start for want of a route, so no
pass is loaded. In development, the pipeline command counts each step
from the shared tables, as before. **Rolling back** is a revert.

**What was run.** Each change below was made once, the worker's and
the guards' unit tests run, and the change put back; each failed at
least one test that ADR-0245 lists: the pass loaded before the check;
a step run twice; the pass going on after a throw; any program
launched; an error's message kept as its code; the client not closed;
the defect repository not given; the runner given unwrapped; a
`while` in the pass; exit code 3 for a finished pass.
`pnpm run typecheck`, `pnpm run lint` and `pnpm run test` passed, and
so did the 80-column Markdown check. Against a local PostgreSQL 16,
the migrations applied to an empty database and `pnpm run test:db`
passed, the development pipeline's runs among them on the shared
folder, now counting from the shared tables; no Cloud Storage emulator
ran here, so its run on the emulator is CI's. No page changed, so no
end-to-end spec was run.

## PT-15b1 — The worker's bundle, built in its own stage

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0246 records the change; `docs/api-changes-pt-15b1.md` lists it.
Nothing is read or written in the database.

**What changes at deploy.** Nothing: the worker image is built from the
same runtime stage, byte for byte, and takes nothing from the new
`bundle` stage until PT-15b2. CI's `worker-image` job builds that stage
too, so a bundle that fails its checks fails the job. **Rolling back**
is a revert.

**What was run.** No Docker daemon was available on the build machine,
so the stage's six `RUN` lines were taken from the Dockerfile as
written and run against the workspace with `/out` and `/tmp` moved to
a scratch folder; all six passed, and the bare run wrote one line,
`worker arguments refused`, with exit code 2. CI's job is the first
run of the stage itself. Then each change below was made once on a
scratch copy and the line that should refuse it run; each failed with
exit code 1 and its own refusal:

| Change | Refused by |
|---|---|
| Each of the 18 refused names appended to the bundle | the bundle names `<name>` |
| A second `api.wavespeed.ai` on a line of its own | not the schema default's alone |
| A second one on the schema default's line | not the schema default's alone |
| The host moved off that line | not the schema default's alone |
| Built with `--define:process.env.NODE_ENV="production"` | the bundle fixes NODE_ENV |
| `process.env.NODE_ENV = "production"` at the top | the bundle fixes NODE_ENV |
| `process.env["NODE_ENV"] = "production"`, and with `'` quotes | the bundle fixes NODE_ENV |
| `process.env.NODE_ENV ??= "production"`, and the `&&=` and or-assign forms | the bundle fixes NODE_ENV |
| A bundle whose bare run exits 0 | not the arguments refusal |
| The bundle without the client's folder | not the arguments refusal |
| Each of the three `.env` files present | `<file>` exists |
| A 1.1 engine beside the 3.0 one | no 3.0 engine alone |
| Another platform's engine alone | no 3.0 engine alone |

The F8 measurement (ADR-0246 Decision 6) was made on the stage's own
bundle. The tests' guards were checked the same way: `store.ts` back on
the storage root fails the folder guard and the store's import test;
an `execFile` re-export in the new subpath fails the managed-output
guard. `pnpm run typecheck`, `pnpm run lint` and `pnpm run test`
passed, and so did the 80-column Markdown check. No database code
changed, so `pnpm run test:db` was not run; no page changed, so no
end-to-end spec was run.

**Review fixes.** The `NODE_ENV` refusal now matches a bracketed
assignment too (the table's row for it); a comparison such as
`process.env["NODE_ENV"] === "x"` still passes. The test that derives
the refused hosts now reads any quote and either scheme: a provider
host added in single quotes to a provider source, for that run only,
failed it; the source was then restored.

## PT-15b2 — The worker image runs its bundle

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0247 records the change; `docs/api-changes-pt-15b2.md` lists it.
Nothing is read or written in the database.

**What changes at deploy.** Nothing is deployed: no job runs the
worker image yet (C-17). The image now runs `node /app/worker.mjs` by
default, which refuses every start: exit code 2 with no argument, 4
with `pass`. A command named after the image reaches the bundle as an
argument; it needs `--entrypoint`. **Rolling back** is a revert.

**What was run.** No Docker daemon was available on the build machine;
CI's job is the image's first build and run. The bundle was built with
the stage's esbuild command into a scratch folder, beside the client's
folder assembled as the stage does, and run with `env -i`, the image's
three names and the job's fake file:

| Run | Exit | Problems |
|---|---|---|
| No argument | 2 | (the arguments refusal) |
| `pass`, no settings | 4 | `ENVIRONMENT_INVALID`, `NO_PRODUCTION_ROUTE`, `DISCLOSURE_ASSETS_INVALID` |
| `pass`, the fake file | 4 | `NO_PRODUCTION_ROUTE`, `DISCLOSURE_ASSETS_INVALID` |
| `pass`, the fake file, a scratch copy reading the repository's images | 4 | `NO_PRODUCTION_ROUTE` |

`DISCLOSURE_ASSETS_INVALID` appears in the second and third only because
the build machine has no `/app/assets/disclosure`; the constant was not
changed, and the fourth run's scratch copy alone named the repository's
folder. The second run's variables were the nine required settings in
the schema's order.

The job's "Check the image's user, files, entrypoint and environment"
and "Refuse each start offline" steps were then run as written, with a
stand-in for `docker` that runs `find` and the bundle against a scratch
`/app` assembled as the image is; both passed. Each change below,
made once on the scratch copy, failed its step with exit code 1:

| Change | Step |
|---|---|
| A seventh file among the images | user, files |
| The bundle writable by others; the check writable by others | user, files |
| A `.ts` file at the top, and one in the generated client | user, files |
| A dead link in the client's folder | user, files |
| One image missing | refusals |
| The refusal's line given the bucket's name | refusals |
| A second line after the refusal | refusals |

`pnpm run typecheck`, `pnpm run lint` and `pnpm run test` passed, and
so did the 80-column Markdown check. No database code changed, so
`pnpm run test:db` was not run; no page changed, so no end-to-end spec
was run.

**Review fixes.** A test now requires the number of top layers the
shared-stage step sets aside to equal the runtime stage's `RUN`,
`COPY` and `ADD` lines; with the step's count lowered by one, for that
run only, it failed, and the workflow was then restored. The setup
guide's and `infra/README.md`'s worker image text gained amendments
for the entrypoint, and ADR-0247 names three more sentences it
supersedes, in ADR-0180 and ADR-0213.

## PT-16c — The operator's defect listing

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0248 records the change; `docs/api-changes-pt-16c.md` lists it.
The listing reads `work_defects`, migration 39's table (PT-16a), and
inserts `audit_logs` rows with a new action, `work_defect.listed`, in
a string column that takes any action; the previous build reads
neither.

**What changes at deploy.** Nothing is deployed: the command runs from
a developer's tree against development and CI databases only. The ops
image's Dockerfile, CI job and grants are unchanged, and its bundle
holds no listing code; the provisioning code it bundles exports its
refusals, with no change in what it does (C-22). **Rolling back** is
a revert; audit rows already written stay, as every audit row does.

**What was run.** Each change below was made once, the tests run, and
the change put back; each failed one to three tests: the audit rows
written outside the read's transaction (an audit failure left
rows behind); the first organization not audited; `--since` made exclusive;
the listing's options not passed to the shared refusal of unreadable
arguments (an unknown option was named wrongly). `pnpm run typecheck`,
`pnpm run lint` and `pnpm run test` passed, and so did the 80-column
Markdown check. Against a local PostgreSQL 16 on a Unix socket, the
migrations applied to an empty database and `pnpm run test:db`
passed, the new suite among them. No page changed, so no end-to-end
spec was run.

## PT-20a — The content check's port and fake

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0249 records the change; `docs/api-changes-pt-20a.md` lists it.
The content check's port, its verdict rules, the test check and the
web app's selector are code alone: no table, column, value or setting
is added, and a verdict is not stored. Nothing calls them yet, so a
deploy changes nothing a request does. **Rolling back** is a revert.

**What was run.** Each change below was made once, the tests run, and
the change put back; each failed one or two tests: `ALLOWED` accepted
without naming every item; a finding's category not checked; a
`BLOCKED` with no findings accepted; a request item that is not an
item skipped; the test check's ambient `NODE_ENV` and its
`VIDEO_PROVIDER` checks each dropped; a marker naming no category
ignored; the selector answering with a moderator of its own. The
typecheck, lint and unit tests passed, and so did the 80-column
Markdown check. No database code changed, so the database tests were
not needed; no page changed, so no end-to-end spec was run.

## PT-21a1 — The free-retry allowance and its decision

**Not applicable: no migration.** No schema changes.

Safe with the previous build: yes.

ADR-0250 records the change; `docs/api-changes-pt-21a1.md` lists it.
The allowance, the closed codes and the decision are pure domain
code: no table, column, value or setting is added, and nothing is
counted or stored. Nothing calls them yet, so a deploy changes nothing
a request does. **Rolling back** is a revert.

**What was run.** Each change below was made once, the tests run, and
the change put back; each failed one to three tests: the allowance
compared with `>` for `>=`; the request's limit likewise; Premium
mapped to Standard's plan; the unknown-submission, sibling, deleted
Property, initial-request and already-decided conditions each
dropped; a limit of 0 accepted. The typecheck, lint and unit tests
passed, and so did the 80-column Markdown check. No database code
changed, so the database tests were not needed; no page changed, so
no end-to-end spec was run.
