# API Changes — PT-9a1

The operator command `provision-subscription` refuses unusable input
without showing it (ADR-0205 Decision 1). No migration, no route, no
permission, no page and no setting changes. The repository keeps no
OpenAPI file; this summary is the change record.

## What an operator sees

Each refusal below exits 2, as an unusable command line always has,
and prints the line shown, then the usage. Nothing is read from or
written to the database.

| Input | Printed |
| --- | --- |
| Any argument holding an address with a user or password (`x://u:p@h`, `https://u@h`, any case), or a `password=`, `passwd=`, `pwd=` or `sslpassword=` key wherever it starts a word (`?password=`, `host=db password=`, `--contract=password=`), but not inside `newpassword=` | `An argument holds an address with a user or password; it is not shown.` |
| A stray argument, or one after `--` | `Positional arguments are not accepted.` |
| An unknown option such as `--channel` | `An unknown option was given: --channel.` |
| An unknown option not matching `^--[a-z-]+$` | `An unknown option was given.` |
| An option with no value, or followed by one starting with `-` (other than a lone `-`) | `--<name> needs a value.` |
| Anything else `parseArgs` refuses | `Unreadable arguments.` |
| A control character (C0, DEL, C1), U+2028, U+2029 or a bidirectional control in `--organization`, `--contract`, `--operator` or `--reason` | `--<name> holds a character that is not allowed` |
| `--organization` outside `^[A-Za-z0-9_-]+$` | `--organization may hold only letters, digits, "_" and "-"` |

Before, an address with a user or password was accepted inside a
value, and printed as Node.js quoted it when it was a stray argument
or an option; an unknown option was always quoted; and the last two
rows were accepted.

The usage's first line is now `Usage: provision-subscription \`. The
arguments are the same through `pnpm --filter @app/ops
provision-subscription`, which stays the development path.

Unchanged: the receipts of a provision, a replay and a refusal, the
exit codes 0, 1 and 2, every option required, the length limits, the
plan names and the start's checks. Exit codes 3 and 4 are PT-9a2's.

## Code

- `apps/ops/src/provision-subscription.ts`: `parseProvisionArguments`
  scans the raw arguments first, maps `parseArgs` failures by `code`,
  and checks each free-text value before trimming it.
  `CREDENTIAL_REFUSAL` is exported for the tests.
- `apps/ops/src/bin/provision-subscription.ts` is unchanged.

## Tests

`apps/ops/src/provision-subscription.test.ts`: each credential form
above, in a stray argument, an unquoted reason, an option name, an
inline value and an upper-case scheme; an address without a user
accepted; a stray argument; unknown options named and not named; a
missing and an ambiguous value, and a lone `-` taken as a value; the
fixed fallback for a failure with no option to name; 21 characters in
each of the four options; five organization ids refused and one
accepted; the usage's first line. Each refusal is asserted to hold
none of the refused value.
