# API Changes — PT-10a7

The 7-year record bucket, its sink and the ops log view; ordinary app
logs kept in the region; no token URL kept; the break-glass audit
mechanism (ADR-0217). Production readiness, part 2. **No API change**:
no route, request, response, stored value, setting, permission or
migration changes, and no application code. What changes is the
infrastructure code and the policy engine and its lists. Nothing is
applied, deployed or pushed. The repository keeps no OpenAPI file;
this summary is the change record.

## The code

- `infra/tofu/logging.tf`: the log bucket `vtv-records` in
  `var.region`, 2557 days, unlocked, `PREVENT`; the sink `vtv-records`
  into it, keeping the `vtv-migrate-job` and `vtv-ops-job` jobs'
  entries and the Data Access audit entries of Secret Manager and
  Cloud SQL; Data Access audit logs (`DATA_READ`, no member exempt)
  for `secretmanager.googleapis.com` and `cloudsql.googleapis.com`;
  the log view `vtv-ops` on that bucket (`resource.type =
  "cloud_run_job"`), which shows both jobs, wider than planned, and
  is open for the CTO before PT-10a12 binds the runners to it; the
  log bucket `vtv-app-logs` in `var.region`, 30 days, unlocked, with
  the sink `vtv-app-logs` routing every Cloud Run revision's and job's
  entry into it; and two exclusions of `_Default`: those same entries,
  and every entry whose `httpRequest.requestUrl` holds `token=`. Each
  sink excludes the latter too. Each sink's destination and the view's
  bucket are built from the project, the region and the bucket's id.
  Cloud SQL's own database logs are not routed and stay in
  `_Default`. Every filter is inferred; G1 proves it.
- `infra/tofu/database.tf`: the instance writes the flags
  `cloudsql.enable_pgaudit` `on` and `pgaudit.log` `none`.

## The owner's list

`infra/approved-values.json` holds the owner's answers to PT-10 Q4 and
Q5(b), citing ADR-0217 Decision 4: V29 the record's 2557 days, V29b
the app logs' 30 days, and V30 the record unlocked, extended to the
app bucket. It also holds V29c, the two pgaudit flags: not an owner
value but the CTO's mechanism C-24, which serves Q4's break-glass
answer. ADR-0216's one V22 entry, which refused every flag, is
now three entries naming `statement_timeout`, `lock_timeout` and
`idle_in_transaction_session_timeout`, still citing ADR-0216. An
entry may hold `name`: it is about the one block of its field's list
with that name, such as one database flag.

## The engine

`node infra/policy/check-plan.ts <plan.json> <schema.json>` now also
refuses, as **P16**, a log bucket, sink, `_Default` exclusion or log
view not on the new `infra/policy/logging.json` at its address, or one
listed and not planned, destroyed, replaced or in another project; a
bucket with another id, outside the region, locked or not planned
unlocked, or the record bucket not `PREVENT`; a sink's destination or
a view's bucket referencing no bucket or another resource than its
listed one, or not planned known as that bucket's; a name or filter
not the list's; a disabled sink or exclusion; a sink with a writer of
its own; and any sink whose exclusions are not exactly the token URLs'
one. As **P6**, an audit config not exactly `iam.json`'s new `audit`
(each service once, its log types, the project, no member exempt). As
**P7**, a database flag with no entry of its name, an `absent` one
written, a listed one not written or planned as listed. It prints
`Policies passed: P1, P2, P5, P6, P7, P12, P13, P15, P16.` The five
types are on `resource-types.json`, their fields in the regenerated
`schema-fields.json` and classified.

## Tests

- `tests/infra/policy.test.ts`: the fixtures hold the logging
  resources, the audit configs and the flags; each P16, P6 audit and
  flag case is refused; the list holds V22 by name, V29, V29b, V30 and
  V29c; `logging.json` holds the app logs' exclusion equal to their
  sink's filter.
- `tests/infra/negative/token-urls-kept.tf.fragment`: a third sink
  keeping app logs with no token exclusion, refused by P16 alone in
  CI.
