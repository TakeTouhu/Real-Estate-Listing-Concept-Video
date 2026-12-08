# ADR-0230 — The check job as code: `vtv-checks-job`, staging only

Status: Accepted (PT-11a7, 2026-12-08). The CTO's decisions for PT-11
of 2026-12-03, row PT-11a7 and calls C-7 and C-8, with the plan's
section 6 as they amend it; the owner's answer to Q3 of 2026-12-07,
13:38Z; and the CTO's amendments of 2026-12-08 for PT-11a5, PT-11a6
and PT-11b5. The decisions' table expected ADR-0227; ADR numbers
moved, and this takes the next free number at merge (0224 is held
for PT-10b6). A milestone of production readiness, part 2, approved
by the product owner on 2026-11-26. No migration, route or stored
value changes, nothing is applied, and CI still runs 13 checks.

Builds on: ADR-0054 Decision 7 (no scheduler, timer or paid call),
ADR-0212 (inputs with no default), ADR-0214 (the policy engine),
ADR-0219 (the web account), ADR-0220 (the jobs and their rules),
ADR-0221 (real-plan mode), ADR-0225 (the suite and its gate),
ADR-0227 (the check image) and ADR-0228 (the CA's secret and its
three readers; its volume and P3's admission of it are PT-11b5's,
`docs/api-changes-pt-11b5.md`).

## Context

ADR-0225's gate runs the target `google` only where `CLOUD_RUN_JOB`
is `vtv-checks-job` and `CLOUD_RUN_EXECUTION` is set, and ADR-0227
built the image it runs in; no code declared the job. C-8 sets its
reach: the web service's account, no `vpc_access`, staging only,
refused by OpenTofu's own `validation` and by P12, executed once with
no override at G1 and removed after. Its retries and task timeout
were the owner's Q3.

## Decision 1 — Two inputs, with no default

`first_deployment_checks` (a bool, not null) and `checks_image` (an
image by its digest alone, as the other image inputs). Both are on
`inputs.json`. CI's fixture holds `true` and a digest of zeros in the
fake project's registry path, so CI plans and checks the job; CI's
second plan, `workloads = false`, plans none.

## Decision 2 — Staging only, by OpenTofu itself (S9)

`first_deployment_checks` has a `validation` whose condition is
`!var.first_deployment_checks || var.environment == "staging"`, so
OpenTofu refuses `true` in any other environment without the engine.
A test holds the block word for word. P12's own refusal under
`--real` is PT-11a8's. `environment` is a label (ADR-0212): the rule
ties the input to the label, and the label naming the staging project
is the deployer's reviewed input file, as for every other input.

## Decision 3 — The job

`google_cloud_run_v2_job.checks`, `vtv-checks-job`, in `jobs.tf`:

- `count = var.workloads && var.first_deployment_checks ? 1 : 0`;
- one task, never two at once;
- `deletion_protection = false`, so OpenTofu's own guard does not
  stop an apply destroying it, as the input turned off after G1
  plans; the engine passes that plan (Decision 5);
- the web service's account, `vtv-web-run`, whose bucket role is what
  the checks measure (C-8);
- one container, `checks`, running `var.checks_image` with the image's
  own entrypoint: no `command` or `args`;
- exactly two plain names: `FIRST_DEPLOYMENT_CHECK_TARGET` as
  `google`, and `GOOGLE_CLOUD_STORAGE_BUCKET` from the bucket, as the
  web container's;
- no `vpc_access`, so no path to the database's network (S2); no
  secret, volume, probe or execution token, so no apply starts it.

While the job exists its account can still read the web's secrets
(`iam.json`), the residual the owner accepted in Q1; its code is
given none, and its image names no Secret Manager origin (ADR-0227).

## Decision 4 — The owner's limits, V44 and V45

The owner answered Q3 on 2026-12-07 at 13:38Z with the recommended
values. Each is an entry of `infra/approved-values.json` citing its
line:

- **V44** check job `template.template.max_retries`: **0**, no retry.
- **V45** check job `template.template.timeout`: **300s**.

`template.delay_execution` is not written; P7 lists it as a time
field, so one written with no entry is refused.

## Decision 5 — The engine

- `jobs.json` lists the job: its name, the account `vtv-web-run`, its
  container, its image input, its two plain names and no secret. P3
  (one container, no command or args), P6 (`RUNS_AS`), P11 (its image
  input) and P14 (its names) read it from there. P8 still binds the
  runners on the ops job alone.
- **P1:** the check job is planned only with `workloads` and
  `first_deployment_checks` both on, and none otherwise; the input
  not planned as true or false is refused. Its text says so.
- **The job's removal:** with `first_deployment_checks` planned
  `false`, the check job's change by our provider that is a `delete`
  alone, with nothing planned after it, is read by no rule as planned,
  one helper, `removesChecks`, taking it from the planned changes
  every rule reads. So the plan of step 8b, the input turned off after
  G1, passes. The same delete with the input on, a delete with values
  planned after it, an update, a forget or a replacement of the job,
  and every other resource's delete, the migrate and ops jobs'
  included, are read as before: P1 counts the service and the jobs
  among them, and P6 and P7 refuse a job's empty values.
- **The jobs' shape:** one task and parallelism one on every job;
  `deletion_protection` planned `false` on the check job alone and
  `true` on the others.
- **P14:** a job's plain names come from `jobs.json`, as the web
  container's from `web-env.json`.
- **P3** is unchanged: the job is not among the three CA readers it
  names (ADR-0228), so any volume on it is refused (CTO, PT-11b5).
- The C-7 name guard allows the switch's name in `jobs.tf` (once, the
  job's one env), `jobs.json` (its one list) and the policy suite's
  plan fixture (its two lines, the job's planned env and its
  configuration's).

## What the real plans showed

OpenTofu 1.13.11 and the Google provider 8.12.0, each checked by its
SHA-256 (OpenTofu's against its release's list and CI's pin, the
provider's archive against the lock file's hash), ran with no network
and no credential: `fmt -check` and `validate` pass. The fixture
plans 87 creations, the job among them; with `workloads` off 62 and
no job; with the input off 86 and no job; with `environment =
"production"` and the input on, the validation refuses, `workloads`
on or off; with it off, 86. The engine passes the first two; the
input-off plans are refused by P12 alone, the fixture's equality. The
policy suite's fixture holds the job as that plan writes it.

## Not here

- PT-11a8: P11's zeros for `checks_image` while the job is not
  planned (until then a real plan needs a real digest for it); P12's
  staging-only refusal under `--real`; the engine's refusal of
  `vpc_access` on the job; and the policy suite's cases for
  `vpc_access` and for production with the input on. The cases for a
  command, a secret, another account and `deletion_protection =
  true` are this PR's. A CI fragment can only add a resource, and P1
  refuses a new Cloud Run one.
- PT-11a9: G1-47 to G1-53 and the release steps that turn the input
  on, execute the job once and turn it off.

## Consequences

- G1's input file names both inputs; the job exists from the apply
  that turns the input on until the apply that turns it off destroys
  it, a plan the engine passes (Decision 5).
- A deployer executes it with no override (G1-07, PT-11a9); no code
  of ours starts it, and nothing runs it on a schedule.

## Risks

- OpenTofu writes a plan file it marks `errored` when the validation
  refuses; such a plan is not applied (inferred), and the plan exits
  1, which stops CI and the release step.
- That a job's metadata server gives the web account's token, as the
  service's does, is inferred; G1-47 measures it.
- The plan that removes the job is passed by the engine, not by
  OpenTofu's guard: with the input planned off, the job's delete
  alone is read as no job planned, so step 8b's plan passes. Its
  bound is that helper's: the input on, a replacement, or a delete of
  any other resource is read as before, each held by a policy-suite
  case.
