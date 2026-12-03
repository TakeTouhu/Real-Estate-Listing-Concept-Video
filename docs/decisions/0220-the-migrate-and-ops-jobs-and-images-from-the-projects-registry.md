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
