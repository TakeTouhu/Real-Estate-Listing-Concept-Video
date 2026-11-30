#!/usr/bin/env bash
# Rehearses the forward-fix procedure's commands on a throwaway database (ADR-0193 Decisions 6 and 7, PT-8f).
#
#   PGHOST=... PGUSER=... PGDATABASE=<another> REHEARSAL_DATABASE_URL=... \
#     bash tests/migrations/rehearse.sh <prisma dir> <rehearsal database>
#
# The script creates <rehearsal database>, which must not exist, re-creates it for each case and drops it at the end;
# PGDATABASE only names the database those statements are sent from. Each set is a temporary copy of the head's
# migrations, schema and lock file, plus a fixture from tests/migrations/fixtures as a migration sorting last.
# Fixtures are never migrations: they live outside packages/database/prisma/migrations.
#
# a. fails.sql: deploy exits 1 with P3018, again with P3009; migrate status exits 1; a read-only read of the history
#    finds the row unfinished with logs set, and the table absent.
# b. The exception path for an SQL bug: append-only.sh refuses fixed.sql in place of fails.sql without a new
#    allow-list entry and a new ADR, and honours it with them. The catalog equals "up to the file before" (the failure
#    left nothing); only then resolve --rolled-back, from the set holding fixed.sql; then deploy and status exit 0,
#    checksums.sh matches fixed.sql, no index is INVALID, and the catalog equals a scratch database's of that set.
# c. commits-then-fails.sql: deploy exits 1 with P3018; the table before the COMMIT stayed, the one after did not; the
#    catalog differs from "up to the file before" by what stayed. The release stops there: nothing is resolved.
#
# The killed run is not rehearsed; the lab measured it. psql and pg_dump reach the server through libpq's
# environment; Prisma gets REHEARSAL_DATABASE_URL, which must name <rehearsal database>, as DATABASE_URL for each
# command only. Neither is printed. A command that exits otherwise than expected has its own output printed, any
# URL's user part masked, and the script exits 1 (2 when it cannot start).
set -euo pipefail
export LC_ALL=C

if [ "$#" -ne 2 ] || [ ! -d "$1/migrations" ] || [ ! -f "$1/schema.prisma" ]; then
  echo "usage: rehearse.sh <prisma dir> <rehearsal database>" >&2
  exit 2
fi
prisma="$(cd "$1" && pwd)"
target="$2"
here="$(cd "$(dirname "$0")" && pwd)"
from="${PGDATABASE:?PGDATABASE must name the database the rehearsal database is created from}"
if [[ ! "$target" =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || [ "$target" = "$from" ]; then
  echo "the rehearsal database must be a plain lower-case name other than PGDATABASE's" >&2
  exit 2
fi
# The URL is matched, never printed: its path, before any query, must end in the rehearsal database's name.
names_target="^[^?]*/${target}([?]|\$)"
if [ -z "${REHEARSAL_DATABASE_URL:-}" ] || [[ ! "$REHEARSAL_DATABASE_URL" =~ $names_target ]]; then
  echo "REHEARSAL_DATABASE_URL must name the rehearsal database" >&2
  exit 2
fi

FAILS="99999999999999_rehearsal_fails"
COMMITS="99999999999999_rehearsal_commits_then_fails"
ADR="9999-rehearsal-replaces-a-failed-migration.md"
work="$(mktemp -d)"
created=0
sql() { psql -X -w -q -A -t -v ON_ERROR_STOP=1 "$@"; }
admin() { PGDATABASE="$from" sql -c "$1"; }
cleanup() {
  if [ "$created" -eq 1 ]; then admin "DROP DATABASE IF EXISTS \"$target\"" || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
prisma() { DATABASE_URL="$REHEARSAL_DATABASE_URL" pnpm --filter @app/database exec prisma "$@"; }
# The history and catalog are read as the procedure reads them: in a read-only transaction.
read_only() { PGOPTIONS='-c default_transaction_read_only=on' PGDATABASE="$target" sql -c "$1"; }
mask() { sed -E 's#(postgres(ql)?://)[^@/]*@#\1***@#gI' "$1"; }

# expect <exit> <label> <command...>: the command's output goes to $log; another exit prints it and fails.
log=""
step=0
expect() {
  local want="$1" label="$2" got=0
  shift 2
  step=$((step + 1))
  log="$work/$step.log"
  "$@" > "$log" 2>&1 || got=$?
  if [ "$got" -ne "$want" ]; then
    mask "$log"
    echo "$label: exited $got, not $want"
    exit 1
  fi
  echo "$label: exit $got"
}
# holds <text> <label>: the last command's output holds the text, or it is printed and the script fails.
holds() {
  if ! grep -qF -- "$1" "$log"; then
    mask "$log"
    echo "$2: the output does not hold \"$1\""
    exit 1
  fi
}
# reads <expected> <label> <query>: a read-only query's one line of output.
reads() {
  expect 0 "$2" read_only "$3"
  if [ "$(cat "$log")" != "$1" ]; then
    echo "$2: read $(tr '\n' ' ' < "$log"), not $1"
    exit 1
  fi
}

# release <dir> [<fixture> <name>]: the head's schema, lock file and migrations, and the fixture as <name>.
release() {
  mkdir -p "$1/migrations"
  cp "$prisma/schema.prisma" "$1/"
  cp -R "$prisma/migrations/." "$1/migrations/"
  if [ "$#" -eq 3 ]; then
    mkdir "$1/migrations/$3"
    cp "$here/fixtures/$2" "$1/migrations/$3/migration.sql"
  fi
}
fresh() {
  admin "DROP DATABASE IF EXISTS \"$target\""
  admin "CREATE DATABASE \"$target\""
}
# catalog <file>: the procedure's dump of the rehearsal database; a failed or empty dump fails.
catalog() {
  PGDATABASE="$target" pg_dump -w --schema-only --no-owner --no-privileges --exclude-table=_prisma_migrations \
    | grep -vE '^\\(un)?restrict ' > "$1"
  if [ ! -s "$1" ]; then
    echo "the catalog dump is empty"
    exit 1
  fi
}

# pg_dump refuses a server newer than itself, and a dump is compared only when it can be made.
server="$(admin 'SHOW server_version_num')"
client="$(pg_dump --version | sed -E 's/^pg_dump \(PostgreSQL\) ([0-9]+).*/\1/')"
if [[ ! "$client" =~ ^[0-9]+$ ]] || [ "$client" -lt "$((server / 10000))" ]; then
  echo "pg_dump $client cannot dump a PostgreSQL $((server / 10000)) server" >&2
  exit 2
fi
admin "CREATE DATABASE \"$target\""
created=1

release "$work/head"
release "$work/fails" fails.sql "$FAILS"
release "$work/fixed" fixed.sql "$FAILS"
mkdir "$work/parent-adrs" "$work/head-adrs"

echo "b. The replacement is refused without a new allow-list entry and a new ADR, and honoured with them:"
expect 1 "append-only.sh, fixed.sql replacing fails.sql alone" \
  bash "$here/append-only.sh" "$work/fails" "$work/fixed" "$work/parent-adrs" "$work/head-adrs"
holds "$FAILS: changed migration.sql after the parent held it" "append-only.sh"
echo "$FAILS $ADR" > "$work/fixed/migration-replacements.txt"
echo "# A rehearsal's ADR" > "$work/head-adrs/$ADR"
expect 0 "append-only.sh, with the entry and the ADR" \
  bash "$here/append-only.sh" "$work/fails" "$work/fixed" "$work/parent-adrs" "$work/head-adrs"
holds "$FAILS: migration.sql replaced" "append-only.sh"

echo "Scratch: the catalog of the head's set with fixed.sql (the allow-list beside its schema), then of the head's:"
expect 0 "deploy, the head and fixed.sql" prisma migrate deploy --schema "$work/fixed/schema.prisma"
catalog "$work/scratch-fixed.sql"
fresh
expect 0 "deploy, the head" prisma migrate deploy --schema "$work/head/schema.prisma"
catalog "$work/scratch-head.sql"

echo "a. A file whose SQL is wrong:"
fresh
expect 1 "deploy, the head and fails.sql" prisma migrate deploy --schema "$work/fails/schema.prisma"
holds "P3018" "deploy"
expect 1 "deploy again" prisma migrate deploy --schema "$work/fails/schema.prisma"
holds "P3009" "deploy again"
expect 1 "migrate status" prisma migrate status --schema "$work/fails/schema.prisma"
reads "t|t|t|t" "the history, read-only: unfinished, not rolled back, logs set; the table absent" \
  "SELECT finished_at IS NULL, rolled_back_at IS NULL, logs IS NOT NULL,
     to_regclass('public.rehearsal_fixed_forward') IS NULL
   FROM _prisma_migrations WHERE migration_name = '$FAILS'"

echo "b. Fixed forward through the allow-list:"
catalog "$work/failed.sql"
expect 0 "the catalog against the scratch one up to the file before, before any resolve" \
  diff -u "$work/scratch-head.sql" "$work/failed.sql"
expect 0 "resolve --rolled-back, from the set holding fixed.sql" \
  prisma migrate resolve --rolled-back "$FAILS" --schema "$work/fixed/schema.prisma"
expect 0 "deploy, fixed.sql in its place" prisma migrate deploy --schema "$work/fixed/schema.prisma"
holds "Applying migration \`$FAILS\`" "deploy"
expect 0 "migrate status" prisma migrate status --schema "$work/fixed/schema.prisma"
expect 0 "checksums.sh against the set holding fixed.sql" \
  env PGDATABASE="$target" bash "$here/checksums.sh" "$work/fixed/migrations"
reads "0" "INVALID indexes, read-only" "SELECT count(*) FROM pg_index WHERE NOT indisvalid"
reads "1" "the fixed file's row, read-only" "SELECT count(*) FROM rehearsal_fixed_forward"
catalog "$work/fixed.sql"
expect 0 "the catalog against the scratch one of the same set" diff -u "$work/scratch-fixed.sql" "$work/fixed.sql"

echo "c. A file with a COMMIT that fails after it:"
release "$work/commits" commits-then-fails.sql "$COMMITS"
fresh
expect 1 "deploy, the head and commits-then-fails.sql" prisma migrate deploy --schema "$work/commits/schema.prisma"
holds "P3018" "deploy"
reads "t|t|t" "read-only: the table before the COMMIT stayed, the one after did not, the row has logs" \
  "SELECT to_regclass('public.rehearsal_before_commit') IS NOT NULL,
     to_regclass('public.rehearsal_after_commit') IS NULL,
     (SELECT finished_at IS NULL AND logs IS NOT NULL FROM _prisma_migrations WHERE migration_name = '$COMMITS')"
catalog "$work/commits.sql"
expect 1 "the catalog against the scratch one up to the file before" \
  diff -u "$work/scratch-head.sql" "$work/commits.sql"
holds "rehearsal_before_commit" "the catalog comparison"
if grep -qF "rehearsal_after_commit" "$log"; then
  echo "the catalog comparison shows rehearsal_after_commit, which the failure rolled back"
  exit 1
fi
echo "What stayed, as the comparison shows it; the release stops here, and nothing is resolved:"
grep -E '^\+[^+]' "$log"

admin "DROP DATABASE \"$target\""
created=0
if [ "$(admin "SELECT count(*) FROM pg_database WHERE datname = '$target'")" != "0" ]; then
  echo "$target was not dropped"
  exit 1
fi
echo "Rehearsal: a failed file, its fix through the allow-list and a file with a COMMIT behaved as the procedure"
echo "says; $target is dropped."
