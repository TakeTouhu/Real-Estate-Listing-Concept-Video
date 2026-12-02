# API Changes — PT-10a10

The web service with its ClamAV sidecar, behind `workloads`
(ADR-0219). Production readiness, part 2. **No API change**: no route,
request, response, stored value, permission or migration changes, and
no application code. What changes is the infrastructure code, the
policy engine, its lists and their tests. Nothing is applied, deployed
or pushed. The repository keeps no OpenAPI file; this summary is the
change record.

## The code

- `infra/tofu/web.tf` (new): `google_cloud_run_v2_service.web`,
  `count = var.workloads ? 1 : 0`. It is named `vtv-web`, sits in the
  region, has `deletion_protection` on and runs as `vtv-web-run`. Its
  egress is Direct VPC to private ranges only. Its ingress is
  `INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER`, Google's "Internal and
  Cloud Load Balancing": it blocks direct internet requests to the
  `run.app` address and admits internal traffic and any Google Cloud
  load balancer. No load balancer exists before PT-10a11, and the
  code grants no one the invoker role. Its request limit is 300 s
  (V1).
  - The `web` container runs `var.web_image` on port 3000 with no
    `command` or `args`. It waits for `clamav` and has a startup
    probe on `/api/health` (V3) and no liveness probe (V4). Its
    environment is `infra/policy/web-env.json`'s eleven plain and
    seven secret names. Each secret comes from its own container at
    `var.secret_versions`' number for it, never `latest`.
    `KEEP_ALIVE_TIMEOUT` is `620000` (V2). `CLAMAV_HOST` is
    `127.0.0.1` and `CLAMAV_PORT` is `3310`.
  - The `clamav` container runs `var.clamav_image` with no port,
    environment, command, args or volume. Its startup probe is TCP
    3310 (V5), and it has no liveness probe (V6).
- `infra/tofu/variables.tf`: eighteen new inputs, none with a
  default. They are `workloads`, the two images by digest,
  `secret_versions`, the mail and proxy settings, and the sizes,
  instances and concurrency (Q12, G1's), and CPU between requests
  (T4, G1's).
- `infra/tofu/ci-fixture.tfvars`: fake values for them. Its images
  are under `ci.invalid` with zero digests, its mail is under
  `example.com`, and `workloads` is on.

## The owner's list

`infra/approved-values.json` gains twelve entries citing ADR-0219
Decision 5:

- V1, `template.timeout` `300s`.
- V2, `KEEP_ALIVE_TIMEOUT` `620000`, at the new address
  `env:web/KEEP_ALIVE_TIMEOUT`.
- V3 and V5, each container's startup probe: 0, 1, 5 and 12 for
  `web`, and 0, 1, 5 and 36 for `clamav`. Each entry names its
  container.
- V4 and V6, the liveness probes, absent.

## The engine

`node infra/policy/check-plan.ts <plan.json> <schema.json>` now checks
the service's type: it is on `resource-types.json`, and its time
fields are on `time-fields.json` and `not-time.json`.

- **P1** refuses a `workloads` not planned as true or false. It
  refuses a service count other than one with it on, or none with it
  off. It refuses any other service.
- **P3** refuses a web container whose image is not `var.web_image`
  alone, and a `command` or `args` on any container of that image.
- **P6** refuses a Cloud Run account not known when planned, one not
  on `iam.json`, and a web service not run as `vtv-web-run`.
- **P7** reads the `env:` entry. It refuses one not written or
  planned as listed, and an owner's setting with no entry.
- **P9**'s plan half refuses each of these:
  - containers other than `web` and `clamav`;
  - a sidecar image other than `var.clamav_image` by digest;
  - a sidecar port, environment, command, args or volume;
  - a sidecar probe other than TCP 3310;
  - a web container that does not wait for the sidecar alone;
  - ClamAV names other than loopback's.
- **P10** refuses a `KEEP_ALIVE_TIMEOUT` not written as a constant of
  whole milliseconds above 0, and the name on any other container.
- **P14** refuses a web container name not on `web-env.json`, one
  missing, one set twice, and one not written as a constant. It
  refuses a plain name from a secret, and a secret from another
  container, not by a version number or planned with a value.

It prints `Policies passed: P1, P2, P3, P5, P6, P7, P9, P10, P12, P13,
P14, P15, P16.`

## The CI job

`infrastructure`, unchanged: it plans the fixture, now with the
service, and runs the engine. Still 12 checks.

## Tests

`tests/infra/policy.test.ts` covers the new rules:

- P1, P3, P6, P7, P9, P10 and P14 each have their negative cases on
  the good plan, `SESSION_TTL_SECONDS` and `LOG_LEVEL` set among
  them.
- `web-env.json`'s names are the environment schema's, or
  `KEEP_ALIVE_TIMEOUT`. Its secrets are `secrets.json`'s and the web
  account's bindings. The four names a production start needs are
  among them.
- The installed Next.js reads `KEEP_ALIVE_TIMEOUT` with `parseInt` in
  base 10 and ignores 0.
