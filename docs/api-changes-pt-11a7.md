# API Changes — PT-11a7

The check job as code: `vtv-checks-job` and its two inputs.
Production readiness, part 2. **No HTTP API change**: no route,
request, response, stored value, audit entry, application permission
or migration changes, and no application code changes. The
infrastructure code, its policy engine and its lists change; nothing
is applied. ADR-0230 records the decisions, among them the owner's
Q3 answer (V44, V45).

## Infrastructure code

- `infra/tofu/variables.tf`: two inputs with no default.
  `first_deployment_checks` (bool) carries a `validation` refusing
  `true` unless `environment` is `staging` (S9). `checks_image` names
  an image by its digest alone, as the other image inputs.
- `infra/tofu/jobs.tf`: `google_cloud_run_v2_job.checks`,
  `vtv-checks-job`, counted from `workloads` and
  `first_deployment_checks` together; one task; `deletion_protection =
  false`; the web account; `max_retries = 0` (V44) and `timeout =
  "300s"` (V45); one container `checks` from `var.checks_image`, no
  command or arguments; two plain names, the switch as `google` and
  the bucket's name; no `vpc_access`, secret, volume or execution
  token.
- `infra/tofu/ci-fixture.tfvars`, `infra/policy/inputs.json`: the
  input on, and the check image's digest of zeros in the fake
  project's registry path.

## The engine and its lists

- `infra/policy/jobs.json`: the check job, with the account
  `vtv-web-run`, the container `checks`, the image input, its two
  plain names (a new key, `plain`) and no secret.
- **P1** (rule text extended): the check job is planned only with
  `workloads` and `first_deployment_checks` both on; the input not
  planned as true or false is refused. Each job plans one task and
  parallelism one; `deletion_protection` is planned `false` on the
  check job alone and `true` on the others, so OpenTofu's own guard
  does not stop an apply destroying it.
- **The job's removal:** with `first_deployment_checks` planned off,
  the check job's change that is a `delete` alone is read by no rule
  as planned (one helper, `removesChecks`), so step 8b's plan
  passes. The same delete with the input on, a replacement of the
  job, and every other resource's delete, the migrate and ops jobs'
  included, are read as before.
- **P14** reads a job's plain names from `jobs.json`.
- **P3, P6, P11** read the job from `jobs.json` with no code change;
  P3 refuses any volume on it, as it is not a CA reader.
- **P7:** `infra/approved-values.json` gains V44 and V45, citing
  ADR-0230.

## Tests

- `tests/infra/fixtures/plan-good.json`: the job and the two inputs,
  as the pinned OpenTofu planned the fixture offline.
- `tests/infra/policy.test.ts`: a new block. P1 refuses the job with
  the input off, missing with both on, the input not a bool or not
  planned, the job protected, the ops job unprotected, two tasks and
  another name; P3 a command, arguments and the CA's volume; P6
  another account; P7 other retries or timeout and retries unwritten;
  P11 another image input; P2 and P14 a secret, the bucket missing and
  the switch from a secret. The rule text of P1 is held; under
  `--real` the plan removing the job with the input off passes; the
  same delete with the input on or not a bool, by another provider
  or as a data source, and a replacement are refused; and the ops
  job's delete is read as before. The two inputs' validations and
  the job are held word for word. The earlier blocks
  count a third job.
- `tests/container-images.test.ts`: the C-7 name guard allows the
  switch in `jobs.tf` (the job's one env, one line), `jobs.json` and
  the plan fixture (its two lines, the job's planned env and its
  configuration's).

## CI

No workflow change and no new fragment. The `infrastructure` job
plans the fixture with the job and with `workloads` off without it,
and runs the engine on both. Still 13 checks. No `CHANGELOG.md`
entry, as for the other PT milestones.

Not here: PT-11a8's P11 zeros, P12 under `--real`, the engine's
refusal of `vpc_access` and the rest of the job's refused shapes;
PT-11a9's G1 items and release steps.
