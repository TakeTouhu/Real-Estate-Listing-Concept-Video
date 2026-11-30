# ADR-0193 — Migrations are fixed forward, never edited; each states whether the previous build survives it

Status: Accepted (PT-8e, 2026-11-30). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 at
04:38Z (`docs/production-readiness-part2-gap-analysis.md`); the CTO
decided the procedure, its rules and what it leaves to the owner on
2026-11-26. No customer surface, charge, business rule, route, setting,
stored value, image, CI step or migration changes.

Builds on: ADR-0191 (migrations are append-only; CI checks the applied
checksums), ADR-0192 (migrations run from their own image, as one job
before each deploy).

## Context

Production has no migration job, rollout or database yet: the job is
PT-10's, its first run G1's, the deploy workflow G2's and production
G3's (the part 2 proposal). ADR-0191
makes a merged migration immutable and says an exception needs a new
ADR and a guard change "until PT-8e defines the exception path".
`docs/SaaSOperations.md` asks for "automated migrations with
rollback/forward-fix procedure", and none is written. The earlier
"Rolling back" notes in `docs/migration-notes.md` of milestones that
added a migration drop objects, delete `_prisma_migrations` rows or
revert, which ADR-0191 forbids for a merged migration.

Measured on a throwaway PostgreSQL 16.15 with Prisma 5.22.0, in the
PT-8 research lab (`/mnt/project-files/cto/part2/pt8/lab`, file names
in the procedure) and in PT-8e (`lab/pt8e/measured.md` there):

- a failed file gives `P3018` and leaves its history row unfinished
  with `logs` set; the next deploy stops with `P3009`;
- a CLI killed (SIGKILL, SIGTERM) leaves `finished_at` and `logs` NULL
  whether the server then committed the file or, ended on the server,
  rolled it back (`P1017`, PT-8e); that a task timeout looks the same
  is inferred, not measured;
- after the CLI is killed, its server session goes on running the
  file, holding Prisma's advisory lock, and may commit it; a catalog
  comparison made meanwhile matched "up to the file before", and the
  `resolve --rolled-back` it led to made the rerun fail with `42P07`
  (PT-8e);
- after `resolve --rolled-back`, `migrate status` exits 0 while the
  next deploy still fails;
- `migrate diff` misses CHECK constraints and partial indexes, so after
  a wrong `resolve --applied` on a rolled-back file that adds a CHECK,
  status, the checksums, a redeploy and `migrate diff --exit-code` all
  passed; only a `pg_dump --schema-only` comparison saw it (PT-8e);
- `CONCURRENTLY` beside another statement fails with `25001`; alone it
  applies; a failed unique build leaves an INVALID index, and a rerun
  fails with `42P07` until it is dropped (PT-8e);
- with a `COMMIT` or `END` in the file, a later failure keeps what
  came before it; a failure inside an explicit `BEGIN … COMMIT` block
  keeps nothing, gives no `P3018` and leaves `logs` NULL, like a
  cut-off run (PT-8e);
- pg_dump leaves out an INVALID index (PT-8e).

## Decision 1 — The procedure lives in `migration-notes.md`; its rules here

The section "Running migrations in production, and fixing forward" of
`docs/migration-notes.md` is the procedure. **It is a target, not in
force until PT-10/G1 provide the job and G2 the rollout**; each of its
"Running" lines is the intended design. It supersedes, for any shared
or production database, every earlier "Rolling back" instruction that
drops objects, deletes `_prisma_migrations` rows or reverts a merged
migration; those notes are not rewritten. Every command it shows runs
Prisma through the image with `DATABASE_URL` from an env file, or
psql and pg_dump through libpq's environment: no address on a command
line.

## Decision 2 — Expand and contract, the enum rule included

A release only expands. A contract step (a drop, a rename, a `NOT
NULL` without a default) ships in a later release, once no previous
revision serves. Adding an enum value is an expand step, safe with the
previous build while no row holds the value; its contract step is the
first write of the value, which waits until no previous revision
serves.

## Decision 3 — Each migration says whether the previous build survives it

Every migration after `00000000000035_rate_limit_counters` has, in a
section of `migration-notes.md` naming its folder, a line `Safe with
the previous build: yes` or `no`, with one answer. The app is rolled back past a
migration only when it says yes. Whether it is true is a reviewer's
judgment; nothing runs the previous build against the new schema yet
(`TODO.md`).

## Decision 4 — No explicit transaction; `CONCURRENTLY` alone

A migration after `00000000000035_rate_limit_counters` holds no
`BEGIN`, `START TRANSACTION`, `COMMIT`, `END`, `ROLLBACK`, `ABORT` or
`PREPARE TRANSACTION` statement outside a dollar-quoted body (an `END`
closing a function's `BEGIN ATOMIC` body aside), so a failed file
rolls back whole; migration 19 is the historical exception.
`CONCURRENTLY` appears only in a file holding that one statement. A
refusal of bad data is a fail-closed `DO … RAISE`, never a silent
rewrite, and a file that changes data names, in its notes, the
read-only query that shows whether it ran.

## Decision 5 — Triage reads the history; `resolve` only after the catalog check

After a non-zero exit nothing is retried by default: the retry count is
the owner's (T8(k)), and the CTO recommends 0 to them, since a retry
after a kill meets `P3009`. Triage reads `_prisma_migrations`
read-only: on the newest unfinished, not rolled-back row, `logs` set is
a failure and NULL a cut-off run, killed or timed out alike, for a
file with no explicit transaction. For a cut-off run, nothing is
compared or resolved while any session holds Prisma's advisory lock,
since the run's server session may still commit the file; ending
that session is a manual production write. Then the database's
catalog (`pg_dump --schema-only --no-owner --no-privileges
--exclude-table=_prisma_migrations`, the `\restrict` lines stripped)
is compared with scratch databases built from the release's set up to
the file and up to the one before, and only a match chooses
`--applied` or `--rolled-back`; a file with data, privilege or
ownership changes also needs its own check, and an INVALID index,
which pg_dump leaves out, stops it. After any fix, `migrate status`,
`checksums.sh`, the catalog comparison, a check for INVALID indexes
and `migrate diff --exit-code` must all pass; none alone is proof.

A data refusal stops the release; its data question goes to `TODO.md`
and the owner, and the procedure never says how to rewrite customer
rows. A file that failed part-way is never finished by hand into a
`resolve --applied`. Every `resolve` and manual SQL statement in production is a
privileged action under `SaaSOperations.md`'s break-glass rule.

## Decision 6 — The one exception path for a merged migration with wrong SQL

A merged migration may be replaced only when it has never finished on
any shared or production database, and only through a reviewed
allow-list file in the repository that names the migration and the new
ADR permitting its replacement. `append-only.sh` honours exactly the
names on that list and nothing else. A migration that finished
anywhere is corrected by a new migration; one that finished on one
shared database and fails on another stops the release and goes to
the CTO and the owner.

**Built in PT-8f.** The allow-list file and the guard change are built
in PT-8f, together with CI's rehearsal of this path. Until then
ADR-0191's rule holds: an exception needs a new ADR and a guard change
in the same pull request.

## Decision 7 — Built in PT-8f: CI rehearses the commands

PT-8f has no ADR of its own; this is its contract. CI rehearses, on a
throwaway database, the procedure's commands for a failed file, a file
with a `COMMIT` and the allow-list path. The killed run is documented
from the lab only.

## Not decided here

- `lock_timeout` and `statement_timeout` for migrations: the owner's
  (T8(g)); none is set.
- The job's retry count and task timeout: the owner's (T8(k)).
- Backups, point-in-time recovery and a restore test: the owner's
  recovery targets (T4) and backup window and retention (T13), and
  G1's restore test.
- Who holds production database access: the owner's (T15).
- Whether the web app checks the schema at startup or relies on the
  job's gate: readiness runs `SELECT 1` and cannot see schema skew
  (`apps/web/src/lib/readiness.ts:59-60`; `TODO.md`).
- Running the previous build's database tests against the new schema,
  which would enforce Decision 3 (`TODO.md`).
- How a production `resolve` or manual SQL statement is audited
  (`TODO.md`).

## What holds it

- **Unit:** `tests/migrations/rules.test.ts` runs `rules.ts`, a pure
  function, on synthetic inputs: migration 19's own file given as a
  later one is found, and so is an `END` between statements; a `DO $$
  … $$` block with `COMMIT` inside a string, and a `BEGIN ATOMIC` body's
  `END`, are not; `CONCURRENTLY` beside another statement is found and
  alone is not; a missing, undecided ("yes or no") or misplaced "Safe
  with the previous build" line is found. It passes the repository's
  own migrations and notes, which today judges nothing: no migration
  is after 35. Names are judged whole, in byte order, so a later name
  at level 35 is judged too.

## Considered and not done

- **`migrate diff` as the killed-run check** (the plan's first
  version): it misses CHECK constraints and partial indexes, so it
  chose `--applied` for a file that had rolled back (measured).
- **Postponing a migration that adds an enum value:** it would hold
  back the code that needs the value; only its first write waits.
- **An incident record as the audit of a production fix:** weaker than
  the break-glass rule's "fully audited"; how it is audited is left
  open.
- **Retrying the job automatically:** a retry after a kill meets
  `P3009`; the count is the owner's.

## Consequences

- From the next migration on, a pull request whose migration holds a
  transaction statement, puts `CONCURRENTLY` beside another statement,
  or lacks its "Safe with the previous build" line fails `pnpm run
  test`.
- For a milestone that adds a migration, "Rolling back" means a new
  migration once it has merged.
- The procedure becomes the production procedure only when PT-10, G1
  and G2 exist; PT-8f rehearses its commands first.
