# API Changes — PT-10a6

Cloud SQL, private and undeletable, with the owner's backup and
maintenance values; `TEMPORARY` revoked from `PUBLIC` (ADR-0216).
Production readiness, part 2. **No API change**: no route, request,
response, stored value, setting, permission or migration changes, and
no application code. What changes is the infrastructure code, the
policy engine and its lists, one SQL file and one line of CI's
`production-mode` job. Nothing is applied, deployed or pushed. The
repository keeps no OpenAPI file; this summary is the change record.

## The code

- `infra/tofu/database.tf`: `google_sql_database_instance.main`
  (`vtv-postgres`), PostgreSQL 16, edition `ENTERPRISE`, in
  `var.region`, private IP only on `google_compute_network.this` after
  the peering, `ENCRYPTED_ONLY`, Query Insights off, no database flag,
  `deletion_protection`, `deletion_protection_enabled` and
  `deletion_policy = "PREVENT"`, with the owner's backup and
  maintenance values; and `google_sql_database.main` (`vtavision`),
  also `PREVENT`. No user and no password.
- `infra/tofu/variables.tf`: three inputs with no default,
  `sql_tier` (`db-custom-<vCPUs>-<MiB>`), `sql_availability_type`
  (`ZONAL` or `REGIONAL`) and `sql_disk_gb` (a whole number, at least
  10); `ci-fixture.tfvars` and `infra/policy/inputs.json` hold their
  fake values.

## The owner's list

`infra/approved-values.json` holds the owner's answers to PT-10 Q3,
citing ADR-0216 Decision 4: V16 backups on; V17 start `18:00`; V18 7
backups, counted; V19 point-in-time recovery on, 7 days of logs; V20
a final backup kept 30 days; V20b backups kept on deletion; V21
maintenance on day 7 (Sunday) at hour 18, track `stable`; V21b no
deny period and V22 no database flag, each `absent`. V22's entry
refuses every flag, wider than the owner's three: the CTO's guard.

## The engine

`node infra/policy/check-plan.ts <plan.json> <schema.json>` now also
refuses, as **P15**, a number of instances or databases other than
one, a destroy or replacement of either, a deletion policy other than
`PREVENT`, a database on no planned instance, and on the instance a
version other than `POSTGRES_16`, an edition other than `ENTERPRISE`,
either deletion guard off, a public address, an encryption mode other
than `ENCRYPTED_ONLY`, Query Insights not written off, a region or a
backup location outside the region, an authorized network, a private
network whose references name anything but the one network, no wait
for the peering, and a `statement_timeout`, `lock_timeout` or
`idle_in_transaction_session_timeout` flag; and, written or planned
set, a replica's settings, a read pool, the managed connection pool,
Private Service Connect or Google's services' private path. As
**P6**, a custom role whose stage is not `GA` or unset; as **P2**, a
`root_password_wo`. It
prints `Policies passed: P1, P2, P5, P6, P7, P12, P13, P15.` The two
types are on `resource-types.json`, their fields in the regenerated
`schema-fields.json` and classified.

## The database

`infra/database/revoke-public-temporary.sql` holds `REVOKE TEMPORARY
ON DATABASE :"DBNAME" FROM PUBLIC;`, for psql, which names the
connected database. CI's `production-mode` step "Make the
provisioning role" applies it after the grants file, before the
browser step runs the ops command.

## Tests

- `tests/infra/policy.test.ts`: the fixtures hold the instance, the
  database and the three inputs; each P15 case is refused; a custom
  role at `DISABLED`, `DEPRECATED` or `BETA`, or with its stage not
  known, fails P6; a write-only root password fails P2; the list holds
  V16 to V22.
- `tests/container-images.test.ts`: the revoke file holds its one
  statement and no credential, and the provisioning step's lines,
  with the revoke after the grants, are pinned.
- `tests/infra/negative/second-database.tf.fragment`: a second
  database on the instance, refused by P15 alone in CI.
