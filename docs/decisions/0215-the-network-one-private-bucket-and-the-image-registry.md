# ADR-0215 — The network, one private bucket and the image registry

Status: Accepted (PT-10a4, 2026-12-02). The bucket's and the registry's
delete settings are the owner's answers to PT-10 Q2 (2026-12-02
08:48Z, every PT-10 question as recommended); every other setting is
the CTO's. A milestone of production readiness, part 2, approved by
the product owner on 2026-11-26 (row PT-10; the PT-10 split's fourth
PR). No migration, no application code. ADR-0214 is not edited.
PT-10a5 builds under this ADR too and appends its own section.

## Context

PT-10a1 to PT-10a3 (ADR-0212, ADR-0214) gave `infra/tofu/` its tool,
its APIs and an engine that reads the offline plan, with P1, P7, P12
and P13. The code planned no resource but the APIs. This milestone
writes the network, the one bucket every storage seam uses (ADR-0162
Decision 3) and the image registry, with rule P5, and the values the
owner gave for them (V23 to V27 of the PT-10 plan). Nothing is
applied: G1 applies, under the owner's authorization A2.

## Decision 1 — The network

`network.tf` holds one VPC, `vtv-network`, with no automatic subnets
and regional routing, both written; one subnet, `vtv-run-egress`, in
`var.region`, `10.8.0.0/24`, for Cloud Run's Direct VPC egress, which
Google recommends over a connector; and a reserved internal range,
`vtv-private-services` (a `/16`, `VPC_PEERING`), peered with
`servicenetworking.googleapis.com` for Cloud SQL's private IP
(PT-10a6). No firewall rule, router or NAT: the web service is to
send only private ranges into the VPC (PT-10a10), so mail leaves by
Cloud Run's own path. Names, regional routing and both sizes are the
CTO's constants, inferred to be enough and chosen in this PR (the plan
names only the subnet's `/24`); G1 checks the ranges are free and
large enough. The reserved range is global and stores nothing, so it has no
location for P13 to read.

## Decision 2 — The one private bucket

`storage.tf` holds `google_storage_bucket.content`, named
`<project_id>-content` (written with `format`, since a root file holds
no template), in `var.region`, with uniform bucket-level access,
public access prevention `enforced`, `force_destroy = false` and
`deletion_policy = "PREVENT"`. The last is the provider's own field,
read in 8.12.0's schema: a destroy or apply that would delete the
bucket fails while its state holds `PREVENT`. So an apply cannot
destroy it, and the plan shows it, where `lifecycle { prevent_destroy
}` leaves no trace (measured). No CORS, website, labels or custom
placement: uploads and downloads pass through the web app's signed
links (ADR-0158). Its delete settings are Decision 5's.

## Decision 3 — The image registry

`registry.tf` holds one Docker repository, `vtv-images`, a standard
repository in `var.region`, with `docker_config.immutable_tags = true`
(the field name read in the schema): a tag once pushed is never
moved, and deploys name images by digest. No cleanup policy
(Decision 5). Images are pushed at G1 or G2 (ADR-0192), never by this
code. Who may read it comes with the accounts (PT-10a5).

## Decision 4 — P5: one private bucket

The engine's new rule P5 refuses, on the plan: a number of planned
buckets other than one; a bucket planned without uniform access,
with public access prevention other than `enforced`, `force_destroy`
other than `false` or a deletion policy other than `PREVENT`; one
whose planned location is not the region, compared without case (the
provider upper-cases it), or not known; a destroy or a replacement of
it; a `cors`, `website` or `custom_placement_config` written or
planned; a retention policy planned locked or with its lock not known;
and `allUsers` or `allAuthenticatedUsers` in any written or planned
string of any resource, so a public member in a later binding or
policy document fails too. Planned values are read, so a setting
left to Google's default is refused as well as one written wrong.
The refusals of custom placement, of a destroy or replacement and of a
deletion policy other than `PREVENT` are the CTO's reading of the
milestone's line "in the region, not destroyable by apply"; the PT-10
plan's P5 does not name them.

## Decision 5 — The owner's answers to PT-10 Q2

The owner answered PT-10 Q2 on 2026-12-02 at 08:48Z, with every PT-10
question, as recommended: deleted files restorable for 7 days,
Google's default; no versioning; no automatic deletion rule; no
retention lock; the registry deletes nothing automatically. Each
value is an entry of `infra/approved-values.json` citing its line:

- **V23** soft delete, `retention_duration_seconds`: **604800**.
- **V24** versioning, `versioning.enabled`: **false**.
- **V25** lifecycle rules: **absent**; Google deletes or moves no file.
- **V26** retention policy and object retention: **absent**; no lock.
- **V27** registry cleanup policies: **absent**; no image is deleted.

So a deleted file stays restorable, and billed, for 7 days (604800
seconds), within both the provider's and Google's ranges. V25 to V27
are each listed on a field every such rule or policy must hold:
`lifecycle_rule.action.type`, `retention_policy.retention_period` and
`cleanup_policies.id`; object retention is `enable_object_retention`,
also V26, the CTO's reading of "no retention lock" as covering object
retention too. Writing any of them fails as "written, but listed
absent".
Secrets' expiry and delayed destroy, the rest of Q2, are PT-10a5's.

## Decision 6 — The new types' fields

`schema-fields.json` is regenerated for the six new types. Time
fields, in `time-fields.json`: every leaf of the bucket's
`lifecycle_rule`, `retention_policy` and `autoclass`, its
`soft_delete_policy.retention_duration_seconds`,
`versioning.enabled`, `enable_object_retention`,
`default_event_based_hold` and `cors.max_age_seconds`; every leaf of
the registry's `cleanup_policies` and its `cleanup_policy_dry_run`;
and the subnet's flow-log `log_config.aggregation_interval`. Three
leaves, the two `autoclass` leaves and `default_event_based_hold`,
are not flagged by the name lint and were read as such: `autoclass`
moves files between classes by access, and a default event-based hold
keeps each new file from deletion until released, so both are
lifecycle or retention behaviour. Every other flagged field, a time
Google reports, a `deletion_policy`, `force_destroy`, a routing switch
or a secondary range, is in `not-time.json` with its reason. Read and
not a time field: the bucket's `rpo`, a dual-region replication
setting for a bucket that has one region.

## Decision 7 — No dynamic block

ADR-0214's "A further risk": P7 reads what is written from the plan's
configuration, which leaves a `dynamic` block out. Measured: a
`dynamic "lifecycle_rule"` writing an age-30 delete rule plans that
rule with no trace in the configuration, so an `absent` entry for it
would not fail; a `dynamic "soft_delete_policy"` with no item plans
the block unknown, known only after apply, and P7 then refuses V23 as
left to Google's default. **The preflight refuses a `dynamic` block in any root
file**, whatever its type ("a dynamic block"): no root file uses one,
and a refusal is simpler than reading the block's expansion. The
negative fragments are not preflighted (ADR-0214, Risks) and are
refused cases only.

## Decision 8 — Every location written

The subnet's `region` and the registry's `location` are optional in
the schema and would be filled from the provider. Both are written as
`var.region`, so P13 reads them; the bucket's is required. P13 still
does not require an optional location to be written (TODO).

## Correction to ADR-0214

"Correction to Decision 1" in its "Built in PT-10a3" section says a
schema the engine cannot read as JSON is refused with `Refused: not a
provider schema's JSON`. That holds only when the plan reads: the
plan is read first, so with both unreadable the line is `Refused: not
a plan's JSON`. A test now holds both cases. Its "a file that is no
plan is still refused by P1, P12 and P13" now reads P1, P5, P7, P12
and P13: such a file plans no bucket, and the owner's listed entries
are not in it.

## Measured

On 2026-12-02, in an empty network namespace with an empty `HOME`
and no credential, with OpenTofu 1.13.11 (its zip's SHA-256 equal to
`TOFU_SHA256`) and the provider's `linux_amd64` zip (SHA-256 equal to
the lock file's `zh:3d9eee56…7eb5c`): `fmt -check`, `validate` and
the plan pass, planning 16 creates (ten APIs and the six resources);
the bucket's location plans as `ZZ-OFFLINE1` and its deletion policy
as `PREVENT`, the subnet's and registry's locations as `zz-offline1`;
the plan and the schema pass the engine; and `schema-fields.json` is
the schema's list. The dynamic blocks and `prevent_destroy` were
measured as Decision 7 and Decision 2 say. Copies of the root with
uniform access off, public access prevention `inherited`,
`force_destroy = true`, the deletion policy `DELETE`, a CORS rule, a
website or a locked retention policy, one at a time, were each
refused by P5; a lifecycle rule was refused by P7 as V25's. Both
fragments are still refused by their rule alone.

## Not decided here

- The ranges' sizes, proved at G1.
- Who may read or write the bucket and the registry: PT-10a5.
- Cloud Run's egress setting: PT-10a10.
- The first apply's order: nothing here waits for its API to be
  enabled, so on a new project G1 orders the resources after the APIs,
  by PT-10a13's bootstrap order (F13) or a `depends_on` (TODO).

## Consequences

- A plan that opens the bucket, moves it, lets an apply destroy it or
  adds a second one fails the `infrastructure` check, as does any
  public member.
- A lifecycle rule, a retention policy, object retention, a cleanup
  policy or a change of soft delete or versioning fails until the
  owner answers again and the list is changed in a reviewed PR.

## Risks

- **`PREVENT` binds from state.** It guards every apply after the
  first; removing the bucket takes a reviewed change of this field
  first.
- **Soft-deleted files are billed** for the 7 days they stay
  restorable, as the owner accepted.
- **The ranges are inferred.** A range too small or in use fails at
  G1's apply, not offline.
