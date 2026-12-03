# API Changes — PT-10a12b

The ops runners: run the ops job only, read only its own 7-year
record (ADR-0220, "Built in PT-10a12b"). Production readiness, part 2.
**No API change**: no route, request, response, stored value,
application permission or migration changes, and no application
code. What changes is the infrastructure code, its cloud IAM role and
bindings listed under "The code", the policy engine, its lists and
their tests. CI's steps are unchanged. Nothing is applied, deployed,
run or pushed. The repository keeps no OpenAPI file; this summary is
the change record.

## The code

- `infra/tofu/runners.tf` (new):
  - `google_project_iam_custom_role.ops_runner`, `vtvOpsRunner`, GA,
    exactly `run.executions.get`, `run.executions.list`,
    `run.jobs.get`, `run.jobs.run`, `run.jobs.runWithOverrides` and
    `run.operations.get` (C-16, inferred names, proved at G1);
  - `google_cloud_run_v2_job_iam_member.ops_runners`, `count =
    var.workloads ? length(var.ops_runners) : 0`: that role for each
    runner on `vtv-ops-job` in `var.region`, no condition;
  - `google_project_iam_member.ops_view`, counted the same way:
    `roles/logging.viewAccessor` for each runner, conditioned to the
    resource name of the view `vtv-ops`.
- `infra/tofu/logging.tf`: the bucket `vtv-ops-records` (2557 days,
  unlocked, `PREVENT`) and its sink, filtered to `vtv-ops-job`'s
  entries, with the token-URL exclusion; `vtv-records`' filter keeps
  `vtv-migrate-job` and the break-glass entries alone; the view
  `vtv-ops` now sits on `vtv-ops-records`.

## The owner's list

`infra/approved-values.json` gains V29 (2557) and V30 (`false`) for
`vtv-ops-records`, each citing ADR-0217 Decision 4's line.

## The engine

`google_cloud_run_v2_job_iam_member` and `google_project_iam_member`
are on `resource-types.json`, their fields on `schema-fields.json`,
regenerated; none is a time field. `iam.json` gains the role and the
two bindings under `runners`; `logging.json` the second record bucket
and its sink, and the view's new bucket.

- **P6** holds each runner's binding exactly: at its address, each
  runner once with `workloads` on and none off, by its role on its one
  resource; the run binding with no condition, the view binding with
  exactly the one condition naming `vtv-ops`. Any other project-level
  binding is refused.
- **P8** (new) holds the ops run model, a check per line of ADR-0206
  Decision 4: one or two runners, each `user:`; the runner role's
  permissions `run.` ones with no update, delete or policy; no person
  bound but by the two bindings, never on the migrate job, an account,
  a secret, the bucket or the project, never by a predefined role; and
  the ops account reading `database-url-ops` alone.
- **P16** holds the two record buckets and their filters by
  `logging.json`.

It prints `Policies passed: P1, P2, P3, P4, P5, P6, P7, P8, P9, P10,
P11, P12, P13, P14, P15, P16.` Still 12 checks.

## Tests

- `tests/infra/policy.test.ts`: the good plan with the role, the two
  bindings and the ops job's record; P6's view and expiry cases; a P8
  case for each line of ADR-0206 Decision 4, a third runner, a
  `group:` runner, a runner on the migrate job or the project,
  `run.jobs.update` in the role, a predefined role and ops retries 3;
  P16's and P7's cases on the two record buckets; and a test reading
  each sink's filter that every kind of entry is kept in exactly its
  buckets.
