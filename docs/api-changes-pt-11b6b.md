# API Changes — PT-11b6b

The database's private DNS name: one private Cloud DNS zone and one
record, and Cloud DNS the twelfth API. Production readiness, part 2.
**No HTTP API change**: no route, request, response, stored value,
audit entry, application permission or migration changes, and no
application code changes. The infrastructure code and its policy
engine change; nothing is applied. No new ADR: ADR-0229 chose the
shared CA, and this summary, the migration notes and `TODO.md`, "Open
in PT-11b6b", record what this milestone decided.

## Why

Under Google's shared CA (ADR-0229) the server certificate names the
instance's DNS name (inferred), and Prisma's strict mode checks the
dialled name (ADR-0226). Google's page on the server CA
(`docs.cloud.google.com/sql/docs/postgres/configure-ssl-instance`,
read 2026-12-08) gives a private services access instance a name of
the form `INSTANCE_UID.PROJECT_DNS_LABEL.REGION_NAME.sql-psa.goog.`
among the instance's `dnsNames`, says "You need to set up DNS
resolution for the DNS name", and, for private connections, to create
the record "in a private DNS zone in the corresponding Virtual
Private Cloud (VPC) network". It names no zone, record type or TTL.

## Infrastructure code

- `infra/tofu/apis.tf` and `infra/policy/apis.json`:
  `dns.googleapis.com`, the twelfth API.
- `infra/tofu/dns.tf` (new):
  - `google_dns_managed_zone.database`, `vtv-database`, visibility
    `private`, seen from `google_compute_network.this` alone; its
    `dns_name` is the one entry of the instance's computed
    `dns_names` ending `.sql-psa.goog.`, so the zone holds that one
    name alone. No forwarding, peering, DNSSEC or logging is written.
  - `google_dns_record_set.database`: in that zone, at its name, type
    `A`, one address, the instance's computed `private_ip_address`.
    No `ttl` is written: its value is the owner's (P7).
  - Neither has a count: like the instance, both exist with
    `workloads` on or off.

## The engine (`infra/policy/check-plan.ts`)

- **P1:** `resource-types.json` admits `google_dns_managed_zone` and
  `google_dns_record_set`; every other DNS type is still refused.
- **P15** (rule text extended; new function `privateName`):
  exactly one zone and one record are planned, at
  `google_dns_managed_zone.database` and
  `google_dns_record_set.database`. The zone is written and planned
  `private`; its `dns_name` written from the instance's `dns_names`
  alone and planned in the `sql-psa.goog.` form or unknown; it is
  seen from exactly one network, written as the one network's `id`
  alone; forwarding,
  peering and a GKE cluster's view are refused written or planned,
  DNSSEC and logging written. The record is written as the zone's
  `name`, at its `dns_name`, type `A`, its data the instance's
  `private_ip_address` alone, each reference pinned exactly; it is
  planned as one address, the instance's planned private IP once
  both are known, with no routing policy.
- **P13:** the rule text names the zone and record global, kept by
  Cloud DNS with no place; no code change.
- **P7:** `schema-fields.json` holds the two types' fields;
  `time-fields.json` lists the record's `ttl`, so a TTL written or
  planned with no owner's entry is refused; `not-time.json` gives a
  reason for each other time-like field (`creation_time`,
  `deletion_policy`, `force_destroy`, and the failover policy's
  `primary_backup` fields, which P15 refuses).

## Tests

- `tests/infra/fixtures/schema-good.json` and
  `infra/policy/schema-fields.json`: the two types, **read from the
  provider's source at its tag v8.12.0**, not cut from an offline
  schema (no OpenTofu on the build machine). CI's `infrastructure`
  job reads the pinned provider's own schema, and P7 refuses any
  difference either way, so a wrong list fails, never passes.
- `tests/infra/fixtures/plan-good.json`: the API, the zone and the
  record, written and planned by hand as `tofu show -json` writes the
  other resources, names and address unknown.
- `tests/infra/policy.test.ts`: a new block. P15 refuses each case
  above; P7 refuses a TTL written, planned or planned unknown; the
  fixture's schema holds the instance's computed names and address;
  `dns.tf` is held word for word. The Monitoring API test counts
  twelve APIs.
- Two negative fragments, each refused by P15 alone:
  `public-dns-zone` (a second zone, public by default) and
  `second-dns-record` (a second record in the zone).

## CI

No workflow change. The `infrastructure` job plans `dns.tf` and the
two fragments with no network and runs the engine on the pinned
schema; its run is the first plan of either type. Still 13 checks.

No `CHANGELOG.md` entry, as for the other PT milestones. Not here:
the addresses' form and host, and G1-54 to G1-56 (PT-11b8).
