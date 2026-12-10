# ADR-0248 — The operator's defect listing

Status: Accepted (PT-16c, 2026-12-10). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, calls C-21 and C-22 with findings S5, S7, F3
and S18, and the CTO's amendment "PT-16c (PR to be opened)" of
2026-12-10, which wins over the plan's sections 6.5 and 6.6. A
milestone of production readiness, part 2, approved by the product
owner on 2026-11-26. No migration, setting or production value; CI
still runs 13 checks. The command runs against development and CI
databases only.

Builds on: ADR-0069 (the invoicing export, whose shape this follows:
Decision 2, the operator command, and Decision 5, the audit), ADR-0205
(the ops command's refusals, exit codes, reduced errors and start
check), ADR-0243 (the work-defects table) and ADR-0244 (who records
what). **Supersedes in part ADR-0243 Decisions 3 and 5**: the table
has one reader now (Decision 4 below).

## Context

Since PT-16b the composition plan, composition and the final
validation record each defect they catch in `work_defects`, and
nothing reads a record. An operator needs to find which job or
version is held, and why, before operator recovery exists (PT-22b).
The CTO's call C-21 gives the listing the invoicing export's shape;
C-22 keeps it out of the ops image until it has a role of its own.

## Decision 1 — The command line (C-21, S7)

`pnpm --filter @app/ops list-work-defects`, from
`apps/ops/src/bin/list-work-defects.ts`, reads its options with
`node:util`'s `parseArgs`, strict, no positionals:

- `--since`, required: an instant with an explicit offset, checked
  against the calendar by `apps/ops/src/instant.ts`; inclusive,
  against each record's `createdAt`;
- `--organization`, optional: that organization's records alone;
- `--operator`, required, at most 200 characters, and `--reason`,
  required, at most 500: the export's limits.

Every refusal exits 2 and prints fixed lines and the usage, never a
value, by provisioning's own rules (ADR-0205 Decision 1, items 1 to
5), whose checks the listing imports rather than copies: an address
with a user or password in any argument; what `parseArgs` cannot
read, naming at most an option shaped `^--[a-z-]+$` and never
Node.js's message; a control, line-separator or bidirectional
character in a free-text value; an organization id outside
`[A-Za-z0-9_-]`, or over 100 characters. `--operator` or `--reason`
not given is named as required, and a blank value is refused too; a
missing `--since` gets the instant's own line. The export's
echo of `parseArgs`'s message is not followed (S7).

## Decision 2 — Start check, read, audit (C-21, S7)

1. **Start check.** After the arguments and before any database
   client, provisioning's environment rule (ADR-0205 Decision 4, with
   PT-11b3's rule for the address): no `DATABASE_URL`, and in
   production a setting that widens what Node.js trusts or an address
   that does not verify the server, each one line naming no value;
   exit 4.
2. **Read-only.** `createWorkDefectListingRepository` (`@app/database`)
   reads the records at or after `--since`, oldest first, by
   `createdAt` then id, through Prisma's `findMany` alone. Each row
   passes the domain's record check (ADR-0243 Decision 2) before
   anything is audited, so the step, family and code shown are closed
   values. The organization and subject ids are the writers' own
   rows' ids, which that check holds to be not empty and gives no
   length or shape bound.
3. **Audited before shown.** In the same transaction, one `AuditLog`
   row per organization listed, action `work_defect.listed`
   (`WORK_DEFECT_LISTED_AUDIT_ACTION`, named and placed as the
   export's `unit_purchase.exported`), no actor user, resource the
   organization, metadata `{ operator, reason, count }`, trimmed. The
   insert reads back its id alone, as provisioning's does. The
   records are returned only once the transaction commits, and printed
   only then. An empty result reads nothing to audit, so nothing is
   audited (C-21); with `--organization`, the same.

`AuditLog.action` is a string column, so the new action needs no
migration. No test closes a list of audit actions.

## Decision 3 — Output and exit codes (ADR-0205 Decisions 2 and 3)

One line per record: `createdAt` as an ISO 8601 UTC instant, the
organization id, the step, the subject id, the family and the code,
separated by spaces; then the count line:

~~~
N work defects of M organizations listed; each organization listed was audited.
~~~

Each noun is singular for a count of one.

An empty result prints one fixed line, which names `--organization`
when it was given, never its value. The operator's name and reason are
not printed (S7).

Exit codes: 0 listed, or nothing to list; 2 unusable arguments; 3 not
completed; 4 not started. Nothing is refused once the arguments and
the environment pass, so 1 is not used. A run that throws, the read or
any audit insert, prints one line, which opens with
`Not completed (<code>):` and says that nothing was listed and that
whether its audit entries were written is not known; the code is
reduced as ADR-0205 Decision 3 reduces it, and nothing of the listing
is printed.

A failure to disconnect adds provisioning's line and keeps the code.

## Decision 4 — The table's one reader

This supersedes in part ADR-0243 Decisions 3 and 5, which held that
no production file reaches the table through Prisma's model and that
nothing reads it. Now the listing's repository is the one production
file that names `workDefect`, once, as `workDefect.findMany(`, with no
raw statement and no table name; `createWorkDefectListingRepository`
is named by the package index and the command's entry alone. The
writer's rules stand: one file names `work_defects`, by one
`INSERT … ON CONFLICT DO NOTHING`, and nothing updates, deletes or
counts the table. Nothing in the web app names it.

## Decision 5 — No production runner yet (C-22, S5, S18)

The command, its entry and its `package.json` script only. The ops
image's Dockerfile and CI job, ADR-0206, the ops grants file and the
infrastructure are unchanged, and the image gets no dispatch; the
provisioning code it bundles exports its refusals, with no change in
what it does, and the bundle holds no listing code. The ops role
writes `organization_subscriptions`, billing mutation, which ADR-0054
Decision 6 keeps apart from operator recovery. The listing's
own read-only role, grants file, secret and job come with PT-22a's
operator sign-in or the job-declaration row, whichever is first, and
A5 waits on them (TODO "Open in PT-16c"). Until then it runs against
development and CI databases only, never production from a
workstation. The operator's name is declared, not signed in
(ADR-0054 Decision 6; TODO "Replace the plan-provisioning command
with an operator console").

## Considered and not done

- **The read in `createWorkDefectRepository`.** Its static test holds
  that file to one `INSERT`; a reader beside it would loosen that.
- **Auditing a query that finds nothing.** C-21 decides an empty
  result audits nothing, as the export's Decision 5 does (S7 item 4).
- **More audit metadata, such as `--since`.** The plan's section 6.5
  names three keys, `{ operator, reason, count }`, which C-21 leaves
  standing; `--since` is not one of them.
- **Reusing provisioning's run wrapper.** Its exit-3 line says a
  replay writes nothing; a listing run again writes new audit rows.

## Consequences

- `@app/domain` exports `WORK_DEFECT_LISTED_AUDIT_ACTION` and the
  types `WorkDefectListing`, `WorkDefectListingRequest` and
  `ListedWorkDefect`; `@app/database` exports
  `createWorkDefectListingRepository`.
- `apps/ops/src/provision-subscription.ts` exports `holdsCredential`,
  `NOT_ALLOWED`, `ORGANIZATION_ID`, `reducedCode` and
  `environmentProblems`, and `parseFailure` takes the caller's
  options; provisioning's own lines are unchanged.
- An audit entry names its organization by foreign key. A record
  whose organization no longer exists makes every listing that
  reaches it stop with exit 3 and show nothing. No code deletes an
  organization today; the retention item says what happens then.
- The read and its audit entries run in one Prisma interactive
  transaction with no time of its own, so Prisma's default applies: a
  listing whose read and audits outlast it fails as not completed,
  exit 3, and shows nothing. No bound on a listing is set (TODO "Open
  in PT-16c").

## Tests

`apps/ops/src/list-work-defects.test.ts`: each option, limit and
refusal, no value in any line; the start check's lines; the record
lines, the count and the empty line, with no operator or reason; exit
0 and 3 and the disconnect line; the entry's order and its exit 2 and
4, run through `tsx`. `tests/integration/work-defect-listing.db.test.ts`
on PostgreSQL: the records at or after the instant, oldest first; one
audit row per organization with its count, actor null; one
organization alone; nothing audited for an empty result; an audit
insert refused by its foreign key leaves no audit row, prints nothing
of the listing and exits 3; the records unchanged.
`packages/database/src/work-defect-repository.test.ts`: Decision 4's
rules, and Decision 2's record check before the first audit insert,
which reads back its id alone.
`packages/domain/src/entitlement/units-overview-shape.test.ts` lists
the two new files of `apps/ops/src`, held to its bans.
