# API Changes — PT-8e

The forward-fix procedure, a target not in force (ADR-0193).
Production readiness, part 2. **No route, request, response, stored
value, setting, image, CI step or migration changes.** Still 9 checks.

## What changes

- **`docs/migration-notes.md`** gains the section "Running migrations
  in production, and fixing forward". It is a target procedure, not in
  force until PT-10/G1 provide the job and G2 the rollout: the rules for
  writing a migration, the intended run, triage by the history table's
  rows, the killed-run check (first that no session still holds
  Prisma's lock, then against scratch databases), the five checks
  after any fix, what to do with a bad migration that applied,
  the exception path, the break-glass rule for every production
  `resolve` or manual SQL, and who decides. For any shared or
  production database it supersedes the earlier "Rolling back" notes
  that drop objects, delete `_prisma_migrations` rows or revert.
- **`tests/migrations/rules.ts`** and **`rules.test.ts`**, offline, run
  by `pnpm run test`: every migration whose name sorts after
  `00000000000035_rate_limit_counters` must hold no transaction
  statement (`END` included) outside a dollar-quoted body, put
  `CONCURRENTLY` only in a file of one statement, and have a "Safe with
  the previous build: yes" or "no" line, with one answer, in a section
  of `migration-notes.md` naming it. No migration is after 35, so today
  only the synthetic cases bite.
- **`docs/SaaSOperations.md`**'s "automated migrations with
  rollback/forward-fix procedure" points to the section and ADR-0193.
- **`TODO.md`** gains five items: migrations' `lock_timeout` and
  `statement_timeout` (T8(g)), the previous build's database tests
  against the new schema, readiness and schema skew, how a production
  `resolve` or manual SQL is audited, and the history table's 7 of 36
  rows.

## Measured

On a throwaway PostgreSQL 16.15 with the repository's Prisma 5.22.0,
through `pnpm exec prisma`, since Docker was not running here: the
image's own `migrate diff` and `resolve` are not measured. The
procedure cites each result where it uses it ("measured in PT-8e");
the record is `/mnt/project-files/cto/part2/pt8/lab/pt8e/measured.md`.
The sharpest: on a cut-off run whose file had rolled back, a wrong
`resolve --applied` left its CHECK missing while `migrate status`,
`checksums.sh`, a redeploy and `migrate diff --exit-code` all exited 0;
only the catalog comparison exited 1. And a comparison made right
after the CLI was killed matched "up to the one before" while the
run's server session was still running the file, which it then
committed: hence the lock check first.

## Not changed

Every ADR before 0193, every migration, `append-only.sh`, the CI
workflow and the images. The allow-list and its guard change are
PT-8f's.
