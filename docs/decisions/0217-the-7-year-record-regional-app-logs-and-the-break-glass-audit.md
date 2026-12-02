# ADR-0217 — The 7-year record, app logs in the region, no token URL kept, and the break-glass audit

Status: Accepted (PT-10a7, 2026-12-02). The retention and lock values
are the owner's answers to PT-10 Q4 and Q5(b) (2026-12-02 08:48Z,
every PT-10 question as recommended); the routing, the filters, the
exclusions and the audit mechanism are the CTO's calls C-14 and C-24.
A milestone of production readiness, part 2, approved by the product
owner on 2026-11-26 (row PT-10; the PT-10 split's seventh PR). No
migration, no application code. ADR-0216 is merged and is not edited.
The PT-10 decisions call this record 0216; ADR numbers move up by one
at merge.

## Context

ADR-0053 Decision 7 keeps audit records 7 years. ADR-0207 leaves where
the production jobs' execution record is kept to PT-10, and TODO.md
gives PT-10 and G1 "an audit mechanism for any break-glass SQL" (the
CTO's call C-10), a precondition of `docs/operator-procedures.md`.
Google keeps a project's ordinary logs 30 days in `_Default`, a
bucket in Google's global store, and Cloud Run's request logs carry
the request's address, query included: upload and download links
carry their signed token there. ADR-0216 listed V22 on every database
flag, so the `cloudsql.enable_pgaudit` flag could not be written.
Nothing is applied: G1 applies, under the owner's authorization A2.

## Decision 1 — The 7-year record bucket

`logging.tf` holds `google_logging_project_bucket_config.records`,
the log bucket `vtv-records`, in `var.region`, with its retention and
lock written (Decision 4) and `deletion_policy = "PREVENT"`, read in
8.12.0's schema as for the bucket and Cloud SQL (ADR-0215, ADR-0216),
so no apply destroys it while its state holds `PREVENT`. Locking is
not written on: it is irreversible, and a locked bucket's retention
can never change.

## Decision 2 — What reaches it, by one sink

`google_logging_project_sink.records` (`vtv-records`) writes into that
bucket alone, its destination referencing the bucket's id. Its filter
keeps two kinds of entry:

- every entry of a Cloud Run job named `vtv-migrate-job` or
  `vtv-ops-job`: the runs' own output and the audit entries that
  start, change or delete either job, which name the job the same way;
- every Data Access audit entry of Secret Manager or Cloud SQL
  (Decision 3), the break-glass records.

The filter text is inferred, from Google's query language and the
fields such entries are read to hold; G1 proves that each kind
arrives and that nothing else does (S9). The job names are the CTO's,
equal to their accounts' ids (C-20): PT-10a12 names its two jobs so,
or changes this filter in the same PR. The sink writes as Google's own
service agent; a sink into a bucket of its own project needs no grant
(inferred; G1 proves it).

## Decision 3 — The break-glass audit mechanism (C-24)

- `google_project_iam_audit_config.data_read` turns on Data Access
  audit logs of type `DATA_READ`, with no member exempt, for
  `secretmanager.googleapis.com`, so every read of a secret's value is
  recorded, and for `cloudsql.googleapis.com`. C-24 says "Cloud SQL
  admin": this record reads it as the service name Cloud SQL's audit
  entries carry, `cloudsql.googleapis.com`, not the API's
  `sqladmin.googleapis.com` (inferred; G1 proves pgaudit's entries
  arrive).
- The instance writes two flags: `cloudsql.enable_pgaudit` on, and
  `pgaudit.log` `none`, so pgaudit records nothing for any role.
- At G1 a person creates the `pgaudit` extension and sets
  `pgaudit.log = 'all'` on the break-glass role alone, so every
  statement of a break-glass session is recorded (inferred: the
  setting change made in that session is itself recorded). That step
  is G1's, in PT-10a13's list.

All of it reaches the 7-year bucket by Decision 2's filter.

## Decision 4 — The owner's answers to PT-10 Q4 and Q5(b)

The owner answered PT-10 Q4 and Q5(b) on 2026-12-02 at 08:48Z, with
every PT-10 question, as recommended. Each value is an entry of
`infra/approved-values.json` citing its line:

- **V29** the record bucket's `retention_days`: **2557**, 7 years.
- **V29b** the app log bucket's `retention_days`: **30**.
- **V30** both log buckets' `locked`: **false**, written.
- **V29c** the database flag `cloudsql.enable_pgaudit`: **on**.
- **V29c** the database flag `pgaudit.log`: **none**.

V29 holds the job records and the break-glass records (Q4: job-run
and audit records 7 years, unlocked; every statement of a break-glass
session and every read of a secret's value, kept 7 years). V29b holds
ordinary app logs, 30 days, in the region (Q4, Q5(b)); no `_Default`
entry is listed, since no app log is kept there (Decision 5). V29c is
this record's id for the two flags of C-24, the mechanism Q4's
break-glass answer needs: pgaudit on, recording nothing until G1.

## Decision 5 — Ordinary app logs in the region (Q5(b))

App logs hold email and client addresses. Every entry of a Cloud Run
service revision or job is routed by
`google_logging_project_sink.app_logs` into
`google_logging_project_bucket_config.app_logs` (`vtv-app-logs`), in
`var.region`, 30 days (V29b), unlocked (V30); and
`google_logging_project_exclusion.app_logs` drops the same entries,
by the same filter, from `_Default`, the bucket in Google's global
store, which a project cannot move. So no app log is kept outside the
region. The jobs' entries are in both regional buckets: the record
keeps them 7 years.

## Decision 6 — No token URL kept (C-14)

`google_logging_project_exclusion.token_urls` drops from `_Default`
every entry whose `httpRequest.requestUrl` holds `token=`, and each of
the two sinks excludes the same entries, so no kept log holds a
signed link's token. A token outside any URL is the application's
later work (TODO). The load balancer's logging is PT-10a11's, written
off.

## Decision 7 — The ops log view

`google_logging_log_view.ops` (`vtv-ops`) on the record bucket is
what the ops job's runners are to read (plan 6.10); binding them to
it is PT-10a12's. A view's filter may name only a source, a resource
type and a log, joined by AND (the provider's schema text), so it
cannot name one job: it shows `resource.type = "cloud_run_job"`, both
jobs' entries and the audit entries about them, never a break-glass
record. A runner therefore also reads the migrate job's output, which
holds no secret (ADR-0192); limiting the view to the ops job would
take a bucket of its own (TODO).

## Decision 8 — P7 reads a flag by its name; V22 narrowed

ADR-0216's V22 entry, `absent` on `settings.database_flags.value`,
refused every flag, wider than the owner's three (ADR-0216 Decision
4). An entry of the list may now hold `name`: it is then about the one
block of the field's list with that name. V22 becomes three `absent`
entries, `statement_timeout`, `lock_timeout` and
`idle_in_transaction_session_timeout`, each still citing ADR-0216's
answer, and V29c two `value` entries. A flag with no entry of its name
is refused as "a time field written, not listed", so no other flag
passes either; P15 keeps refusing the three time limits by name.

## Decision 9 — P16, and P6's audit configs

The engine's new rule P16 refuses, on the plan: a log bucket, sink,
`_Default` exclusion or log view not on `infra/policy/logging.json` at
its address, so a second record bucket or a takeover of `_Default`;
one listed and not planned, so an exclusion missing; one destroyed,
replaced or in another project; a bucket with another id, planned
outside the region, locked or not planned unlocked, or the record
bucket not `PREVENT`; a sink or view whose bucket is referenced other
than as its listed bucket, or whose destination, when planned, is
not that bucket's; a name or filter other than the list's; a disabled
sink or exclusion; a sink with a writer of its own; and a sink whose
exclusions are not exactly the token URLs' one, enabled. It prints an
address and a field, never a filter. The PT-10 plan names no rule for
logging, so P16 is a new id, the CTO's. Retention other than listed
and a lock written on are P7's (V29, V29b, V30).
P6 allowed no project-level IAM type; it now allows
`google_project_iam_audit_config` exactly as `iam.json`'s new `audit`
lists it: each service once, its log types exactly, in the project,
no member exempt, written or planned; any other service, `allServices`
included, is refused.

## Decision 10 — The new types' fields

`schema-fields.json` is regenerated for the five new types. Time
fields: a log bucket's `retention_days` and `locked`. In
`not-time.json`, with their reasons: the deletion policies, a view's
creation and update times and a bucket's reported state. The
unflagged fields were read: none holds a time; a sink's and an
exclusion's `disabled` and an audit config's exempt members are
P16's and P6's.

## Decision 11 — The fragment

`token-urls-kept.tf.fragment`, a third sink keeping app logs with no
token exclusion, must be refused by P16 alone. CI's steps are
unchanged; still 11 checks.

## Measured

On 2026-12-02, in an empty network namespace with an empty `HOME`
and no credential, with OpenTofu 1.13.11 (its zip's SHA-256 equal to
`TOFU_SHA256`) and the provider's `linux_amd64` zip (SHA-256 equal to
the lock file's `zh:3d9eee56…7eb5c`): `fmt -check`, `validate` and
the plan pass, planning 51 creates (the 42 before, two log buckets,
two sinks, two `_Default` exclusions, the view and two audit
configs); both buckets plan in `zz-offline1`, unlocked, at 2557 and
30 days; each sink's destination, the view's bucket and location, and
the sinks' and exclusions' project plan unknown; the record bucket
plans `PREVENT`, the app bucket's deletion policy unknown; each audit
config plans `DATA_READ` with no exempt member; the instance plans
the two pgaudit flags; the plan and the schema pass the engine; and
`schema-fields.json` is the schema's list. Copies of the root with,
one at a time, a second record bucket (P16 and P7), retention 2556,
the lock on or unwritten (P7, and P16 for the lock), the record
bucket's policy `DELETE`, the record sink pointed at the app bucket or
at a destination written as text, either sink without its token
exclusion or with a second exclusion, the `_Default` token exclusion
removed or disabled, the app sink disabled or narrowed, the view's
filter widened, the app bucket in `global` (P13 and P16), were each
refused by P16; an exempt member, `allServices` and `DATA_WRITE`
added by P6; a `log_min_duration_statement` flag, `pgaudit.log` at
`all` or pgaudit's flag removed by P7; and a `statement_timeout` flag
by P7 (V22) and P15. The five fragments are each refused by their
rule alone. The filters themselves are not run offline: G1 proves
them.

## Not decided here

- The runners' `roles/logging.viewAccessor` on the ops view: PT-10a12.
- Whether break-glass and secret-read entries also leave `_Default`,
  where Google keeps them 30 days in its global store, readable by
  anyone with the project's log access (TODO). Google's `_Required`
  bucket keeps Admin Activity audit entries 400 days in its global
  store and no project can route them out (inferred).
- The cost of 7 years of records and of Data Access logs (T4, G1).

## Consequences

- A plan that keeps app logs outside the region, keeps a token URL,
  adds or locks a log bucket, routes the record elsewhere, exempts a
  member from the audit logs or writes a database flag not on the
  list fails the `infrastructure` check.
- A change of a retention, the lock or a flag fails until the owner
  answers again and the list is changed in a reviewed PR.

## Risks

- **Every filter is inferred.** A wrong field name drops records
  silently; G1 proves each kind arrives, and a wrong name is a
  reviewed change to `logging.tf` and `logging.json`.
- **The destination is read by reference.** P16 sees which bucket a
  sink names, not the constant text around it, as P15 reads the
  network; a known planned destination is compared whole.
- **A dumped credential** (C-23): an override printing
  `database-url-ops` would sit in the 7-year record and the ops view;
  the procedure rotates it.
