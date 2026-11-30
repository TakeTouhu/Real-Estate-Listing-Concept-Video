# API Changes — PT-8f

CI rehearses fixing a failed migration forward (no ADR of its own:
ADR-0193 Decisions 6 and 7 are its contract). Production readiness,
part 2, the last milestone of row PT-8. **No route, request, response,
stored value, setting, image or migration changes.** Still 9 checks.

## What changes

- **`packages/database/prisma/migration-replacements.txt`**, new: the
  reviewed allow-list of ADR-0193 Decision 6. It ships with comments
  only. An entry is one line, `<migration folder> <ADR file name>`. It
  sits beside the schema, outside `migrations/`: Prisma reads only
  `migrations/` (the rehearsal deploys a set with the list beside its
  schema), and the migration image copies `schema.prisma` and
  `migrations/` alone (`packages/database/Dockerfile`), so neither
  sees it.
- **`tests/migrations/append-only.sh`** takes two optional arguments,
  the parent's and the head's ADR folders. It honours an entry only
  when the parent's list lacks that line (so a permit does not stand
  across later pull requests), the parent holds the folder, and the
  ADR is in the head's folder and not in the parent's. For an honoured
  name only `migration.sql` may differ, and must; deleting, renaming,
  adding or removing a file is refused as before. A malformed line, an
  unknown folder, a folder named on two new entries (neither is
  honoured; a standing entry beside one new entry does not count), or
  an ADR that is missing, old, a link or empty is a fault. Folder names
  are compared as text, never as patterns. Without the ADR folders
  nothing is honoured. Every other name is judged as before. It prints
  each honoured name and its ADR.
- **The guard cannot check** that the migration "never finished on any
  shared or production database": it sees no database. Nor does it
  judge what the ADR says. Both are the new ADR's reviewers' to
  establish, as the list's header says.
- **`tests/migrations/rehearse.sh`** and three fixtures under
  `tests/migrations/fixtures/` (not named like a migration folder, and
  outside `packages/database/prisma/migrations`). On a throwaway
  database, with copies of the head's set plus one fixture sorting
  last, it checks exact exit codes and Prisma's codes:
  - `fails.sql`: deploy `P3018`, again `P3009`, `migrate status` 1; a
    read-only read finds the row unfinished, `logs` set, the table
    absent;
  - the exception path: `append-only.sh` refuses `fixed.sql` in its
    place without a new entry and ADR, and honours it with them; the
    catalog equal to "up to the file before"; only then
    `resolve --rolled-back`, from the set holding `fixed.sql`; deploy 0,
    status 0, `checksums.sh` 0, no INVALID index, and the catalog equal
    to a scratch database's built from the same set;
  - `commits-then-fails.sql`: deploy `P3018`; the table before the
    `COMMIT` stayed and the one after did not; the catalog differs from
    "up to the file before" by that table; nothing is resolved.

  It drops the database at the end, and on a failure prints only the
  failing command's own output.
- **`.github/workflows/ci.yml`**, `database` job: the step "Rehearse
  fixing a failed migration forward" (5 minutes) after the upgrade
  step, and one throwaway variable, `REHEARSAL_DATABASE_URL`, naming
  `revt_rehearsal`. The append-only step also extracts the first
  parent's `docs/decisions` and passes both ADR folders.
- **Tests:** `append-only.test.ts` gains the allow-list's cases;
  `workflow.test.ts` holds the new step, its place and bound, the
  extended append-only step, the fixtures' place and names, and that
  the script hands Prisma only the rehearsal's URL.

## Measured

On a throwaway PostgreSQL 16.15 with the repository's Prisma 5.22.0;
the record is `/mnt/project-files/cto/part2/pt8/lab/pt8f/measured.md`.
The rehearsal passed end to end in about 16 seconds. Prisma's output on
`P3018`, `P3009`, `P1000` and `P1003`, with a password in the URL,
held the host, database and user but never the password. Altered
copies failed it at the step named: no `COMMIT` in the third fixture,
a first fixture that does not fail, a guard that accepts anything. An
existing rehearsal database and a URL naming another database each
stopped it before it changed anything.

## Not changed

Every ADR, every migration, the images and every route. The killed run
is not rehearsed: it is documented from the lab only (ADR-0193 Decision
7). `migrate diff --exit-code`, the fifth check after a fix, is not
rehearsed: the fixture's table is not in `schema.prisma`, and the
drift step already runs it on the real set.
