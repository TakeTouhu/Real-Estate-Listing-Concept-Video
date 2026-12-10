# infra

Placeholder for infrastructure-as-code (containers, environments, deployment).

Deployment infrastructure is delivered in **Phase 7 — SaaS operations and
production readiness** (see `docs/Roadmap.md`). The only automation present in
Phase 0 is the GitHub Actions CI pipeline at `.github/workflows/ci.yml`.

The container images live beside their apps, not here, and are built
from the repository root (ADR-0175):

- `apps/web/Dockerfile`, with its own ignore file
  `apps/web/Dockerfile.dockerignore`: the web app's production image,
  built and run by CI's `web-image` job and pushed nowhere.
- `apps/worker/Dockerfile`, with its own ignore file
  `apps/worker/Dockerfile.dockerignore` and its check and checksum list
  in `apps/worker/image/`: the worker's runtime layer, Debian 13's FFmpeg
  and the six disclosure images with no worker code (ADR-0176), built
  and checked by CI's `worker-image` job and pushed nowhere.
  *Amended in PT-15b2: the image now also carries the worker's bundle
  and Prisma's client folder, and runs the bundle as its entrypoint
  (ADR-0247).*
- `packages/database/Dockerfile`, with its own ignore file
  `packages/database/Dockerfile.dockerignore`: the migration image, the
  Prisma CLI, its engines, `schema.prisma` and the migrations, running
  `migrate deploy` by default (ADR-0192), built, checked offline and
  scanned by CI's `migrate-image` job, and pushed nowhere. Nothing
  deploys it yet; the production job that runs it is PT-10's.
- `apps/ops/Dockerfile`, with its own ignore file
  `apps/ops/Dockerfile.dockerignore`: the ops image, whose entrypoint
  is the bundled `provision-subscription`, with the Prisma client and
  one engine and nothing else of the repository (ADR-0206), built,
  checked offline and scanned by CI's `ops-image` job, and pushed
  nowhere. The production job, and the run model it is to keep
  (ADR-0206 Decision 4), are PT-10's.
  *Amended in PT-9c2: the privileges of the role that is to run it are
  in `infra/database/provision-subscription-grants.sql` (ADR-0206
  Decision 4; applied in CI's `production-mode` since PT-9c1), which
  makes no role and holds no credential. How the production job is to
  be run, who may run it and on what terms, is the target procedure
  `docs/operator-procedures.md`, not in force until PT-10 and G1
  provide the job (the owner's answers, ADR-0207).*

## Infrastructure code (PT-10a1)

*Added in PT-10a1 (ADR-0212).* `infra/tofu/` is the one OpenTofu root:
OpenTofu 1.13.11 and `registry.opentofu.org/hashicorp/google` 8.12.0,
pinned with the lock file's hashes, no backend, inputs with no
default, ten Google APIs enabled in code, and `ci-fixture.tfvars`,
whose values are all fake. Later PT-10 milestones add the resources;
nothing applies them before G1. `infra/policy/preflight.ts` reads the
code as text before the provider is fetched and refuses a second
provider, a module, a backend, an override file or OpenTofu code
outside `infra/tofu/`. CI's `infrastructure` job runs it, then plans
the root with no network and no credential. To plan locally, work in
a copy of the root outside the repository
(`docs/api-changes-pt-10a1.md`): the preflight refuses a `.terraform`
folder or a state file inside it. *Amended in PT-10b2 (ADR-0223):
eleven APIs, `monitoring.googleapis.com` added.*
*Amended in PT-11b6b: twelve, `dns.googleapis.com` added.*

## The policy engine (PT-10a2)

*Added in PT-10a2 (ADR-0214).* `infra/policy/check-plan.ts` reads the
JSON of `tofu show -json` and refuses, each line naming its rule id:
P1, an unlisted type, a scheduler or trigger, another provider, a
module, a provisioner, a trigger field or an API other than exactly
`apis.json`'s; P12, an input other than `inputs.json`'s, a default, or
a fixture value other than its fake one; P13, a provider region or
location referencing anything but `var.region`, or one planned outside
the region. The plan keeps references, not text, so the preflight
refuses a location written as anything but `var.region` alone, such as
`upper(var.region)`. `resource-types.json` lists
the types the code plans; each later milestone adds its own types and
rules. CI runs it on the plan and on each
`tests/infra/negative/*.tf.fragment`, which must be refused by the
rule its first line names. To run it locally on a plan's JSON:
`node infra/policy/check-plan.ts plan.json`. *Since PT-10a3 it also
takes the provider's schema: `node infra/policy/check-plan.ts
plan.json schema.json`.*

## The owner's list and P7 (PT-10a3)

*Added in PT-10a3 (ADR-0214, "Built in PT-10a3").*
`infra/approved-values.json` is the owner's list of every time,
retry, backup, retention and lifecycle value the code writes; it is
empty until a milestone writes one. An entry is added only in the PR
that writes the value, citing the lines of that PR's ADR that record
the owner's answer. P7 refuses a time field written or planned with
no entry, a value not written as a constant in its resource block or
not planned as listed, an `absent` or `fixed` value written, a stale
or uncited entry, and any `timeouts` block. `policy/schema-fields.json`
is generated from the provider's schema
(`node infra/policy/check-plan.ts --fields schema.json`) and must
match it; `policy/time-fields.json` and `policy/not-time.json`
classify every field the name lint flags. A milestone adding a type
regenerates the list and classifies its fields. The engine now takes
the schema too: `node infra/policy/check-plan.ts plan.json
schema.json`.

## The network, the bucket and the registry (PT-10a4)

*Added in PT-10a4 (ADR-0215).* `tofu/network.tf` holds one VPC, a
subnet in the region for Cloud Run's Direct VPC egress, and a
reserved range peered for Cloud SQL's private IP; no firewall rule or
NAT. `tofu/storage.tf` holds the one bucket, private, in the region,
with `deletion_policy = "PREVENT"` so no apply destroys it;
`tofu/registry.tf` holds one Docker repository with immutable tags.
Their delete settings are the owner's answers to PT-10 Q2, listed in
`approved-values.json`. P5 refuses a second bucket, one not private,
not in the region or destroyable, and any public member. A root file
holds no `dynamic` block, which the plan's JSON does not show.

## Secrets, accounts and the bucket role (PT-10a5)

*Added in PT-10a5 (ADR-0215, "Built in PT-10a5").* `tofu/secrets.tf`
holds the nine secret containers of `policy/secrets.json`, each in
the region, with no version or value: a person adds each value at G1,
outside the repository. `tofu/iam.tf` holds the three workload
accounts, with no key and no project-level role; the custom role
`vtvWebObjects`, the web account's object permissions on the bucket
alone; each account's secret accessor bindings; and the default
accounts deprivileged. `policy/iam.json` holds that set exactly: P6
refuses anything else, and P2 refuses a secret value, a key or a leak
in the plan or under `infra` and `tests/infra`. The image guard's
banned environment names live in `policy/secrets.json` too. A root
file calls no function that reads the operator's machine, renders a
template or is new at each apply, such as `file()` or `timestamp()`:
the preflight refuses it.
*Amended in PT-11b4 (ADR-0228): ten containers, the tenth
`database-server-ca`, to hold the database server's CA certificate,
public but delivered as a secret, with no version in the code. Each of
the three accounts reads it by the secret accessor role alone, in
`iam.tf`'s `database_server_ca`; P6 refuses a reader missing or a
wider role on it, and P8 lets the ops account read it beside its own.
Its version's number is a key of `secret_versions`. The volume that
mounts it is PT-11b5's.*
*Amended in PT-11b5 (ADR-0228): the web service and both jobs mount it
read-only, one file at the version's number, never `latest`; see the
jobs' section.*

## Cloud SQL and the `TEMPORARY` revoke (PT-10a6)

*Added in PT-10a6 (ADR-0216).* `tofu/database.tf` holds the one Cloud
SQL instance, PostgreSQL 16 on the Enterprise edition, with private
IP only on the network's peered range, encrypted connections only, no
Query Insights and no database flag, and its one database. Both
deletion guards are on, and both resources have `deletion_policy =
"PREVENT"`, so no apply deletes the instance or drops the database.
There is no user and no password: a person makes the roles at G1.
Tier, availability and disk size are the inputs `sql_tier`,
`sql_availability_type` and `sql_disk_gb`. The backup and maintenance
values are the owner's answers to PT-10 Q3, listed in
`approved-values.json`. P15 refuses a second instance or database, a
public address, an authorized network, another encryption mode,
version, edition or region, Query Insights, either guard off, any
database time-limit flag, a replica, a read pool, the connection pool
and Private Service Connect. `database/revoke-public-temporary.sql`
revokes `TEMPORARY` on the connected database from `PUBLIC`; CI's
`production-mode` applies it before the ops command runs, and G1
applies it to the production database. *Amended in PT-10a7: the
instance now writes two flags, pgaudit on and recording nothing
(ADR-0217), and P7 reads a flag by its name.*
*Amended in PT-11b6 (ADR-0229): the instance writes its server CA
mode as Google's shared CA, `GOOGLE_MANAGED_CAS_CA`, whose server
certificate names the instance's DNS name (inferred), the owner's
answer to Q2; unwritten, the API's default, the per-instance CA
(inferred), would apply. P15 refuses the mode missing, another mode,
either the written or the planned value alone, and a CA pool.*
*Amended in PT-11b6b: `tofu/dns.tf` declares the database's private
name, one private Cloud DNS zone seen from the one network alone,
named from the instance's `dns_names` entry ending `sql-psa.goog.`,
and one `A` record in it holding the instance's private IP, both with
no count. P15 refuses another zone or record, a public or unnamed
zone, another network, forwarding, peering, another type, address or
name, and a routing policy; P7 refuses a TTL, the owner's, unlisted.*

## The logs (PT-10a7)

*Added in PT-10a7 (ADR-0217).* `tofu/logging.tf` holds the log bucket
`vtv-records`, in the region, kept 2557 days, unlocked and never
destroyed by an apply, and the sink that keeps in it the migrate and
ops jobs' entries and the Data Access audit entries of Secret Manager
and Cloud SQL, which the two audit configs turn on: every read of a
secret's value, and every statement pgaudit records once G1 sets it
on the break-glass role. The view `vtv-ops` shows the runners both
jobs' entries, never a break-glass record; that width is open for the
CTO before PT-10a12. Cloud Run's logs go to `vtv-app-logs`, in the
region, 30 days, and are dropped from `_Default`; Cloud SQL's own
logs stay there. No sink and not `_Default` keeps a request log whose
address holds `token=`. The values are the owner's answers to PT-10
Q4 and Q5(b), listed in `approved-values.json`; every filter is
inferred and proved at G1. `policy/logging.json` holds each bucket,
sink, exclusion and view: P16 refuses anything else, and P6 any audit
config but `iam.json`'s.
*Amended in PT-10a12 (ADR-0220 Decision 8): the CTO did not accept
the wider view. In PT-10a12b the ops job's entries move to their own
bucket, kept 2557 days and unlocked; `vtv-records` keeps the migrate
job's and the break-glass entries; the runners' view sits on the ops
job's bucket; and P16 admits exactly two named record buckets. Until
then `vtv-ops` shows both jobs' entries, and no runner is bound.*
*Amended in PT-10a12b (ADR-0220 Decision 13): done. `vtv-ops-records`,
2557 days, unlocked and never destroyed by an apply, keeps the ops
job's entries through its own sink, and the view `vtv-ops` sits on it;
`vtv-records` keeps the migrate job's and the break-glass entries. A
test reads each sink's filter and checks every kind of entry is kept
in exactly its buckets.*

## Our ClamAV image (PT-10a8)

*Added in PT-10a8 (ADR-0218).* `clamav/Dockerfile` is the web
service's ClamAV sidecar image: CI's pinned `clamav/clamav:1.5.5`
digest with `clamav/clamd.conf` copied over the image's, the pinned
image's clamav user by number (`100:101`) and its unprivileged
entrypoint, freshclam's daemon off and a 180-second startup wait. Its
own ignore file, `clamav/Dockerfile.dockerignore`, sends `clamd.conf`
alone. `clamd.conf` writes every setting: loopback on port 3310, the
socket the entrypoint waits for, ADR-0163's size floors, a file too
large to scan fully reported so its scan fails and may be retried, and
the owner's time values (V31), listed in `approved-values.json`; no
`User` and no `LogFile` line. P9 refuses any other setting, a new
time value among them; P7 refuses an owner's value not written as
listed, or not written at all. CI's `clamav-image` job builds it,
proves it with no network and scans it, and pushes it nowhere.
Re-pinning it is a person's step (TODO).
*Amended in PT-10a9 (ADR-0218 "Built in PT-10a9"): CI's
`production-mode` job builds this image too and runs clamd in the web
container's network namespace, with the `clamav-image` job's flags,
so the web app scans on `127.0.0.1:3310` as it will beside the
sidecar. The `storage` job's ClamAV service is the official image at
the pin this Dockerfile's `FROM` names.*

## The web service and its sidecar (PT-10a10)

*Added in PT-10a10 (ADR-0219).* `tofu/web.tf` plans the web service,
`vtv-web`, only when `workloads` is on. It is off for the first apply,
since no image or secret version exists yet (C-17), and on in CI's
fixture. The service runs as `vtv-web-run` and egresses to private
ranges through the subnet. Its ingress, Google's "Internal and Cloud
Load Balancing", blocks direct internet requests to `run.app` but
admits internal traffic and any Google Cloud load balancer. No load
balancer exists and no one is granted the invoker role before
PT-10a11.

- Its `web` container runs `var.web_image` with the image's own
  entrypoint. Its environment is exactly `policy/web-env.json`'s
  names, and each secret comes from its own container at the number
  `secret_versions` gives.
- Its `clamav` container runs `var.clamav_image`, our image of
  `clamav/`, with nothing of its own. The web container starts once
  clamd answers on `127.0.0.1:3310`.

The request limit, `KEEP_ALIVE_TIMEOUT` and both startup probes are
the owner's V1 to V6 in `approved-values.json`. P3, P9, P10 and P14
refuse any other image, command, container, name or source.

## The load balancer (PT-10a11)

*Added in PT-10a11 (ADR-0219, "Built in PT-10a11").*
`tofu/load-balancer.tf` plans, with `workloads` on, one global
external Application Load Balancer, the owner's answer to PT-10
Q5(a): TLS ends at Google's site nearest the user and nothing is
stored there. A serverless NEG in the region names the web service;
the backend has no CDN, no Cloud Armor policy and logging off. Port
443 serves it with a Google-managed certificate for `var.domain` and
the `MODERN` policy at TLS 1.2; port 80 only redirects to HTTPS. The
service's `run.app` address and invoker check are off, so from the
internet only the load balancer reaches it. The output `web_address`
is where the owner's DNS points `var.domain` at G1. The keep-alive
and draining values are the owner's Q9 answers in
`approved-values.json`. P4 refuses the cases ADR-0219 Decision 11
lists, P13 any global type but the network's and the load balancer's,
and the preflight passes the backend service's own `backend` block
alone.

## The migrate and ops jobs (PT-10a12)

*Added in PT-10a12 (ADR-0220).* `tofu/jobs.tf` plans, with
`workloads` on, the Cloud Run jobs `vtv-migrate-job` and
`vtv-ops-job`. Each runs one task in the region, as its own account
of `iam.json`, sends private ranges through the service's subnet and
cannot be destroyed by an apply. Each container runs its image input
with the image's own entrypoint and no stored arguments, and has one
name, `DATABASE_URL`, from its own secret at the number
`secret_versions` gives. No execution token is written, so no apply
starts a run; a person starts each run. Retries and task timeouts are
the owner's V12 to V15 in `approved-values.json`.
`policy/jobs.json` lists each job; P1, P3, P6, P7 and P14 refuse
anything else, and P3 refuses a sandbox or a volume on any Cloud Run
resource. P11 holds every image, the service's and the jobs', to
its own input, by digest, under
`<region>-docker.pkg.dev/<project>/vtv-images/`, and refuses any
worker image. CI checks that its plan of the fixture has `workloads`
on, plans the fixture with `workloads` off as well, from a second file
it writes, and runs the engine on both plans. Who may
run the ops job, and the runners' log access, are PT-10a12b's.
*Amended in PT-10a12b (ADR-0220, "Built in PT-10a12b"): `tofu/runners.tf`
holds the runner role `vtvOpsRunner`, C-16's six `run.` permissions,
and, with `workloads` on, binds it to each of `var.ops_runners` on the
ops job alone, and gives each runner `roles/logging.viewAccessor`
conditioned to the view `vtv-ops` alone. `policy/iam.json` lists both
bindings under `runners`; P6 refuses any other, and P8 holds the run
model, a check per line of ADR-0206 Decision 4. A run with overrides
may also set its environment, task count and task timeout: the owner's
accepted residual risk (ADR-0207 Q1, PT-10 Q11).*
*Amended in PT-11b5 (ADR-0228): P3 now admits one volume on the web
service and each job, and requires it: `database-server-ca` as a
secret volume, one item `server-ca.pem` at
`var.secret_versions["database-server-ca"]`, mode 292 (octal 0444)
for the volume and the item, mounted on the web container and each
job's one container at `/database-server-ca` with no `sub_path`. A
production address's `sslcert` names
`/database-server-ca/server-ca.pem`. Any other volume or mount on
them, and any volume on another Cloud Run resource, is refused.*
*Amended in PT-11a7 (ADR-0230): `tofu/jobs.tf` also plans
`vtv-checks-job`, only with `workloads` and the input
`first_deployment_checks` both on; that input's `validation` refuses
it outside staging. It runs `var.checks_image` as the web account,
with the switch and the bucket's name alone, no `vpc_access`, secret
or volume, one task, `deletion_protection = false` (the engine passes
the plan removing it, its delete alone with the input off, ADR-0230
Decision 5), retries and timeout the owner's V44 and V45.
`jobs.json` lists it with its two plain names; P1 counts it from both
inputs and holds the other jobs protected, and P14 reads its names.*
*Amended in PT-11a8: P1 also refuses `vpc_access` on the check job,
written or planned (C-8, S2). With `--real`, P12 refuses
`first_deployment_checks` on unless `environment` is `staging`, as the
input's validation does, and admits `checks_image`'s digest of zeros
while the job is not planned (`workloads` or the input planned off);
the other image inputs keep ADR-0221's rule (`workloads` off alone).
So the bootstrap's and production's input files may hold zeros for
the check image, and step 8b's either zeros or G1's digest (the
CTO's call: zeros; PT-11a9 writes it).*

## The release procedure and G1 (PT-10a13)

*Added in PT-10a13; docs only, no ADR.* How this code is to be
applied is `docs/release-procedure.md`, a target, not in force until
G1: images pushed by digest to `vtv-images`, every input from a
reviewed file outside the repository and never by `-var`, the backend
given by `-backend-config` in a copy of the root outside the
repository, the migrate job run before the web revision, and the
bootstrap order, with `workloads = false` for the first apply. What
G1 proves, measures or reads is `docs/g1-check-list.md`. The ops
job's runs are `docs/operator-procedures.md`'s. Nothing here has been
applied.

## The engine's real-plan mode (PT-10a14)

*Added in PT-10a14 (ADR-0221).* `node infra/policy/check-plan.ts
plan.json schema.json --real` checks a plan of real inputs, G1's:
every rule runs, and P12, instead of holding each input to CI's fake
fixture, refuses any fake value or shape of it (the fixture's project
and region, CI's dummy token, hosts under `example.com`, `example.net`
or `example.org`, hosts named or under `invalid` or `localhost`, a
digest of one digit repeated with `workloads` on, a project id
holding `google`,
a `zz-` region), and requires each value of the fixture's kind and
`secret_versions`'s keys. `--real` goes third and alone; any other
argument exits 2. Without it the engine is CI's, unchanged. What a
plan of resources that already exist still meets is G1-09's.

## The monitoring types (PT-10b2)

*Added in PT-10b2 (ADR-0223).* `policy/resource-types.json` admits
`google_monitoring_alert_policy`, `google_logging_metric` and
`google_monitoring_notification_channel`; every other monitoring type,
an uptime check and a snooze included, is refused as not listed.
`tofu/apis.tf` enables `monitoring.googleapis.com`.
`policy/schema-fields.json` holds the three types' fields from the
pinned provider, and `policy/time-fields.json` and
`policy/not-time.json` classify each time-like one: each alert
threshold, window and duration, `severity` and
`alert_strategy.auto_close` are the owner's, so P7 refuses one
written without an entry. No monitoring resource is declared yet,
and a test refuses one in `tofu/`: the channels, the counters, P17,
which is to hold which and how many, and the triggers, P2's
`sensitive_labels` and P13's text, moved at the row's seam, come in
PT-10b3 to PT-10b5, the alert policies in PT-10b7 and PT-10b8, after
the owner's answers.

## The alert channels (PT-10b3)

*Added in PT-10b3 (ADR-0223, "Built in PT-10b3").* The input
`alert_recipients` holds 1 to 16 different addresses, `name@host`;
CI's fixture holds `alerts@example.com` and `alerts-2@example.com`,
and the real ones are the owner's, in G1's input file outside the
repository. `tofu/monitoring.tf` declares one email channel per
recipient with `workloads` on and none off, by `count`, never
`for_each`, so no address is part of a resource's address. P17,
listed by `policy/monitoring.json`, holds the channels: the count from
`var.workloads` and the input alone, `type` email, the one label
`email_address` from the input and `count.index` alone, never a
literal, no credential, sensitive or user label, `enabled` not false,
and the display name and description as listed; with `--real`, no
recipient under `test`, `example`, `invalid`, `localhost`, `local`,
`internal` or `home.arpa`. P1 now refuses an uptime check and a
snooze as triggers, P2 a channel's `sensitive_labels`, and P13's text
names the three monitoring types global. Two negative fragments,
`channel-literal` and `uptime-check`, run in CI's loop. A real plan
holds the recipients' addresses: `docs/release-procedure.md` says how
it is handled. The counters are PT-10b4's, P17.4 to P17.6 PT-10b5's
and the alert policies PT-10b7's and PT-10b8's.

## The counters (PT-10b4)

*Added in PT-10b4 (ADR-0223, "Built in PT-10b4").*
`tofu/monitoring.tf` declares six log-based counters, M1 to M6, with
`workloads` on and none off. Each is project-scoped, with no
`bucket_name`, a `DELTA` `INT64` count labelled by `code` or `route`
alone, its filter naming the service, the severity and the component,
then the line's message or code. P17.2 and P17.3 hold them as
`policy/monitoring.json`'s `metrics` lists them, filters whole.
`tests/infra/monitoring-sources.test.ts` finds each counter's line in
the files that list names. No alert reads a counter before PT-10b7.

## The alert policies' checks (PT-10b5)

*Added in PT-10b5 (ADR-0223, "Built in PT-10b5").* P17.4 to P17.6
hold alert policies as `policy/monitoring.json`'s `policies` lists
them, empty until PT-10b7, so any policy declared now is refused.
Each listed one is to have one threshold condition of the listed
shape, severity, filter and texts, send to the channel resource
whole, stay within Google's limits on durations, windows, auto-close,
channels and filters, and name a heading of
`docs/operator-procedures.md`. The tests exercise them on two
fixture policies of their own. A ninth negative fragment,
`log-match`, runs in CI's loop.
