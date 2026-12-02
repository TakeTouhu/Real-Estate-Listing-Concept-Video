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
bucket alone, its destination built from the project, the region and
the bucket's id, so the plan knows it (Decision 9). Its filter keeps
two kinds of entry:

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
  is G1's, in PT-10a13's list. C-24 turns on `DATA_READ` alone: G1
  proves that a `SELECT`, a write and a DDL statement are each
  recorded with it; if a write is not, `DATA_WRITE` goes back to the
  CTO (TODO).

All of it reaches the 7-year bucket by Decision 2's filter.

## Decision 4 — The owner's answers to PT-10 Q4 and Q5(b), and C-24's flags

The owner answered PT-10 Q4 and Q5(b) on 2026-12-02 at 08:48Z, with
every PT-10 question, as recommended. Each value below is an entry of
`infra/approved-values.json` citing its line:

- **V29** the record bucket's `retention_days`: **2557**, 7 years.
- **V29b** the app log bucket's `retention_days`: **30**.
- **V30** both log buckets' `locked`: **false**, written.
- **V29c**, C-24's mechanism: `cloudsql.enable_pgaudit` **on**.
- **V29c**, C-24's mechanism: `pgaudit.log` **none**.

V29 holds the job records and the break-glass records (Q4: job-run
and audit records 7 years, unlocked; every statement of a break-glass
session and every read of a secret's value, kept 7 years). V29b holds
the Cloud Run logs, 30 days (Q4), in the region: Q5(b) moved them to
a regional bucket, so V29b takes the form section 4 of the PT-10
decisions gives for that case, written at 30 days. V30 on the record
is Q4's "unlocked"; on the app bucket it extends that answer to the
30-day bucket, as a lock is irreversible. V29c is not an owner value:
it is this record's id for the two flags of the CTO's call C-24, the
mechanism Q4's break-glass answer needs, pgaudit on and recording
nothing until G1.

S7's `fixed` entry for `_Default`'s 30 days is not listed: an entry
needs a planned address, and `_Default` is not a managed resource here
(P16 refuses one). `_Default` still keeps 30 days, in Google's global
store, what reaches it: the Data Access audit entries, the pgaudit
entries and Cloud SQL's own database logs (inferred; Decision 5, "Not
decided here").

## Decision 5 — Ordinary app logs in the region (Q5(b))

App logs hold email and client addresses. Every entry of a Cloud Run
service revision or job is routed by
`google_logging_project_sink.app_logs` into
`google_logging_project_bucket_config.app_logs` (`vtv-app-logs`), in
`var.region`, 30 days (V29b), unlocked (V30); and
`google_logging_project_exclusion.app_logs` drops the same entries,
by the same filter, from `_Default`, the bucket in Google's global
store, which a project cannot move. So no Cloud Run entry is kept
in `_Default`; Cloud Run's Admin Activity audit entries stay in
`_Required`, outside the region (inferred; Not decided here). The
jobs' entries are in both regional buckets: the record keeps them 7
years. Cloud SQL's own database logs
(`cloudsql_database`) are not routed. PostgreSQL's `DETAIL` lines can
hold a key's value, such as an email address on a unique-key
conflict, so those logs can hold customer email addresses, and they
stay in `_Default` (inferred). Whether they also move to the region
under Q5(b) is the CTO's call (TODO); this record does not widen the
routing without it.

## Decision 6 — No token URL kept (C-14)

`google_logging_project_exclusion.token_urls` drops from `_Default`
every entry whose `httpRequest.requestUrl` holds `token=`, and each of
the two sinks excludes the same entries, so no kept request log holds
a token in its own address. The filter reads the address alone, as
C-14 says ("whose URL"). A request whose `Referer` carries a token
page's address is kept: the token pages set `strict-origin`, but a
request the browser starts before it reads that tag may send the full
address under the site's `strict-origin-when-cross-origin` (inferred).
G1 checks a token page's own requests for it, and widening the filter
to `httpRequest.referer` is the CTO's call (TODO). A token outside any
URL is the application's later work (TODO). The load balancer's
logging is PT-10a11's, written off.

## Decision 7 — The ops log view, wider than planned: open for the CTO

`google_logging_log_view.ops` (`vtv-ops`) on the record bucket is
what the ops job's runners are to read; binding them to it is
PT-10a12's. A view's filter may name only a source, a resource type
and a log, joined by AND (the provider's schema text), so it cannot
name one job: it shows `resource.type = "cloud_run_job"`, both jobs'
entries and the audit entries about them, never a break-glass record.
That is wider than plan 6.10, under which a runner "reads the run's
receipt and no other log", and than C-23, under which runners see
only a view of the ops job: a runner would also read the migrate
job's output. What that output holds is not proved here; Prisma's
migrate command prints the host, the database and the schema, and no
password (inferred). This departure is not settled by this record. It
is the CTO's, before PT-10a12 binds `roles/logging.viewAccessor` to
`vtv-ops`: accept the wider view in a record, or give the ops job's
entries a sink and a bucket of their own, which needs P16's listing
of one record bucket changed (TODO).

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
bucket not `PREVENT`; a sink's destination or a view's bucket that
references no bucket or another resource than its listed bucket, or is
not planned known as that bucket's (built from the project, the region
and the bucket's id, so the plan knows it); a name or filter other
than the list's; a disabled sink or exclusion; a sink with a writer of
its own; and a sink whose exclusions are not exactly the token URLs'
one, enabled. It prints an address and a field, never a filter. The
PT-10 plan names no rule for logging, so P16 is a new id, the CTO's.
Retention other than listed and a lock written on are P7's (V29, V29b,
V30). P6 allowed no project-level IAM type; it now allows
`google_project_iam_audit_config` exactly as `iam.json`'s new `audit`
lists it: each service once, its log types exactly, in the project, no
member exempt, written or planned; any other service, `allServices`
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

On 2026-12-02, in an empty network namespace with an empty `HOME` and
no credential, with OpenTofu 1.13.11 (its zip's SHA-256 equal to
`TOFU_SHA256`) and the provider's `linux_amd64` zip (SHA-256 equal to
the lock file's `zh:3d9eee56…7eb5c`): `fmt -check`, `validate` and the
plan pass, planning 51 creates (the 42 before, two log buckets, two
sinks, two `_Default` exclusions, the view and two audit configs);
both buckets plan in `zz-offline1`, unlocked, at 2557 and 30 days;
each sink's destination and the view's bucket plan known, as their
bucket's; the view's location and the sinks' and exclusions' project
plan unknown; the record bucket plans `PREVENT`, the app bucket's
deletion policy unknown; each audit config plans `DATA_READ` with no
exempt member; the instance plans the two pgaudit flags; the plan and
the schema pass the engine; and `schema-fields.json` is the schema's
list. Copies of the root with, one at a time, a second record bucket
(P16 and P7), retention 2556, the lock on or unwritten (P7, and P16
for the lock), the record bucket's policy `DELETE`, the record sink
pointed at the app bucket or at a destination written as text, either
sink without its token exclusion or with a second exclusion, the
`_Default` token exclusion removed or disabled, the app sink disabled
or narrowed, the view's filter widened, the app bucket in `global`
(P13 and P16), were each refused by P16; an exempt member,
`allServices` and `DATA_WRITE` added by P6; a
`log_min_duration_statement` flag, `pgaudit.log` at `all` or pgaudit's
flag removed by P7; and a `statement_timeout` flag by P7 (V22) and
P15. After review, the same way: a record sink whose destination was a
function of the bucket's `id` (its first form,
`storage.googleapis.com/` before it, or `replace` to a Pub/Sub topic)
or whose `bucket_id` was replaced by a topic was refused by P16 alone.
The five fragments are each refused by their rule alone. The filters
themselves are not run offline: G1 proves them.

## Not decided here

- The runners' `roles/logging.viewAccessor` on the ops view: PT-10a12.
- Whether break-glass and secret-read entries also leave `_Default`,
  where Google keeps them 30 days in its global store, readable by
  anyone with the project's log access (TODO). Google's `_Required`
  bucket keeps Admin Activity audit entries 400 days in its global
  store and no project can route them out (inferred).
- The cost of 7 years of records and of Data Access logs (T4, G1).
- The ops view's width (Decision 7): the CTO, before PT-10a12.
- Whether Cloud SQL's database logs move to the region (Decision 5)
  and whether the token filter also reads `Referer` (Decision 6): the
  CTO.
- `DATA_WRITE`: not turned on; G1 proves writes are recorded without
  it (Decision 3).

## Consequences

- A plan that keeps Cloud Run's logs outside the region, keeps a token URL,
  adds or locks a log bucket, routes the record elsewhere, exempts a
  member from the audit logs or writes a database flag not on the
  list fails the `infrastructure` check.
- A change of a retention, the lock or a flag fails until the owner
  answers again and the list is changed in a reviewed PR.

## Risks

- **Every filter is inferred.** A wrong field name drops records
  silently; G1 proves each kind arrives, and a wrong name is a
  reviewed change to `logging.tf` and `logging.json`.
- **The destination's form is inferred.** It is written as the
  bucket's own id form, `projects/<id>/locations/<region>/buckets/
  <bucket>`, after `logging.googleapis.com/`; G1's apply proves Google
  takes it.
- **A dumped credential** (C-23): an override printing
  `database-url-ops` would sit in the 7-year record and the ops view;
  the procedure rotates it.
