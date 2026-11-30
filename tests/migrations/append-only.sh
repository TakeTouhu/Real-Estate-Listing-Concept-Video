#!/usr/bin/env bash
# Refuses a change to a migration the parent already holds (ADR-0191).
#
#   bash tests/migrations/append-only.sh <parent prisma dir> <head prisma dir> [<parent ADR dir> <head ADR dir>]
#
# Each argument is a folder holding `migrations/`, as `packages/database/prisma` does. Prisma cannot see an edited,
# renamed or deleted migration once it has been applied, so CI refuses one before it can reach a database:
#
# - every migration folder in the parent exists in the head, with the same entries and the same bytes;
# - `migrations/migration_lock.toml` is the same;
# - every name only the head holds sorts after the parent's last, in byte order;
# - every name only the head holds matches ^[0-9]{14}_[a-z0-9_]+$ and holds none of the words the tripwire tests
#   filter on (mfa, queue, delivery, recovery, phase). Names the parent already holds are never judged by these.
#
# The one exception (ADR-0193 Decision 6): `migration-replacements.txt` in the head's prisma dir, lines "<migration
# folder> <ADR file name>", '#' comments and blank lines aside. An entry is honoured only when the parent's list lacks
# that line, the parent holds the folder, and the ADR is in <head ADR dir> but not in <parent ADR dir> (docs/decisions
# of each); then only that folder's migration.sql may differ, and must. Without the ADR dirs nothing is honoured. A
# malformed line, or a new entry that fails one of these, is a fault. Whether the migration ever finished on a shared or
# production database is for the ADR and its reviewers: this script sees no database.
#
# It prints each offending name with the rule it breaks and exits 1, or exits 0. It reads no setting and no database.
set -euo pipefail
export LC_ALL=C

if [ "$#" -ne 2 ] && [ "$#" -ne 4 ]; then
  echo "usage: append-only.sh <parent prisma dir> <head prisma dir> [<parent ADR dir> <head ADR dir>]" >&2
  exit 2
fi
parent="$1/migrations"
head="$2/migrations"
for dir in "$parent" "$head" "${@:3}"; do
  if [ ! -d "$dir" ]; then
    echo "no folder: $dir" >&2
    exit 2
  fi
done
list="migration-replacements.txt"

faults=0
fault() {
  echo "$1: $2"
  faults=$((faults + 1))
}

# The migration folders of a migrations folder, one name per line, in byte order.
names() {
  find "$1" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | sort
}

# The entries of one migration folder, relative to it, in byte order.
entries() {
  (cd "$1" && find . -mindepth 1 | sort)
}

# The allow-list's lines in a prisma dir, as they are; no list has none.
listed() {
  if [ -f "$1/$list" ]; then cat "$1/$list"; fi
}

# "<name> <ADR>" for each honoured entry, one per line.
honoured=""
line_no=0
while IFS= read -r line || [ -n "$line" ]; do
  line_no=$((line_no + 1))
  [[ -z "$line" || "$line" == "#"* ]] && continue
  if [[ ! "$line" =~ ^([0-9]{14}_[a-z0-9_]+)\ ([0-9]{4}-[a-z0-9-]+\.md)$ ]]; then
    fault "$list" "line $line_no is not \"<migration folder> <ADR file name>\""
    continue
  fi
  name="${BASH_REMATCH[1]}"
  adr="${BASH_REMATCH[2]}"
  # A line the parent's list held permits nothing: a permit stands for the pull request that adds it only.
  grep -qxF -- "$line" <<< "$(listed "$1")" && continue
  if grep -qE "^$name " <<< "$honoured"; then
    fault "$name" "is on the allow-list twice"
  elif [ ! -d "$parent/$name" ]; then
    fault "$name" "is on the allow-list, but the parent holds no such migration"
  elif [ "$#" -ne 4 ]; then
    fault "$name" "is on the allow-list, but no ADR folders were given to check $adr"
  elif [ ! -f "$4/$adr" ]; then
    fault "$name" "is on the allow-list, but the head's ADR folder does not hold $adr"
  elif [ -e "$3/$adr" ]; then
    fault "$name" "is on the allow-list, but $adr is not new: the parent already held it"
  else
    honoured="$honoured$name $adr"$'\n'
  fi
done < <(listed "$2")

parent_names="$(names "$parent")"
head_names="$(names "$head")"
last=""
count=0
swapped=0

while IFS= read -r name; do
  [ -n "$name" ] || continue
  last="$name"
  count=$((count + 1))
  if [ ! -d "$head/$name" ]; then
    fault "$name" "is in the parent but not in the head (deleted or renamed)"
    continue
  fi
  if [ "$(entries "$parent/$name")" != "$(entries "$head/$name")" ]; then
    fault "$name" "holds different files in the head than in the parent"
    continue
  fi
  replaced=0
  permit="$(grep -E "^$name " <<< "$honoured" || true)"
  [ -n "$permit" ] && replaced=1
  while IFS= read -r entry; do
    [ -d "$parent/$name/$entry" ] && [ -d "$head/$name/$entry" ] && continue
    if [ ! -f "$parent/$name/$entry" ] || [ ! -f "$head/$name/$entry" ]; then
      fault "$name" "changed ${entry#./} after the parent held it"
    elif ! cmp -s "$parent/$name/$entry" "$head/$name/$entry"; then
      if [ "$replaced" -eq 1 ] && [ "$entry" = "./migration.sql" ]; then
        replaced=2
      else
        fault "$name" "changed ${entry#./} after the parent held it"
      fi
    fi
  done <<< "$(entries "$parent/$name")"
  if [ "$replaced" -eq 1 ]; then
    fault "$name" "is on the allow-list, but its migration.sql is unchanged"
  elif [ "$replaced" -eq 2 ]; then
    swapped=$((swapped + 1))
    echo "$name: migration.sql replaced, as the allow-list's new entry and docs/decisions/${permit#* } permit"
  fi
done <<< "$parent_names"

lock="migration_lock.toml"
if [ -e "$parent/$lock" ] || [ -e "$head/$lock" ]; then
  if [ ! -f "$parent/$lock" ] || [ ! -f "$head/$lock" ] || ! cmp -s "$parent/$lock" "$head/$lock"; then
    fault "$lock" "differs from the parent's"
  fi
fi

while IFS= read -r name; do
  [ -n "$name" ] || continue
  [ -d "$parent/$name" ] && continue
  if [ -n "$last" ] && [[ ! "$name" > "$last" ]]; then
    fault "$name" "is new but sorts before the parent's last migration, $last"
  fi
  if [[ ! "$name" =~ ^[0-9]{14}_[a-z0-9_]+$ ]]; then
    fault "$name" "is new and does not match ^[0-9]{14}_[a-z0-9_]+$"
  fi
  for word in mfa queue delivery recovery phase; do
    if [[ "$name" == *"$word"* ]]; then
      fault "$name" "is new and holds the word $word, which the tripwire tests filter on"
    fi
  done
done <<< "$head_names"

if [ "$faults" -gt 0 ]; then
  echo "$faults fault(s): an applied migration is never edited, renamed or deleted; add a new one (ADR-0191)."
  exit 1
fi
if [ "$swapped" -gt 0 ]; then
  echo "Append-only: the parent's $count migration(s) are unchanged but for $swapped the allow-list replaces."
else
  echo "Append-only: the parent's $count migration(s) are unchanged."
fi
