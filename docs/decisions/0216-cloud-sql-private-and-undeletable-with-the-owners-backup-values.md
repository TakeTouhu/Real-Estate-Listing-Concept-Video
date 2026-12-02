# ADR-0216 — Cloud SQL, private and undeletable, with the owner's backup values

Status: Accepted (PT-10a6, 2026-12-02). The backup and maintenance
values are the owner's answers to PT-10 Q3 (2026-12-02 08:48Z, every
PT-10 question as recommended); every other setting is the CTO's. A
milestone of production readiness, part 2, approved by the product
owner on 2026-11-26 (row PT-10; the PT-10 split's sixth PR). No
migration, no application code. ADR-0215 is not edited. The PT-10
decisions call this record 0215; ADR numbers move up by one at merge.

## Context

PT-10a4 and PT-10a5 (ADR-0215) gave `infra/tofu/` the network with a
reserved range peered for Cloud SQL's private IP, the bucket, the
registry, the secret containers and the accounts. The code planned no
database. This milestone writes the one Cloud SQL instance and its one
database, with rule P15, the owner's backup and maintenance values
(V16 to V22 of the PT-10 plan, with V20b and V21b), and the CTO's call
C12: `TEMPORARY` on the database revoked from `PUBLIC`. Nothing is
applied: G1 applies, under the owner's authorization A2.

## Decision 1 — One private instance

`database.tf` holds `google_sql_database_instance.main`, named
`vtv-postgres`, `POSTGRES_16`, in `var.region`, with `edition =
"ENTERPRISE"` written: unset means Enterprise Plus for PostgreSQL 16,
a cost nobody approved. Private IP only: `ipv4_enabled = false`, and
`private_network` is the one network, `google_compute_network.this`;
the instance `depends_on` the service networking connection, since
private IP needs the peering first (inferred from the provider's
resources). `ssl_mode = "ENCRYPTED_ONLY"`: every connection is
encrypted (PT-11b proves the client side). No authorized network and
no Private Service Connect. Query Insights is written off: it would
keep query text and client addresses (inferred privacy point). No
database flag. Its one database, `google_sql_database.main`, is named
`vtavision`. Both names are the CTO's constants, chosen in this PR;
the plan names neither.

## Decision 2 — Never deleted by an apply

Both deletion guards are on: OpenTofu's `deletion_protection = true`
and Google's `settings.deletion_protection_enabled = true`, which
refuses a delete through any client. Both the instance and the
database also write `deletion_policy = "PREVENT"`, the provider's own
field, read in 8.12.0's schema as for the bucket (ADR-0215 Decision
2): a destroy or apply that would delete either fails while its state
holds `PREVENT`. The database's is its only guard: a destroy of it
would drop the data on an instance that stays. That field on both is
the CTO's reading of "undeletable".

## Decision 3 — Sizes from inputs

Three new inputs, each with no default (P12): `sql_tier`, validated
as a dedicated-core tier `db-custom-<vCPUs>-<MiB>` (the owner's Q12:
the smallest dedicated-core Enterprise tier); `sql_availability_type`,
`ZONAL` or `REGIONAL`; and `sql_disk_gb`, a whole number of at least
10 (Google's minimum, inferred). The real values are written at G1,
outside the repository. `ci-fixture.tfvars` gives `db-custom-1-3840`,
`ZONAL` and 20: Q12's recommended sizes, but a fixture, not G1's
input; `inputs.json` pins the eight inputs. Disk auto-resize is left
at the provider's `true`, with no limit.

## Decision 4 — The owner's answers to PT-10 Q3

The owner answered PT-10 Q3 on 2026-12-02 at 08:48Z, with every
PT-10 question, as recommended. Each value is an entry of
`infra/approved-values.json` citing its line:

- **V16** automated backups, `enabled`: **true**.
- **V17** backup start, `start_time`: **18:00** UTC (03:00 in Tokyo).
- **V18** backups kept: **7**, `retention_unit` **COUNT**, counted.
- **V19** point-in-time recovery: **true**; logs kept **7** days.
- **V20** final backup when the instance is deleted: **true**.
- **V20** the final backup is kept **30** days.
- **V20b** `retain_backups_on_delete`: **true**; backups stay.
- **V21** maintenance on Sunday, `day` **7** (Monday is 1).
- **V21** maintenance at `hour` **18** UTC.
- **V21** maintenance on the `update_track` **stable**.
- **V21b** `deny_maintenance_period`: **absent**.
- **V22** `statement_timeout`, `lock_timeout` and
  `idle_in_transaction_session_timeout` flags: **absent**.

V16 to V19 are fields of `settings.backup_configuration`, V18 of its
`backup_retention_settings`; V19's days are
`transaction_log_retention_days`. V20 is
`settings.final_backup_config`'s `enabled` and `retention_days`, the
field names read in 8.12.0's schema. The backup location is
`var.region` (P13, P15). V21b is listed on `start_date`, a field every
such period must hold. V22 is listed on `settings.database_flags.value`:
no flag is written, so the three keep PostgreSQL's 0, no limit, as CI
runs today. That entry refuses every flag, wider than the owner's
answer, which names three: the CTO's guard until P7 reads a flag by
its name (TODO). A deny period or any flag written fails as "written,
but listed absent".

## Decision 5 — P15: one private, undeletable instance

The engine's new rule P15 refuses, on the plan: a number of planned
instances or databases other than one; a destroy or a replacement of
either; a deletion policy other than `PREVENT` on either; a database
on no planned instance; and on the instance a planned
`database_version` other than `POSTGRES_16`, an edition other than
`ENTERPRISE` (so one unset, which plans unknown), either deletion
guard not `true`, `ipv4_enabled` not `false`, `ssl_mode` other than
`ENCRYPTED_ONLY`, Query Insights not planned `false` (so unwritten
too), a region or a
backup location not planned as the region (compared without case),
an authorized network written or planned, a `private_network` whose
references name anything but `google_compute_network.this` (so a
second network a condition could pick is refused; a literal
alternative names no reference and is not seen), no `depends_on` the
peering, any of V22's three flags written or planned, whatever the list says,
and, written or planned set, a `master_instance_name`, a
`replica_configuration` (which also holds a replica's password and
key), a replication lag limit, a read pool's settings, the managed
connection pool, a Private Service Connect configuration or Google's
services' private path. It prints an address, a field and the fixed
value it wants, never a planned value. The PT-10 plan names no rule
for Cloud SQL (its P1 to P14 cover other resources), so P15 is a new
id, the CTO's.
P2 now also refuses `root_password_wo`, the write-only form of the
root password, which a root file would hold as a literal.

## Decision 6 — The new types' fields

`schema-fields.json` is regenerated for the two new types. Time
fields, in `time-fields.json`: every V16 to V21 field, the
`deny_maintenance_period` leaves, `settings.database_flags.value`
(not flagged by the name lint, and read as such: a flag's value may
be a time), an authorized network's `expiration_time`, the password
policy's `password_change_interval`, SQL Server's audit intervals, and
`switch_transaction_logs_to_cloud_storage_enabled` (also not flagged:
it moves point-in-time logs, so it is lifecycle behaviour). Every
other flagged field is in `not-time.json` with its reason: a guard, a
location, a version, a description, a restore's or clone's input, a
zone, a count or a reported value. Five are time values that plan
unknown when unwritten, so listing them as time fields would make P7
require an owner entry for a setting no one writes: a replica's
`connect_retry_interval` and `master_heartbeat_period`, a replica's
`replication_lag_max_seconds`, and a read pool's two cooldowns. They
are in `not-time.json` only because P15 refuses each, written or
planned set, by refusing its block or field, as ADR-0215 Decision 15
leaves a binding's condition to P6. The managed connection pool's
flags, which could hold a time and are not flagged, are left
unclassified for the same reason: P15 refuses the pool. A milestone
adding a replica, a read pool or the pool lifts P15's refusal and
lists them as time fields (TODO).

## Decision 7 — `TEMPORARY` revoked from `PUBLIC` (C12, C-18)

`infra/database/revoke-public-temporary.sql` holds one statement,
`REVOKE TEMPORARY ON DATABASE :"DBNAME" FROM PUBLIC;`: psql fills
`DBNAME` with the database it is connected to, so the file names no
database, makes no role and holds no credential. No application code
creates a temporary table, and temporary tables were the one table
creation `PUBLIC` still held (`TODO.md`, PT-9c1). G1 applies it to the
production database with the grants file. CI's `production-mode` job
applies it in the step that makes the provisioning role, right after
the grants file, so the ops command runs in the browser step with
`TEMPORARY` revoked and still passes. This proves the revoke for the
ops role only (C-18, F19): the web app connects as the container's
superuser, which no revoke binds, so running it as a non-owner role is
later work (TODO). A test pins the file's one statement and the job's
line.

## Decision 8 — The fragment

`second-database.tf.fragment`, a second database on the one instance
with the deletion policy `PREVENT`, must be refused by P15 alone. CI's
steps are unchanged but the one `psql` line; still 11 checks.

## Decision 9 — The `postgres` user at G1 (C-21)

No `google_sql_user` and no root password are written (P2 refuses
both). At G1 the `postgres` user gets a generated password kept
outside the repository: the CTO's call C-21.

## Measured

On 2026-12-02, in an empty network namespace with an empty `HOME`
and no credential, with OpenTofu 1.13.11 (its zip's SHA-256 equal to
`TOFU_SHA256`) and the provider's `linux_amd64` zip (SHA-256 equal to
the lock file's `zh:3d9eee56…7eb5c`): `fmt -check`, `validate` and
the plan pass, planning 42 creates (the 40 before, the instance and
the database); the instance's region and backup location plan as
`zz-offline1`, its edition as `ENTERPRISE`, its private network
unknown; its `replica_configuration`, read pool settings, replication
lag and Query Insights' sampling rate plan unknown; the plan and the
schema pass the engine; and `schema-fields.json` is the schema's
list. A custom role with no `stage` plans `GA`. Copies of the root
with, one at a time, a public address, another encryption mode,
either deletion guard off, the edition unset or `ENTERPRISE_PLUS`,
Query Insights on, `POSTGRES_15`, an authorized network, a private
network written as text, no `depends_on`, the database's policy
`DELETE` or a second instance were each refused by P15; a
`statement_timeout` flag by P15 and P7 (V22); a deny period by P7
(V21b); a role at `DISABLED` by P6; a write-only root password by P2.
The four fragments are each refused by their rule alone. On a local
PostgreSQL 16, after the migrations and the grants file, a role
holding only those privileges created a temporary table before the
revoke file was applied and was refused after it, and
`provision-subscription`, run as that role, still provisioned a plan
and exited 0. After review, copies of the root with, one at a time, a
replication lag limit, a `replica_configuration` holding a retry
interval and a password, a `master_instance_name`, a read pool, the
managed connection pool, a Private Service Connect configuration for
another project and Google's services' private path each planned and
were refused by P15 alone.

## Not decided here

- Who reaches the private-IP instance at G1 to make the roles and
  apply the grants and revoke files, and how: PT-10a13 names it for
  G1 (C-17).
- Disk auto-resize and its limit, and the tier's connection count
  against Prisma's pools: cost and sizing, G1 (Q12).
- The `cloudsql.enable_pgaudit` flag: PT-10a7 (C-24), which then reads
  V22 by flag name, since V22 now refuses any flag (TODO).
- Running the web app as a non-owner database role (C-18, TODO).
- How P15 reads a plan made against an instance that already exists:
  its test for a planned value counts `false`, `0` and `""` as set,
  so a stored empty value Google reports there could be refused. CI's
  plan only creates; G1's plan check decides (PT-10a13).

## Consequences

- A plan that opens the instance to the internet, unencrypted
  connections or Query Insights, lets an apply delete the instance or
  drop the database, changes the edition or version, adds a second
  instance, a replica, a read pool, the connection pool or a path in
  through Private Service Connect fails the `infrastructure` check.
- A change of a backup or maintenance value, a maintenance deny
  period or any database flag fails until the owner answers again
  and the list is changed in a reviewed PR.

## Risks

- **`PREVENT` binds from state.** It guards every apply after the
  first; removing either resource takes a reviewed change first, as
  for the bucket.
- **Private IP cannot be removed once set** (Google's page, read in
  the plan's research), and the instance is reachable only from the
  network, as P15 refuses Private Service Connect; G1 proves Cloud
  Run's path (PT-10a10).
- **The ops role alone is proved** under the revoke; the web app's
  role is not, until it stops being the superuser in CI.

## PT-10a6 also

*Added in the same PR. ADR-0215 is merged and is not edited.* P6 now
refuses a planned custom role whose `stage` is anything but `GA` or
unset, such as `DISABLED` or `DEPRECATED`, or not known when planned:
a disabled custom role leaves its bindings inactive.
