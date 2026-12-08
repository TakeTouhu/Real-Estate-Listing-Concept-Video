# ADR-0229 — The database server's CA mode: Google's shared CA

Status: Accepted (PT-11b6, 2026-12-08). The CTO's decisions for PT-11
of 2026-12-03, row PT-11b6 and call C-13, with the plan's B-13 and
section 8.4's "Server CA mode" bullet as they amend them, and the
owner's answer to Q2 of 2026-12-07. The decisions' table expected
ADR-0230 and their amendment of 2026-12-08 the next free number at
merge; this is 0229 (0224 is held for PT-10b6). A milestone of
production readiness, part 2, approved by the product owner on
2026-11-26. No migration, route or stored value changes, nothing is
applied, and CI still runs 13 checks.

Builds on: ADR-0054 Decision 7 (no scheduler, timer or paid call),
ADR-0214 (the policy engine), ADR-0216 (the one Cloud SQL instance and
P15), ADR-0226 (what Prisma verifies) and ADR-0228 (the CA's secret).

## Context

ADR-0226 measured that Prisma 5.22.0 with `sslaccept=strict` checks
the dialled name or address against the server's certificate: one
from the trusted CA that names no host is refused (F4). The plan's
research reads Google's per-instance CA mode,
`GOOGLE_MANAGED_INTERNAL_CA`, as giving a private-IP instance a
certificate that names no host; only Private Service Connect gets a
DNS name in it (`research-platform.md` section 5.2; inferred:
Google's pages were read for the plan, not checked here). So with
that mode a strict address could not connect (section 5.4). The
owner was
asked Q2 and answered on 2026-12-07: Google's shared CA and one
private DNS name for the database, so the server's name is checked.

`infra/tofu/database.tf` wrote no `server_ca_mode`. The pinned
provider's schema (Google 8.12.0, `infra/policy/schema-fields.json`,
`tests/infra/fixtures/schema-good.json`) lists it under
`settings.ip_configuration` as an optional, computed string, so left
unwritten the API's default chooses it (the per-instance CA, per the
research; inferred). The schema names no allowed values; the research lists
three: `GOOGLE_MANAGED_INTERNAL_CA`, `GOOGLE_MANAGED_CAS_CA` and
`CUSTOMER_MANAGED_CAS_CA`, the last with `server_ca_pool`.

## Decision 1 — The shared CA, written

The instance's `ip_configuration` writes
`server_ca_mode = "GOOGLE_MANAGED_CAS_CA"`, so neither the provider
nor the API's default can choose another. Under that mode Google's
regional CAs, shared by instances, sign the server's certificate, and
it holds the instance's DNS name for private services access, the
path this instance uses (research section 5.2; inferred, not checked
here). Since the CA is shared, the name is what ties a certificate to
this instance, and Prisma's strict mode checks it (ADR-0226).

`server_ca_pool` stays unwritten: it names the customer's own CA
Service pool, read only by `CUSTOMER_MANAGED_CAS_CA`.
`custom_subject_alternative_names` and
`server_certificate_rotation_mode` stay unwritten too, as the CTO's
call of 2026-12-08 keeps them ("Open in PT-11b6").

## Decision 2 — P15 requires it, written and planned

P15 now also refuses, at the instance's address:

- `settings.ip_configuration.server_ca_mode, not GOOGLE_MANAGED_CAS_CA`
  when the planned value is missing, unknown or anything else, by the
  list of values the instance must hold;
- `settings.ip_configuration.server_ca_mode, not written as
  GOOGLE_MANAGED_CAS_CA` unless the code writes it exactly once, as
  that constant with no reference: unwritten, from an input, in lower
  case or as another mode is refused;
- `settings.ip_configuration.server_ca_pool, written or planned`,
  added to what the instance may not hold. The brief said only to
  leave the pool unwritten; this refusal is beyond it, and the CTO's
  call of 2026-12-08 keeps it ("Open in PT-11b6").

The rule's text names the mode. No other rule changes.

## Not chosen

- **The per-instance CA, checking the CA alone.** Prisma has no mode
  that checks the chain without the name (ADR-0226).
- **The Cloud SQL Auth Proxy or a connector.** It checks the server
  whatever the mode, but needs a public IP or Private Service
  Connect, `roles/cloudsql.client` and a sidecar or library: a change
  to PT-10's network design (plan section 8.4; research section 5.6).
- **Encryption without verification** (`sslaccept` left at
  `accept_invalid_certs`). Weaker, and PT-11b3's rule refuses it in
  production.
- **The customer's own CA** (`CUSTOMER_MANAGED_CAS_CA`). It needs a CA
  Service pool the owner did not choose.

## The shared CA lasts about a year

The owner accepted, in Q2, that the shared CA lasts about a year
(research section 5.2; inferred, not checked here): a deployer reads
its end date at every release and renews it, with no reminder timer
(ADR-0054 Decision 7); if missed, every connection stops. This
milestone writes no reading, step or alert: the reading at each
release and G1-54 to G1-56 are PT-11b8's. Google's Cloud Run page
says to select the per-instance CA "for instances that you want to
connect to from web applications"; C-13 reads that (inferred) as
about Cloud Run's built-in Cloud SQL connection, not private IP over
TCP, and G1-54 reads it.

## What the tests show

`tests/infra/policy.test.ts` passes the good plan, whose instance now
writes and plans the mode, by hand as `tofu show -json` writes the
other values (no OpenTofu ran here). A new block refuses by P15: the
mode missing, the per-instance CA, the customer's own CA, the mode in
lower case, each written alone and planned alone, written from an
input or as a choice holding it, another mode in a second written
block, and a CA pool written or planned. It finds the mode and the
pool in the pinned schema, and holds the `ip_configuration` block of
`database.tf` word for word. No negative fragment is added: a
fragment can only add a resource, and a second instance would test
P15's count, not the mode. The mutations are summarised in
`docs/migration-notes.md`.

## Not here

- The private Cloud DNS zone and record for the instance's name,
  `dns.googleapis.com` as the twelfth API, and their rules
  (PT-11b6b).
- The addresses dialling that name, the CA's version from the
  instance, its expiry read at each release and G1-54 to G1-56
  (PT-11b8).

## Consequences

- The instance's server certificate is signed by Google's shared CA,
  so the version a deployer adds to `database-server-ca` (ADR-0228)
  is that CA's certificate; which file and command is PT-11b8's.
- A strict address to the private IP is still refused: the name is
  what the certificate holds (inferred, Decision 1). G1 needs
  PT-11b6b's name and PT-11b8's addresses before any container can
  connect.

## Risks

- One cannot move back to the per-instance CA once applied (research
  section 5.2; inferred). Nothing is applied before G1, so the
  instance is created with the shared CA.
- The schema names no allowed values; whether provider 8.12.0 checks
  the value before the API does is not known here. CI's
  `infrastructure` job is the first plan of it.
- A missed renewal stops every connection; the reading at each
  release is the control.
- P15 counts a stored `""` as set, so a plan of the instance once it
  exists may show `server_ca_pool` as `""` and be refused; G1-09
  measures it.
