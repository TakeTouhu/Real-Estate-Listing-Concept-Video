# API Changes — PT-10a12

The migrate and ops jobs, each as its own account, images from the
project's registry (ADR-0220). Production readiness, part 2. **No API
change**: no route, request, response, stored value, permission or
migration changes, and no application code. What changes is the
infrastructure code, the policy engine, its lists, CI's
`infrastructure` job and their tests. Nothing is applied, deployed,
run or pushed. The repository keeps no OpenAPI file; this summary is
the change record.

## The code

- `infra/tofu/jobs.tf` (new), each job `count = var.workloads ? 1 :
  0`, in the region, one task, a parallelism of 1,
  `deletion_protection = true`, Direct VPC egress to private ranges
  through the service's subnet, and no execution token:
  - `google_cloud_run_v2_job.migrate`, `vtv-migrate-job`, as the
    account `vtv-migrate-job`: the container `migrate` runs
    `var.migrate_image` with no `command` or `args`; `DATABASE_URL`
    from `database-url-migrate` by reference; retries 0 (V14), a task
    timeout of 1800 s (V15).
  - `google_cloud_run_v2_job.ops`, `vtv-ops-job`, as the account
    `vtv-ops-job`: the container `ops` runs `var.ops_image` with no
    `command` and no stored `args`; `DATABASE_URL` from
    `database-url-ops` by reference; retries 0 (V12), a task timeout
    of 300 s (V13).
- `infra/tofu/variables.tf`: the inputs `migrate_image` and
  `ops_image`, no default, validated to a digest alone.
- `infra/tofu/ci-fixture.tfvars`: the four images in the fake
  project's registry path,
  `zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images/`, by a
  digest of zeros, and versions for the two database secrets.

## The owner's list

`infra/approved-values.json` gains V12 to V15, each citing its line of
ADR-0220 Decision 4.

## The engine

`google_cloud_run_v2_job` is on `resource-types.json`, its fields on
`schema-fields.json`, regenerated, and each time-like field on
`time-fields.json` or `not-time.json`; the job container's
`startup_probe`, planned unknown, is on `not-time.json`.
`infra/policy/jobs.json` (new) lists each job's name, account,
container, image input and secret names.

- **P1** refuses a job not on `jobs.json`, one not planned exactly
  once with `workloads` on or planned with it off, another name, and a
  task count, parallelism or deletion protection other than 1, 1 and
  on.
- **P3** refuses a job container other than its listed one, and a
  `command` or `args`, written or planned; and a sandbox, a container
  with `sandbox_launcher` or a volume on any Cloud Run resource, the
  service's included, written or planned.
- **P6** names both jobs' accounts and refuses a job running as the
  web account, the other job's or none, and a Cloud Run resource with
  no account listed for it.
- **P7** reads V12 to V15 and refuses a probe on a job's container.
- **P11** (new) refuses an image that is not its own input alone, not
  known when planned, or not by digest under
  `<region>-docker.pkg.dev/<project>/<repository>/`, and any worker
  image or input.
- **P12** fixes the two new inputs and admits `false` for
  `workloads`.
- **P14** holds each job's names to `jobs.json`.

It prints `Policies passed: P1, P2, P3, P4, P5, P6, P7, P9, P10, P11,
P12, P13, P14, P15, P16.`

## The CI job

`infrastructure` checks that its first plan's `workloads` is true,
also plans the fixture with a second file it writes,
`workloads = false`, checks that plan's `workloads` is false, and runs
the engine on it. Still 12 checks.

## Tests

- `tests/infra/policy.test.ts`: the good plan with both jobs; each
  P1, P3, P6, P7, P11 and P14 case on them with one change, among
  them `:latest`, a Docker Hub path, a short digest and another
  project's path; a sandbox by a Docker Hub image, with a command or
  a banned name, a sandbox launcher and a secret mounted as a volume;
  V12 to V15 on the list; and the plan with `workloads` off.
- `tests/container-images.test.ts`: the image guard holds the two
  changed steps word for word.
