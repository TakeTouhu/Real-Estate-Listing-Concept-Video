# ADR-0220 — The migrate and ops jobs, and images from our registry

Status: Accepted (PT-10a12, 2026-12-03). V12 and V13 are the owner's
answer to PT-9 Q9 (ADR-0207 Q9); V14 and V15 are the owner's answer to
PT-10 Q10, given on 2026-12-02 at 08:48Z with every PT-10 question
answered as recommended and recorded at the end of the PT-10
decisions. The shape, the rules and the settings that are not time
values are the CTO's (plan 6.10 and P11, C-10, C-17, C-20). A
milestone of production readiness, part 2, approved by the product
owner on 2026-11-26 (row PT-10). The CTO split the PT-10 decisions'
row PT-10a12 in two on 2026-12-03: this record builds the jobs, and
the runner role, its bindings, P8 and the runners' log access are
PT-10a12b's. The PT-10 decisions call this record 0219; ADR numbers
moved up by one at merge. No migration, no application code. ADR-0206,
ADR-0207, ADR-0217 and ADR-0219 are not edited. PT-10a12b adds a
"Built in PT-10a12b" section here.

## Context

The migrate image runs `prisma migrate deploy` as its own entrypoint
(ADR-0192), and the ops image runs `provision-subscription`, taking
its arguments from whoever runs it (ADR-0206 Decision 4). PT-10 is to
run both as Cloud Run jobs, each with its own database secret
(ADR-0215), and no job may start a run by itself (ADR-0054 Decision 7).
The image inputs were held to a digest alone, any registry passing,
and CI planned `workloads` on alone (ADR-0219, "Not decided here").

## Decision 1 — Two jobs behind `workloads`

`infra/tofu/jobs.tf` plans `google_cloud_run_v2_job.migrate`
(`vtv-migrate-job`) and `google_cloud_run_v2_job.ops` (`vtv-ops-job`)
with `workloads` on and neither with it off, like the service and the
load balancer (C-17). Their names are the ones the record's filter
names (ADR-0217 Decision 2). Each is in the region, runs one task
(`task_count = 1`, `parallelism = 1`), has `deletion_protection` on,
and sends private ranges into the network through the service's
subnet, Direct VPC egress as the service does. Each runs as its own
account of ADR-0215, `vtv-migrate-job` or `vtv-ops-job`. Neither
writes `start_execution_token` or `run_execution_token`, either of
which would start a run on apply.

## Decision 2 — The migrate job

One container, `migrate`, running `var.migrate_image` with no
`command` and no `args`: the image runs its own `migrate deploy`.
Its one environment name is `DATABASE_URL`, from `database-url-migrate`
by reference at the number `var.secret_versions` gives. No other name
is set, so `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK` never is (ADR-0192
Decision 3); P2 also refuses it as a plain value.

## Decision 3 — The ops job

One container, `ops`, running `var.ops_image` with no `command` and no
stored `args`: an operator gives the arguments for each run (ADR-0206
Decision 4). Its one environment name is `DATABASE_URL`, from
`database-url-ops`, the same way. Nobody may run it through this code
yet: the runner role and its bindings are PT-10a12b's.

## Decision 4 — The owner's retries and task timeouts

V12 and V13 are the owner's answer to PT-9 Q9, ADR-0207 Q9: retries 0
and a task timeout of 300 seconds. V14 and V15 are the owner's answer
to PT-10 Q10: retries 0 and a time limit of 1800 s (30 minutes),
measured at G1. Each value below is an entry of
`infra/approved-values.json` citing its line:

- **V12** ops job `template.template.max_retries`: **0**, no retry.
- **V13** ops job `template.template.timeout`: **300s**.
- **V14** migrate job `template.template.max_retries`: **0**, no retry.
- **V15** migrate job `template.template.timeout`: **1800s**.

V13 binds a run with no override of its timeout; a runner's overrides
are the owner's PT-10 Q11 and PT-10a12b's. `template.delay_execution`,
a start within Google's next 12 hours, is not written; P7 lists it as
a time field, so one written with no entry is refused.

## Decision 5 — A job's container has no probe

Google plans a job container's `startup_probe` unknown when it is not
written. No owner's answer covers a probe on a job, and a job serves
no port, so none is written: the probe's four time fields are
classified in `not-time.json`, and P7 refuses a probe written or
planned set on a job's container. G1 reads that Google sets none
(inferred).

## Decision 6 — Every image from the project's own registry (P11)

The CTO gave P11 to this record. Every container's image, the web
service's two and each job's one, is written as its own image input
alone, and planned known, ending in `@sha256:` and 64 hexadecimal
digits, under `<region>-docker.pkg.dev/<project>/<repository>/`: the
planned region and project inputs and the planned id of ADR-0215's one
repository, `vtv-images`. No image's name below the repository and no
input reference (`var.` and a name holding `worker`) names a worker,
which has no image, input or job here (C9).
The two new inputs `migrate_image` and `ops_image` have no default and
are validated to a digest alone, like the other two. CI's fixture
names its four images in the fake project's path,
`zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images/`, each with
a digest of zeros; the names below the repository are the fixture's,
and G1's are G1's.

## Decision 7 — CI plans `workloads` off as well

The `infrastructure` job writes a second file in its copy of the root,
holding `workloads = false`, and plans the fixture with it given after
`ci-fixture.tfvars`, so its value wins. It checks that the plan's
`workloads` is false and runs the engine on that plan too, which must
pass. P12 admits `false` for `workloads` alone, the fixture's other
value; every other input stays the fixture's. A command-line
`-var=workloads=false` stays refused by P1, since the plan records the
string (ADR-0219, Measured). Since P12 now admits `false`, the job
also checks that the first plan's `workloads` is true, so a fixture
turned off cannot leave both plans with no workload to check.

## Decision 8 — The ops job's record and the runners' view (CTO)

This closes ADR-0217 Decision 7's open departure. The wider view is
not accepted. In PT-10a12b the ops job's entries get their own 7-year
record bucket and sink: job-run records under the owner's Q4, 2557
days, unlocked, like `vtv-records`. The `vtv-records` sink keeps the
migrate job's and the break-glass entries only; the runners' view
sits on the ops job's bucket; and P16 admits exactly two named record
buckets. This keeps plan 6.10, under which a runner reads the run's
receipt and no other log, and C-23. Nothing of it is built here:
`vtv-records` keeps both jobs' entries and `vtv-ops` shows both until
PT-10a12b, and no runner is bound to anything.

## Decision 9 — The rules

- **P1**: exactly the two jobs of `infra/policy/jobs.json`, each once
  with `workloads` on and none off, and no job at another address;
  each planned with its listed name, one task, a parallelism of 1 and
  `deletion_protection` on.
- **P3**, the jobs' half: each job runs exactly its one listed
  container, with no `command` and no `args`, written or planned. No
  job and no service has a sandbox, a container with
  `sandbox_launcher`, or a volume, written or planned: no other rule
  reads a sandbox's image, command or environment, and a volume could
  mount a secret or the bucket outside the environment P14 lists.
- **P6**: who runs as whom names both jobs: the migrate job as
  `vtv-migrate-job`, the ops job as `vtv-ops-job`. A job running as
  the web account, as the other job's account or with no account is
  refused, and so is a Cloud Run resource with no account listed for
  it.
- **P7**: Decision 4's entries, and Decision 5's probe.
- **P11** (new): Decision 6.
- **P12**: `migrate_image` and `ops_image` join the fixed inputs, and
  `workloads` may also be false (Decision 7).
- **P14**: each job's container has exactly `jobs.json`'s names, one
  secret name each, `DATABASE_URL`, from its own container by a
  version's number alone, never a plain value; any other name fails.

No negative fragment: a fragment can only add a resource, and a third
job is refused by P1, P6, P7 and P11 at once. Each rule's
negative cases are Vitest's.

## Measured

On 2026-12-03, offline in an empty network namespace with an empty
`HOME`, OpenTofu 1.13.11 (zip SHA-256 equal to `TOFU_SHA256`) and the
provider's zip (SHA-256 equal to the lock file's `zh:3d9eee56…7eb5c`):
the root plans both jobs with `workloads` on, and the plan passes
every rule; with the second file it plans neither job, no service and
no load balancer, and passes every rule. A sandbox written on the ops
job, a Docker Hub image by tag with a command and a banned name,
plans, and P3 alone refuses it. Each job plans its account's
address, its secret and version and its image known, and its
container's `startup_probe` and `resources` unknown. Each negative
fragment is refused by its own rule alone. The schema's
`google_cloud_run_v2_job` fields are `schema-fields.json`'s.

## Not decided here

- The runner custom role (C-16), its binding to `var.ops_runners` on
  the ops job alone, P8 with one failing negative test per line of
  ADR-0206 Decision 4, the runners' log access and Decision 8's
  bucket: PT-10a12b.
- What the jobs reach inside the network, and whether the database
  needs `roles/cloudsql.client`: G1 (ADR-0215 Decision 11).
- The image names below the repository, and pushing them: G1 and G2.
- V15's 1800 s and V13's 300 s are measured or confirmed at G1.
- The release order and the operator procedure: PT-10a13.

## Risks

- **A job's probe is inferred unset.** If Google sets one on a job,
  its time values have no entry; G1 reads the job.
- **The fixture's image lines are wider than the code's 120
  columns.** A tfvars value is one literal and cannot be split; nor
  can a JSON string, so the four image values of
  `infra/policy/inputs.json` are wider too.

## Built in PT-10a12b

Status: Accepted (PT-10a12b, 2026-12-03). The second half of the PT-10
decisions' row PT-10a12, split by the CTO on 2026-12-03. Who may run
the ops job is the owner's answer to PT-9 Q1 (ADR-0207 Q1): the owner
and at most one named delegate, standing until PT-22a. The overrides a
run admits are the owner's answer to PT-10 Q11, given on 2026-12-02 at
08:48Z with every PT-10 question as recommended. The record's 2557
days and its lock are the owner's PT-10 Q4 answer of ADR-0217 Decision
4. The role, the bindings, the filters and the rules are the CTO's
(C-14, C-16, C-17, C-20, C-23, and Decision 8 above). No new record;
no migration, no application code. The text above this section is not
edited.

### Decision 10 — The runner role (C-16)

`infra/tofu/runners.tf` holds the custom role `vtvOpsRunner`, an id
with no hyphen (C-20), at the stage GA, with exactly C-16's six
permissions: `run.jobs.get`, `run.jobs.run`,
`run.jobs.runWithOverrides`, `run.executions.get`,
`run.executions.list` and `run.operations.get`. The names are
inferred: G1 proves them or trims the set, through a new record. The
role is never widened to `roles/run.developer`, `roles/run.invoker` or
any other predefined role; if the custom role cannot run the job, G1
stops (C-16). It holds no `update`, `delete` or `setIamPolicy`
permission and none outside `run.`, so a runner cannot change, delete
or reopen either job. It is planned with `workloads` off too, and
grants nothing until bound.

### Decision 11 — Run permission on the ops job alone

`google_cloud_run_v2_job_iam_member.ops_runners` binds the role, with
`workloads` on, to each of `var.ops_runners` on `vtv-ops-job` alone,
by its name and `var.region`; with `workloads` off there is no ops
job, and no binding. It is the member form: one member per binding,
added beside the job's other members. The binding form would take
over the role's whole member list on the job, and the policy form
the job's whole policy, which iam.json could not list exactly. It is
counted by the runner's index, not keyed by the runner, so no
address, which the engine prints, holds a person's identity. It has
no condition: the permission is standing, with no expiry, until
PT-22a (ADR-0207 Q1). Nothing binds a runner on the migrate job, either
job's account, a secret, the bucket or the project, but Decision 12's
view.

**Residual risk, the owner's.** A run with overrides may give its
arguments, which ADR-0206 Decision 4 asks for, and also an
environment, a task count and a task timeout for that run; IAM
cannot hold a run to its arguments (inferred). The owner accepted
this for the two named runners and the narrowed database role
(ADR-0207 Q1) and accepted the overrides beyond the arguments (PT-10
Q11). V13's 300 s and `task_count = 1` bind a run with no override.
An override could print `database-url-ops` into the ops job's record
(C-23); either named runner, the owner or the delegate, reads it
there through the view for as long as it is kept, within Q11's
acceptance for the two named runners, and the operator procedure is
to rotate the secret after any suspected misuse (PT-10a13). G1
proves that a run with overrides is recorded with its overrides and
its principal (TODO).

### Decision 12 — The runners read the ops job's record alone

`google_project_iam_member.ops_view` gives each runner, with
`workloads` on, `roles/logging.viewAccessor` on the project with one
condition, `vtv-ops view alone`, whose expression is
`resource.name == "<the view's bucket>/views/vtv-ops"`, built from the
view's planned bucket and name, so the plan knows it. A project-level
binding with a condition naming the view is Google's way of granting
one view (inferred), the form the CTO's PT-10a12b scope names; G1
proves that it grants exactly that view and no other, `_Default`'s
`_AllLogs` included (TODO). Provider 8.12.0 also offers view-level IAM
(`google_logging_log_view_iam_member`); if G1 finds the condition does
not grant exactly the view, a change goes back to the CTO through a new
record. The runner bindings, the view access included, vanish with
`workloads` off, as the CTO's PT-10a12b scope asks; the record bucket
and its view stay in both states.

### Decision 13 — The ops job's own 7-year record

This builds Decision 8. `logging.tf` plans, in both `workloads`
states like the other logging resources (C-17):

- the log bucket `vtv-ops-records`, in `var.region`, kept 2557 days
  (V29) and unlocked (V30), the owner's Q4 values that ADR-0217
  Decision 4 records for job-run records, with `deletion_policy =
  "PREVENT"` like `vtv-records`;
- the sink `vtv-ops-records` into it, its filter `resource.type =
  "cloud_run_job" AND resource.labels.job_name = "vtv-ops-job"`: the
  form `vtv-records` used for both jobs, scoped to the ops job, so the
  runs' output and the audit entries that start, change or delete the
  job, which name it the same way (inferred, ADR-0217 Decision 2). It
  excludes the token URLs (C-14), like every sink;
- `vtv-records`' filter narrowed to `vtv-migrate-job` and the
  break-glass entries, so no entry is lost and none is kept in both;
- the view `vtv-ops`, at its address and with its name and its filter
  `resource.type = "cloud_run_job"`, now on `vtv-ops-records`. It was
  never applied, so nothing is recreated; once applied, a view's
  bucket is part of its name, and moving it would replace it
  (inferred).

The view now shows the ops job's entries and nothing else: no
migrate run and no break-glass record. A secret read by the ops
account when a run starts is a Secret Manager Data Access entry, kept
in `vtv-records`, which no runner reads. Every filter stays inferred
and proved at G1 (ADR-0217, Risks).

### Decision 14 — The rules

- **P6**: `iam.json` lists the role and, under `runners`, the two
  bindings: each at its address, each runner of `var.ops_runners`
  once with `workloads` on and none off, by its role on its one
  resource. The run binding names the ops job in the region and has
  no condition; the view binding has exactly the one condition naming
  `vtv-ops`, so no condition at all, another view, `_Default`'s
  `_AllLogs` or a wider expression passes. Any other project-level
  binding, and either binding type at another address, is refused.
- **P8** (new), one check per line of ADR-0206 Decision 4:
  `var.ops_runners` plans one or two different people, each `user:`
  (ADR-0207 Q1). Line 1: the runner role holds `run.` permissions
  alone, none that updates, deletes or sets a policy; the residual
  risk above is recorded, not enforced. Lines 2 and 3: a person or a
  group, or a member written from `var.ops_runners`, is bound only
  by the two bindings, by the custom role on the ops job, never a
  predefined role, never on the migrate job, an account, the bucket
  or the project but the view. Line 4: none on a secret, so no runner
  receives the credential through IAM. Line 5: the ops account is
  bound to read `database-url-ops` alone; the grants file stays
  pinned by `tests/container-images.test.ts`. Line 6 is P1's, and
  line 7 P7's (V12, V13). A public member is P5's. It prints no
  member.
- **P7**: V29 and V30 also list `vtv-ops-records`, each citing
  ADR-0217 Decision 4's line.
- **P16**: `logging.json` lists exactly two record buckets,
  `vtv-records` and `vtv-ops-records`, with their own sinks and
  filters, and the view on the ops job's bucket.

The two binding types are on `resource-types.json` and their fields
on `schema-fields.json`, regenerated; none is a time field. No negative
fragment: a fragment can only add a resource, and a runner's binding
added anywhere is refused by P6 and P8 at once. Each case is
Vitest's, with a test over the filters that each kind of entry is
kept in exactly its buckets.

### Measured

On 2026-12-03, offline as in "Measured" above, with the same two
zips: the root plans the role, the bucket, the sink and the view in
both `workloads` states, and the two bindings, one for the fixture's
one runner, with `workloads` on alone; both plans pass every rule,
P8 included. The run binding plans the job's name, the region, the
role's full name and the runner, its project unknown; the view
binding plans its condition known, naming the view `vtv-ops` of
`vtv-ops-records` in the fixture's project and region.
Each negative fragment is refused by its own rule alone. The schema's
fields of both binding types are `schema-fields.json`'s.

### Not decided here, by PT-10a12b

- The permission names: G1 proves or trims them through a new record;
  whether a runner also needs to cancel a run is G1's (TODO).
- That the condition grants exactly the view, and that a runner can
  read it with that role alone: G1 (TODO); view-level IAM, which the
  provider also offers, only through a new record.
- That a run with overrides is recorded, with its principal (Q11): G1.
- The operator procedure, its rotation of `database-url-ops`, and the
  release order: PT-10a13.
