# ADR-0219 — The web service with its ClamAV sidecar, behind `workloads`

Status: Accepted (PT-10a10, 2026-12-02). V1 to V6 are the owner's
answers to PT-10 Q6 and Q8, and the sidecar the owner's answer to Q7
(2026-12-02 08:48Z, every PT-10 question as recommended); the shape,
the rules and the settings that are not time values are the CTO's
(C-10, C-11, C-17, C-25). A milestone of production readiness, part 2,
approved by the product owner on 2026-11-26 (row PT-10; the PT-10
split's tenth PR). No migration, no application code. ADR-0163,
ADR-0175 and ADR-0214 are not edited. The PT-10 decisions call this
record 0218; ADR numbers move up by one at merge. PT-10a11 adds a
"Built in PT-10a11" section here.

## Context

The web app runs from its image (ADR-0175) and scans each upload with
clamd (ADR-0164). Cloud Run has no raw TCP between services, so clamd
runs in each web instance, from our image (ADR-0218), on loopback
(plan C6, C-25). On a new project no image or secret version exists
before the first apply, so the service cannot be part of it (F13):
the input `workloads` leaves it out (C-17). The security review found
that any setting the schema knows could reach the web app (S4), so
its environment is an exact list (C-10).

## Decision 1 — Behind `workloads`

`workloads` is a bool with no default. Off, nothing of this record is
planned; on, the one service `google_cloud_run_v2_service.web`
(`count`). CI's fixture sets it on, so CI plans and checks the
service. P1 refuses any other Cloud Run service, and a count other
than one with `workloads` on, or none with it off.

## Decision 2 — The service

`vtv-web` in the region, `deletion_protection` on, running as the web
account `vtv-web-run` (ADR-0215), with Direct VPC egress on the
subnet for private ranges only. CPU, memory, CPU between requests,
instances and concurrency are inputs (Q12, applying). Its ingress is
an internal load balancer's alone and no member may invoke it: the
`run.app` address, the load balancer and public invocation are
PT-10a11's (P4), so until then nothing reaches the service.

## Decision 3 — The web container

`var.web_image`, port 3000, no `command` and no `args`: the image's
own entrypoint runs (ADR-0175 Decision 5; P3). Its environment is
exactly `infra/policy/web-env.json`: eleven plain names, plan section
6.11's, and seven secret names, each from its own container of
ADR-0215 by `secret_key_ref`, at the version number
`var.secret_versions` gives, never `latest` (C10). No value of a
secret is in the code, a plan or the state. Rate limits, session
lengths, the log level and `VIDEO_PROVIDER` keep the code's defaults,
since no other name may be set (S4). Each name is a key of
`serverEnvSchema` or `KEEP_ALIVE_TIMEOUT`, and the four names a
production start needs (`apps/web/src/lib/startup.ts`) are among
them; a test holds both. Its startup probe asks `/api/health`, the
public liveness route, on 3000.

## Decision 4 — The ClamAV sidecar (C-25, Q7)

`var.clamav_image`, by digest, with no port, environment, command,
args or volume: our image's entrypoint and settings run, among them
no signature download (V32) and `clamd.conf`'s loopback bind. Its
startup probe asks TCP 3310. The web container `depends_on` it, so it
starts once clamd answers; the web app finds it at `CLAMAV_HOST`
`127.0.0.1` and `CLAMAV_PORT` `3310`, as in `production-mode` since
PT-10a9. Readiness still asks the database alone. Where Cloud Run's
probe connects from is proved at G1, with C-22's fallbacks.

## Decision 5 — The owner's answers to PT-10 Q6 and Q8

The owner answered on 2026-12-02 at 08:48Z, every PT-10 question as
recommended: Q6, a request limit of 300 s, `KEEP_ALIVE_TIMEOUT` 620 s
measured at G1, a startup check every 5 s for up to 60 s and no
liveness restart; Q8, clamd's startup awaited at most 180 s; Q7, the
sidecar. The plan's V3 and V5 hold the one-second check with no
initial delay inside those windows. Each value below is an entry of
`infra/approved-values.json` citing its line:

- **V1** `template.timeout`, the request limit: **300s**.
- **V2** `KEEP_ALIVE_TIMEOUT` on `web`: **620000** ms (`value`).
- **V3** `web` startup probe `initial_delay_seconds`: **0** s.
- **V3** `web` startup probe `timeout_seconds`: **1** s.
- **V3** `web` startup probe `period_seconds`: **5** s.
- **V3** `web` startup probe `failure_threshold`: **12**, so 60 s.
- **V4** `web` liveness probe: **absent**, no restart.
- **V5** `clamav` startup probe `initial_delay_seconds`: **0** s.
- **V5** `clamav` startup probe `timeout_seconds`: **1** s.
- **V5** `clamav` startup probe `period_seconds`: **5** s.
- **V5** `clamav` startup probe `failure_threshold`: **36**, so 180 s.
- **V6** `clamav` liveness probe: **absent**, no restart.

An absent liveness probe is listed by its `period_seconds`; a probe
written without it still plans its other time fields, which have no
entry, so P7 refuses it. 180 s equals the image's own wait (V31). No
readiness probe is written; one would have no entry.

## Decision 6 — `KEEP_ALIVE_TIMEOUT` is a value Next.js reads (C-11)

Next.js 15.5's `server.js` takes `parseInt(KEEP_ALIVE_TIMEOUT, 10)`
and sets Node's `keepAliveTimeout` only when that is above 0: `620s`
would be read as 620 ms and `0` ignored. P10 refuses the name on any
other container, and a value not written as a constant or not whole
milliseconds above 0, written or planned; P7 refuses one other than
V2. A test reads the installed Next.js's template and start code, so
an upgrade that reads it otherwise fails. No 600000 floor (C-11).

## Decision 7 — The rules

- **P1**: the service count of Decision 1.
- **P3**: the web container's image is `var.web_image` alone, and no
  container of that image has a `command` or `args`. The jobs' half
  is PT-10a12's.
- **P6**: a Cloud Run resource's account must be known when planned
  and a listed account of the project; the web service's is
  `vtv-web-run`.
- **P7**: an entry's address may now be `env:web/KEEP_ALIVE_TIMEOUT`,
  the one owner's setting of a container's environment, its path
  `value`, its kind `value`; it must be written as the listed
  constant and planned as listed, and is refused written or not when
  it has no entry. A named entry on `template.containers` picks a
  container by its name, so V3 and V5 name `web` and `clamav`.
- **P9**, its plan half: exactly the two containers, the sidecar as in
  Decision 4, the web container waiting for it alone, and the two
  ClamAV names written and planned as loopback's.
- **P10**: Decision 6.
- **P14**: the web container's names are written as constants and are
  exactly `web-env.json`'s, each once; a secret name's source is its
  own container and version input alone, planned as a number.

No negative fragment: a fragment can only add a resource, and a
second service is refused by P1 and by P7 for its time fields, so no
fragment isolates one rule. Each rule's negative cases are Vitest's.

## Measured

On 2026-12-02, offline in an empty network namespace with an empty
`HOME`, OpenTofu 1.13.11 (zip SHA-256 equal to `TOFU_SHA256`) and the
provider's zip (SHA-256 equal to the lock file's `zh:3d9eee56…7eb5c`):
the root plans and its plan passes every rule. The service plans with
the web account's address known, each secret's container and version
known, and the sidecar's `ports` unknown, so P9 reads the sidecar's
ports where they are written. With `workloads = false` from a tfvars
file the root plans no service and only P12 refuses, for the
fixture's value; given as `-var=workloads=false`, it plans the string
`"false"`, which P1 refuses. The schema's
`google_cloud_run_v2_service` fields are `schema-fields.json`'s.

## Not decided here

- The load balancer, the `run.app` address and invocation: PT-10a11.
- The jobs, P3's and P1's job halves: PT-10a12.
- CI planning `workloads` off as well (C-17): with the jobs (TODO).
- The input values (Q12, Q13): G1.

## Risks

- **The sidecar's order and probe are inferred.** Whether Cloud Run's
  probe reaches clamd's loopback bind, and how long a 1-vCPU clamd
  takes to load, are G1's (C-22).
- **620 s is Google's example, not measured.** G1 measures 5xx with
  and without it (Q6).
- **Every cold start waits for clamd** (Q12, min instances 0).
