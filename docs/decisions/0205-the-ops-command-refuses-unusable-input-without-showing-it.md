# ADR-0205 — The ops command refuses unusable input without showing it

Amends ADR-0066 Decision 1 (exit codes; input refusals).

Status: Accepted (PT-9a1, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 (the
plan named in `docs/production-readiness-part2-gap-analysis.md`, its
row PT-9: the ops image, so an operator can set up a customer's plan
in production). No migration. PT-9a1 builds Decision 1. PT-9a2 takes
no ADR of its own (the CTO's split, call C-2): what it is to build is
recorded here as "Built in PT-9a2", planned, not built. ADR-0066 itself
is not edited.

## Context

`provision-subscription` (ADR-0066 Decision 1) is to run as a container
job, from an image PT-9b builds and PT-10 deploys. What it prints then
goes to the job's log, which the CTO's call C-7 keeps for the 7 years
of ADR-0053 Decision 7's audit retention. Before this ADR:

- On an unusable command line it printed Node.js's own `parseArgs`
  message, which quotes the argument it could not read. Measured on
  Node.js 22.23.4: a stray `postgresql://u:p@h/d` and an option
  `--postgresql://u:p@h/d` are both printed whole. The CTO's review
  (S6 and F1) found this.
- A free-text value was only trimmed and length-checked. A line break
  in any of the four free-text options reached the printed receipt or
  the audit entry's metadata: `--organization`, `--contract` and
  `--operator` the receipt, and `--contract`, `--operator` and
  `--reason` the audit entry. So a value could add a forged line to
  the log (S7).
- An unreachable database exited 1, the same code as "refused", and
  printed a stack and the database host (measured in the CTO's lab).
- The usage line named `pnpm`, which the image will not hold (F10).

## Decision 1 — Input refusals (built in PT-9a1)

Each refusal exits 2, prints a fixed line and the usage, and never
shows the value it refuses. Nothing is read from the database first,
so nothing is written or audited, as before.

1. **An address with a user or a password, in any argument.** Before
   `parseArgs` reads anything, every raw argument, option names and
   inline values included, is matched against two patterns, ignoring
   case: `[a-z][a-z0-9+.-]*://[^/\s]*@` (an address with a user part)
   and `\b(password|passwd|pwd|sslpassword)=` (a password key
   wherever it starts a word, as in `?password=x`, libpq's
   `host=db password=x` or the inline `--contract=password=x`, but
   not inside `newpassword=`; the CTO widened the design's `[?&;]`
   after review). A match prints `An argument holds an address with
   a user or password; it is not shown.` An address with no user or
   password is accepted, because a reason may cite an order link (the
   CTO's call C-12).
2. **What `parseArgs` cannot read** maps by the error's `code` to fixed
   text:
   - `ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL`: `Positional arguments are
     not accepted.`
   - `ERR_PARSE_ARGS_UNKNOWN_OPTION`: `An unknown option was given.`
     The option is named, as `An unknown option was given: --channel.`,
     only if it matches `^--[a-z-]+$`.
   - `ERR_PARSE_ARGS_INVALID_OPTION_VALUE`: `--<name> needs a value.`,
     where the name is always one of the command's own six options,
     or `Unreadable arguments.` when no such option is found.
   - Anything else: `Unreadable arguments.`

   The option is found by reading the arguments again without
   `strict`, never from Node.js's message.
3. **Characters that can forge or hide a line.** `--organization`,
   `--contract`, `--operator` and `--reason` refuse the Unicode control
   characters (C0, DEL and C1), U+2028, U+2029 and the bidirectional
   controls U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069,
   each as `--<name> holds a character that is not allowed`. The raw
   value is checked before it is trimmed, so a line break at either
   end is refused, not dropped.
4. **The organization id's shape.** `--organization` must match
   `^[A-Za-z0-9_-]+$` once trimmed, the shape the browser tests already
   read from the Units link (`tests/e2e/support/owner.ts`), or it is
   refused as `--organization may hold only letters, digits, "_" and
   "-"`.
5. **The length limits stay** (100, 200, 200 and 500 characters), as do
   the plan's three names and the calendar-checked start.
6. **The usage** starts `Usage: provision-subscription`. The arguments
   are the same whether the command runs through `pnpm` or as the job;
   ADR-0066 Decision 1's `pnpm --filter @app/ops provision-subscription`
   stays the development path.

DEL (U+007F) is refused with the C0 and C1 controls: it is a control
character in Unicode's `Cc` category, which the check reads whole.

## Decision 2 — Exit codes 0, 1, 2, 3 and 4 (built in PT-9a2)

- **0**: the organization has this plan afterwards.
- **1**: refused.
- **2**: the arguments are unusable.
- **3**, not completed: `Not completed (<code>): whether anything was
  written is not known. Run it again with the same arguments: a replay
  writes nothing.` Running it again is safe because of ADR-0066
  Decision 1's replay rule. If the connection is lost after the commit,
  the replay answers that the organization already has exactly this
  plan.
- **4**, not started: `Not started: <NAME> <ADR-0184 reason>. Nothing
  was written; the job's configuration must change before it is run
  again.` It covers a refused setting and a missing `DATABASE_URL`.

## Decision 3 — Errors reduced to a code (built in PT-9a2)

What the run throws is never printed. `<code>` is the first of:

1. the error's `errorCode` (Prisma's initialization errors);
2. its `.code` (Prisma's known request errors);
3. its class name, if it matches `^[A-Za-z]+$`;
4. otherwise `UNKNOWN`.

A failure to disconnect after a printed result keeps that result's exit
code and adds one fixed line, `Disconnect failed (<code>); the result
above stands.` Before a result, it is exit 3. A stack is never printed.

## Decision 4 — The start check is a misconfiguration check (built in PT-9a2)

Before any database client exists, the command refuses:

- where `NODE_ENV` is production, as in the web app, a non-empty
  `NODE_DEBUG`, `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_OPTIONS`,
  `NODE_USE_SYSTEM_CA` or `OPENSSL_CONF`, with ADR-0184's reasons;
- whatever `NODE_ENV` is, a missing `DATABASE_URL`, naming the
  variable only (the PT-9 plan's PT-9a tests).

The five-name rule moves verbatim out of `serverEnvSchema` into
`trustWideningProblems(env)`, so the web app's refusals keep their
messages.

It is consistency with ADR-0184, not a control. Code that
`NODE_OPTIONS` loads runs before the check (ADR-0184 Decision 1), so it
stops a misconfigured start and does not stop someone who controls the
job's environment. That boundary is the platform's: an execution may
override the arguments only (ADR-0206, to come in PT-9b, and the
owner's Q1). Nor is it the database's TLS control. Prisma connects
through its own engine, which Node.js's TLS settings do not reach
(inferred), and the database's TLS path is PT-10's and G1's
(`docs/production-readiness-completion.md`).

## Decision 5 — What is unchanged

ADR-0066 Decision 1 stands in everything else:

- a replay of the same plan, start and contract writes nothing;
- the subscription and its `subscription.provisioned` audit entry are
  written in one transaction;
- the plan is always `SALES_ASSISTED`, with no channel option;
- the audit entry has no actor user and records the declared operator
  and reason.

ADR-0066 Decision 2 (the privilege, and its accepted cost) is not
changed here.

## Accepted cost

A mistyped organization id that names another existing organization is
refused with that organization's plan, start and contract reference,
as ADR-0066 Decision 1 decides ("the command shows what the
organization already has"). In the job's log, those facts are read
only by the named VTaVision operators, and are kept as the owner's Q1
and the CTO's call C-7 decide. The CTO keeps the receipt (C-11, S12).

## Built in PT-9a2

Planned, not built:

- exit 3 and exit 4 (Decision 2) and the reduced code (Decision 3), in
  `apps/ops/src/bin/provision-subscription.ts` through pure functions
  in `apps/ops/src/provision-subscription.ts`;
- `trustWideningProblems(env)` in `packages/shared/src/env.ts`, called
  by `serverEnvSchema`, with `env.test.ts`'s pinned messages unchanged;
- the start check before `getPrismaClient()` (Decision 4);
- the disconnect failure in both positions (Decision 3);
- `select: { id: true }` on the audit insert, which changes no
  behaviour, so the job's role needs to read only `audit_logs.id`
  (inferred; proved in PT-9c1);
- tests for each, and the database test
  `tests/integration/units-provisioning.db.test.ts` kept green.

## Not decided here

- Who may run the job, and on what terms: the owner's Q1.
- The ops image, its CI job and the platform boundary: ADR-0206 (PT-9b).
- The two other operator commands, `cancel-unit-purchase` and
  `export-unit-purchases`, stay development-only (the plan's call C1)
  and still print `parseArgs`'s own messages (`TODO.md`).

## Consequences

- An argument holding an address with a user part, or a password key
  in one of the shapes Decision 1 names, is refused and never printed,
  whatever its case. Other shapes pass; Risks gives examples.
- A printed receipt or audit entry cannot hold a line break or one of
  the bidirectional controls Decision 1 names from the command line;
  a conflict's receipt also prints the stored contract reference,
  which this check never saw. U+061C passes (Risks).
- An organization id outside `[A-Za-z0-9_-]` is refused before the
  database is read. The product's own ids are all within it: `org_`
  and base64url (`randomId` in `packages/shared/src/crypto.ts`).

## Risks

- **A lower-case-only secret given as an unknown option is named**,
  for example `--hunter-two`, because the decided rule names an option
  matching `^--[a-z-]+$`. The user and password patterns do not see a
  bare word.
- **Some pasted credentials pass the two patterns**, for example a
  user part's password holding an unencoded `/` or a space
  (`postgresql://u:pa/ss@h/d`), a listed key with a space before `=`,
  which libpq allows (`password = x`), and a key the list does not
  name (`db_password=x`, `PGPASSWORD=x`). Such a value is accepted,
  so `--contract` or `--operator` would print it in the receipt, and
  `--contract`, `--operator` or `--reason` would store it in the audit
  entry.
  Widening the patterns further is open (`TODO.md`).
- **Other invisible characters pass**, such as U+200B (zero width
  space) and U+061C (the Arabic letter mark, a bidirectional mark the
  decided list does not name). They cannot start a new log line.
  Whether to refuse them is open (`TODO.md`).
