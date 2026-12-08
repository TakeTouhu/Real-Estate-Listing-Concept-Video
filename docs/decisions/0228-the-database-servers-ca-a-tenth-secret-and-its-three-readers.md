# ADR-0228 — The database server's CA: a tenth secret and its three readers

Status: Accepted (PT-11b4, 2026-12-08). The CTO's decisions for PT-11
of 2026-12-03, row PT-11b4 and section 2's "b4, b5" line, with the
plan's B-12 and section 8.4's Delivery and Engine bullets as they
amend them. The decisions expected ADR-0229; numbers are given at
merge, 0224 is held for PT-10b6, and this is the next free one, so
PT-11b6's takes the next one free when it merges. A milestone of
production readiness, part 2, approved by the product owner on
2026-11-26. It writes no owner value. No migration, route or stored
value changes, nothing is applied, and CI still runs 13 checks.

Builds on: ADR-0054 Decision 7 (no scheduler, timer or paid call),
ADR-0214 (the policy engine), ADR-0215 Decisions 9, 11 and 13 (the
secret containers, the accounts' bindings and P2), ADR-0219
Decision 3 (a version by its number), ADR-0220 (the jobs and P8),
ADR-0221 (real-plan mode) and ADR-0226 (what Prisma verifies).

## Context

ADR-0226 measured that Prisma 5.22.0 with `sslaccept=strict` checks
the chain against the file `sslcert` names, and the name or address
it dials against the server's certificate, and since PT-11b3 a
production start refuses an address without that file's absolute
path. No Cloud Run container holds the database server's CA. B-12
delivers it by one read-only secret volume. The decisions split that
in two: this milestone is the secret and who may read it; the volume
and its mount on the web service and both jobs are PT-11b5's, and the
server's CA mode is PT-11b6's.

## Decision 1 — The tenth container, with no version in the code

`infra/tofu/secrets.tf` adds `database-server-ca` to
`google_secret_manager_secret.this`, and `infra/policy/secrets.json`
lists it: ten containers. It is user-managed with one replica in the
region, with no rotation, topic, expiry or delayed destroy, as the
other nine (V28). It is to hold the database server's CA certificate.
That is public, not a credential; it is a secret all the same, so it
reaches a container by the path the others take and its version is
named by number (ADR-0219 Decision 3). The code holds no version and
no value: P2 refuses a `google_secret_manager_secret_version`
(ADR-0215 Decision 13). A deployer adds the version at G1 step 5 from
standard input (ADR-0215 Decision 9); which certificate it holds,
under the owner's answer to Q2, and that step's words are PT-11b6's
and PT-11b8's.

## Decision 2 — Three readers

`infra/tofu/iam.tf` adds
`google_secret_manager_secret_iam_member.database_server_ca`, one
instance for each of `migrate`, `ops` and `web`, each adding its
account with `roles/secretmanager.secretAccessor` on that container
alone, with no condition. `infra/policy/iam.json` lists the container
under each account. The web account now reads eight secrets and each
job two; ADR-0215 Decision 11's ten bindings are thirteen.

## Decision 3 — P2: ten

P2's text says ten; its check is unchanged, as it reads
`secrets.json`: a container not listed, a listed one planned twice
and a listed one not planned are refused, now of ten.

## Decision 4 — P6: exactly the three, reading alone

P6 already refuses a binding `iam.json` does not list. It now also
holds the CA's container itself, even if `iam.json` were changed with
the code: every account of `iam.json` reads it, each by the secret
accessor role alone. A reader missing is refused at the container's
address (`<account>, not reading database-server-ca`); any other role
on it (`<role> on database-server-ca, not the accessor role`). A fourth
account, a person, another project's account or a condition is
refused by P6's existing lines, and a person by P8 too.

## Decision 5 — P8 line 5: the ops account's own and the CA

P8 refused the ops account any binding but reading its own secret
(ADR-0220, "Built in PT-10a12b"). It now admits reading the CA too,
by the accessor role, as the binding's one member, and refuses
anything else as before. The decisions name P2, P6 and P12 only; the
ops account must read the CA to verify its server, so this follows
from Decision 2. The CTO's call of 2026-12-08 keeps it as built
(`TODO.md`, "Open in PT-11b4").

## Decision 6 — P12: the version's key

`secret_versions` gains the key `database-server-ca`:
`infra/policy/inputs.json` and `infra/tofu/ci-fixture.tfvars` give it
`"1"`. In CI's mode P12 requires the fixture's map, so the key; with
`--real` a map without it is refused, so G1's input file names the
CA's version. No resource reads that number before PT-11b5's volume.
`variables.tf` is unchanged: its validation still requires a number.

## What the tests show

`tests/infra/policy.test.ts` passes the good plan, which now holds
the container and its three readers, written by hand as
`tofu show -json` writes the other bindings (no OpenTofu ran here).
It refuses a version written in code (P1 and P2), a fourth account,
a person, a version-adding role, an admin role (with P8), the ops
account reading it by a wider role alone, a reader missing, every
reader missing, a reader under a condition, the container not planned
and the version's key missing, in both modes.
It holds the readers' block and the container's line word for word,
and the fixture file's keys to `secrets.json`. A negative fragment,
`ca-fourth-reader`, binds a fourth account on the CA; CI must refuse
its offline plan by P6 alone. The mutations are summarised in
`docs/migration-notes.md`.

## Not here

- The secret volume and its mount, read-only, on the web service and
  both jobs, and P3 admitting exactly that one (PT-11b5).
- `server_ca_mode` and P15 (PT-11b6); the shared CA's DNS name
  (PT-11b6b).
- G1's steps: the CA's version, the address form and the CA's expiry
  read at each release (PT-11b8).

## Consequences

- Each workload account may read the CA; nothing reads it yet.
- G1's input file must give `secret_versions` the CA's number, and
  step 5 must add its version before the second apply.
- G1-07, which reads each secret's policy against `iam.json`, now
  reads ten containers and thirteen of `iam.json`'s workload bindings.

## Risks

- While the check job of PT-11a7 exists it runs as the web account,
  so it can read the CA too; the CA is public.
- A destroyed container takes its version at once (V28); with the
  volume of PT-11b5, no container then starts until a version is
  added again ("Open in PT-10a5").
