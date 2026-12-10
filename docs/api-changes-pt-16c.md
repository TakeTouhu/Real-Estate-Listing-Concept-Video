# API Changes — PT-16c

The operator's defect listing (ADR-0248). Production readiness, part
2. No migration, dependency, setting or customer-visible text. No
route changes.

## HTTP

No route or answer changes. Nothing in the web app reads or names the
table.

## Database

No schema change. The listing reads `work_defects` (migration 39,
ADR-0243) and inserts one `audit_logs` row per organization listed,
action `work_defect.listed`, in one transaction. It writes nothing to
`work_defects`.

## Operator command

~~~
pnpm --filter @app/ops list-work-defects --since <instant>
  [--organization <id>] --operator <name> --reason <why>
~~~

One line per record at or after `--since`, oldest first, then a
count, or one fixed line when there is none. Exit codes 0 listed or
nothing to list, 2 unusable arguments, 3 not completed, 4 not started
(ADR-0248 Decision 3). Development and CI databases only
(C-22): the ops image's Dockerfile and CI job, ADR-0206, the ops
grants file and the infrastructure are unchanged; the provisioning
code the image bundles exports its refusals (below), with no change in
what it does, and the bundle holds no listing code.

## Internal API

- `@app/domain`: `WORK_DEFECT_LISTED_AUDIT_ACTION`, and the types
  `WorkDefectListing`, `WorkDefectListingRequest` and
  `ListedWorkDefect`.
- `@app/database`: `createWorkDefectListingRepository(prisma)`, whose
  `listForOperator` reads and audits in one transaction.
- `apps/ops/src/provision-subscription.ts` exports `holdsCredential`,
  `NOT_ALLOWED`, `ORGANIZATION_ID`, `reducedCode` and
  `environmentProblems`, and `parseFailure` takes the caller's
  options, for the listing to call; provisioning's lines and exit
  codes are unchanged.

## Logs and exit codes

The new command's own (above). No other command changes.

## Tests and CI

`apps/ops/src/list-work-defects.test.ts`,
`tests/integration/work-defect-listing.db.test.ts`, and the two guards
ADR-0248 names under "Tests". No new CI check: the `verify` and
`database` jobs run them.

Not applicable: the architecture and sequence diagrams (no new
component: one more operator command beside the export, whose row in
`docs/architecture.md` gains an amendment), the ER diagram (no schema
change), OpenAPI (no route changes), `CHANGELOG.md` (no entry for
this plan's PRs).
