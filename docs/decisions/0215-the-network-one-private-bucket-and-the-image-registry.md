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

## Built in PT-10a5

*Appended in PT-10a5, 2026-12-02 (the PT-10 split's fifth PR; the
CTO's calls C-9, C-15 and C-20, findings F9, F17, F20, S10 and S15).
No new ADR: the next free number stays 0216. The text above is not
edited. V28 is the owner's answer to PT-10 Q2; every other setting
here is the CTO's.*

**Decision 9 — Nine secret containers.** `secrets.tf` holds
`google_secret_manager_secret.this`, one container for each name of
`infra/policy/secrets.json`: `database-url-web`, `session-secret`,
`healthcheck-api-token`, `storage-signing-secret`, `mfa-secret-key`,
`smtp-user` and `smtp-password` for the web service,
`database-url-migrate` and `database-url-ops` for the jobs. Each is
user-managed, with one replica in `var.region` (P13). There is no
version and no value: a person adds each value at G1, outside the
repository, the plan and the state. No rotation and no topic (P1), no
label, annotation or type. No container holds a provider's key: the
video provider stays `fake` (ADR-0054 Decision 7).

**Decision 10 — The owner's answer to the rest of PT-10 Q2.** The
owner answered on 2026-12-02 at 08:48Z, with every PT-10 question, as
recommended: secrets have no expiry and no delayed destroy.

- **V28** `ttl`, `expire_time`, `version_destroy_ttl`: **absent**.

So no container or version expires, and a version destroyed is
destroyed at once. Three entries of `infra/approved-values.json` cite
that line, one per field. `expire_time` plans as known only after
apply (measured), so P7 requires its entry even unwritten.

**Decision 11 — Three accounts, one custom role, ten bindings.**
`iam.tf` holds the accounts `vtv-web-run`, `vtv-migrate-job` and
`vtv-ops-job` (C-20), with no key and no project-level role. The
custom role `vtvWebObjects` (no hyphen, C-20; stage `GA`) holds
exactly `storage.objects.create`, `delete`, `get` and `list`, the RD-3a
list with ADR-0196's delete, and is bound to the web account on the
bucket alone. Its name is written with `format` from the role's
`role_id`, since the role's `id` plans unknown (measured), and P6
reads planned values. The web account reads its seven secrets, each
job its one, through `roles/secretmanager.secretAccessor` on each
container. Every binding is an `_iam_member`, which adds one member
and leaves others, such as Google's own agents, in place; a binding
or a policy would own a whole member list (inferred). No account gets
`storage.buckets.*`, any `setIamPolicy`, any `iam.serviceAccounts.*`
permission, `roles/cloudsql.client` or the registry: Cloud Run pulls
an image from the project's own registry with its service agent
(inferred; G1 proves it). No worker account (plan C9); the ops job's
runners are PT-10a12's. `infra/policy/iam.json` holds this set.

**Decision 12 — The default accounts deprivileged (S10, C-15).**
`google_project_default_service_accounts.this`, the type read in
8.12.0's schema, with `action = "DEPRIVILEGE"`, which takes Editor
from the project's default accounts, and `restore_policy = "NONE"`,
so destroying the code gives nothing back; the schema says
`DEPRIVILEGE` ignores a revert anyway, and `NONE` is the CTO's, so no
reading of that is needed. It `depends_on` the APIs: the default
Compute Engine account exists only once Compute Engine is on, so run
earlier it would find none, and the account made later would keep
Editor (inferred). It is the one resource that waits for the APIs;
the rest of the first apply's order stays PT-10a13's.

**Decision 13 — P2: no secret value (C-9, F9, F20, S15).** P2 refuses
a `google_secret_manager_secret_version`, `google_service_account_key`
or `google_sql_user`, declared or planned; a `root_password` or
`secret_data`, written or planned; an input marked `sensitive`; a
planned secret container not on `secrets.json`, or named for a
provider (a word of its name is `fal`, `stripe`, `vertex` or
`wavespeed`), or not known, or planned in a project other than
`var.project_id`; a listed one planned twice; and a listed one not
planned. On every container of a later service or job, a name matching
`^WAVESPEED_`, `^FAL_` or `VIDEO_PROVIDER` is refused in either form;
a name taken from a secret must be one of the seven secret names of
`secrets.json`; a plain value may not have one of those names, or a
name the image guard's `BANNED_ENV` matches. That list now lives in
`secrets.json`, and `tests/container-images.test.ts` builds its
`BANNED_ENV` from it, unchanged. A PEM block, a URL with a password, a
PostgreSQL URL, an `AIza` key, a `ya29.` token or a `"private_key"`
field is refused in any written or planned string and in any file
under `infra` and `tests/infra`; only the negative fragments (F20) and
a local `tofu init`'s `infra/tofu/.terraform` are skipped, each at its
one path, and a link or any other entry that is not a plain file is
refused unread, so nothing is followed outside the repository. It
prints a path, an address or an environment name, never what matched.
Of the plan's values, the scan reads those known when planned; one
known only at apply is not read there. So the preflight now refuses,
in the root files, a call of a function that reads the operator's
machine (any name starting `file`, `templatefile`, `pathexpand`,
`abspath`), renders a template (`templatestring`) or is new at each
apply (`uuid`, `timestamp`, `bcrypt`), wherever its name stands before
`(`: a file read would put the operator's local file into the plan,
the state and Google while CI plans the fallback. A planned value
built from a resource's attribute is still not read (TODO). The dummy
token stays `offline-plan-not-a-token`, pinned by the workflow guard
since PT-10a1, and `variables.tf` already holds `ops_runners` to one
or two `user:` entries (S15).

**Decision 14 — P6: least privilege (C-15, C-20).** P6 refuses a
planned account, custom role or binding not on `iam.json`, and one on
it not planned; an account, custom role or secret binding planned in a
project other than `var.project_id`, or with a `project` written in
the code and unknown when planned, since an expression known only at
apply could name any project (one neither written nor known is the
provider's, so the input's), so another project's secret of the same
name never stands in for a planned one; an account planned twice, or
one created whose `create_ignore_already_exists` is not false or
unset, since an account taken over keeps the keys and grants made
outside the code; a custom role whose permissions are not
`iam.json`'s, or that holds a `storage.buckets.*`, `setIamPolicy` or
`iam.serviceAccounts.*` permission; a binding to `roles/owner`,
`editor` or `viewer`, `roles/iam.serviceAccountUser` or
`serviceAccountTokenCreator`, or any role naming `admin`; a binding
with a condition; a member other than a listed account of the project,
so any `user:`, `group:` or public member on a secret or the bucket; a
binding on no planned bucket or secret; an account key; a
`google_project_iam_*` binding; any other IAM binding or policy type;
the default accounts not deprivileged exactly once with nothing
restored; and a Cloud Run service or job without `service_account`. It
never prints a member. P5's public-member check reads the new binding
types too, so `allUsers` there fails P5 as well as P6.

**Decision 15 — The new types' fields.** `schema-fields.json` is
regenerated for the six new types. The secret's `ttl`, `expire_time`,
`version_destroy_ttl` and `rotation` leaves are time fields; its
`create_time`, `deletion_policy` and `deletion_protection`, each
account's and the role's `deletion_policy`, and the role's `deleted`
are in `not-time.json`. A binding's `condition` could hold a time;
P6 refuses any condition, so none is classified.

**Decision 16 — The fragment.** `database-url.tf.fragment`, a
network whose description holds a PostgreSQL URL with no user,
password or real host, must be refused by P2 alone. CI's steps are
unchanged; still 11 checks.

**Measured.** On 2026-12-02, offline as in PT-10a4, with the same
tool and provider checks: `fmt -check`, `validate` and the plan pass,
planning 40 creates (the 16 before, the nine containers, three
accounts, the role, the bucket binding, nine secret bindings and the
default accounts); each binding's member and secret plan known; the
role's `id` and each container's `expire_time` plan unknown; the
plan and schema pass the engine, and `schema-fields.json` is the
schema's list. The three fragments are each refused by their rule
alone.

**Not decided here.** Whether an apply may destroy a secret container:
`deletion_policy` is left at the provider's default `DELETE`, with
`deletion_protection` off, so a destroy would take the values with it
at once (TODO). Who runs the ops job (PT-10a12). Each container's
exact environment list (C-10, PT-10a10), and which container each
secret name is read from: P2 checks that a name taken from a secret is
one of the seven, not that `secret_key_ref` names that name's
container, so C-10 binds each name to its container (TODO).
`roles/cloudsql.client`, granted at G1 only if a private connection
fails without it (plan section 6.6).

**Risks.** P6 reads the code's bindings: a grant made outside the
code, by hand, is not seen offline, nor an Editor grant made after
the deprivileging. G1's credentialed plan and an IAM read close that
(TODO); organization policies are Q13's.
