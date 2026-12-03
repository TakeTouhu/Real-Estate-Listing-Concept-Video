# ADR-0219 — The web service with its ClamAV sidecar, behind `workloads`

Status: Accepted (PT-10a10, 2026-12-02). V1 to V6 are the plan's
values the owner accepted on 2026-12-02 at 08:48Z, answering every
PT-10 question as recommended; the owner's own text of Q6 and Q8
holds the 300 s limit, the 620 s keep-alive, the web check every 5 s
for up to 60 s, clamd's 180 s wait and no liveness restart, and the
sidecar is the owner's answer to Q7 (Decision 5). The shape, the
rules and the settings that are not time values are the CTO's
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
subnet for private ranges only. CPU, memory, instances and
concurrency are inputs (Q12, applying), and so is CPU between
requests (T4, G1's; not among Q12's answers). Its ingress is
`INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER`, Google's "Internal and
Cloud Load Balancing": it blocks direct internet requests to the
`run.app` address, and admits internal traffic, such as the VPC's,
and any Google Cloud load balancer, an external one included. No
load balancer exists before PT-10a11, and the code grants no one the
invoker role; the load balancer and who may invoke the service are
PT-10a11's (P4).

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
recommended. The owner's own text holds the windows and periods: Q6,
a request limit of 300 s, `KEEP_ALIVE_TIMEOUT` 620 s measured at G1,
a startup check every 5 s for up to 60 s and no liveness restart;
Q8, clamd's startup awaited at most 180 s; Q7, the sidecar. The
one-second timeout and the 0 s initial delay of V3 and V5, and V5's
period of 5 s with a threshold of 36, are not in that text: they are
the plan's V3 and V5, accepted with "every question as recommended"
(decisions section 4: the plan's V1 to V33 stand), and the 1 s and
0 s equal Google's own defaults. Each value below is an entry of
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
`"false"`, which P1 refuses (and P12, for the fixture's value). The
schema's
`google_cloud_run_v2_service` fields are `schema-fields.json`'s.

## Not decided here

- The load balancer, the `run.app` address and invocation: PT-10a11.
- The jobs, P3's and P1's job halves: PT-10a12.
- CI planning `workloads` off as well (C-17): with the jobs (TODO).
- The input values (Q12, Q13): G1.
- P11, images in the project's own registry path: no milestone of
  the PT-10 split builds it. The image inputs are held to a digest
  alone, and CI's fixture names `ci.invalid`; who builds it is the
  CTO's (TODO).
- The jobs' accounts on P6's list of who runs as whom: PT-10a12.
- `workloads` given on the command line: PT-10a13's bootstrap order
  reads it from a file (TODO).

## Risks

- **The sidecar's order and probe are inferred.** Whether Cloud Run's
  probe reaches clamd's loopback bind, and how long a 1-vCPU clamd
  takes to load, are G1's (C-22).
- **620 s is Google's example, not measured.** G1 measures 5xx with
  and without it (Q6).
- **Every cold start waits for clamd** (Q12, min instances 0).

## Built in PT-10a11 — the load balancer, the one way in

Status: Accepted (PT-10a11, 2026-12-03). The owner answered PT-10 Q5(a)
and Q9 on 2026-12-02 at 08:48Z, every question as recommended: the
entrance is global, and its time values are those below. The shape,
the rules and the settings that are not time values are the CTO's
(C-14, C-17, S13). No new record; no migration, no application code.
The text above this section is not edited.

### Decision 8 — One global entrance (Q5(a))

`load-balancer.tf` plans, with `workloads` on and none of it off, a
global external Application Load Balancer, `EXTERNAL_MANAGED`
written. TLS ends at Google's site nearest the user and nothing is
stored there: `enable_cdn` is written false and there is no backend
bucket; stored data stays in the region. A serverless NEG in the
region, `vtv-web-neg`, names the service; the backend `vtv-web-backend`
has it as its one backend, with no health check (not supported), no
Cloud Armor policy, no IAP and no request header of its own. The URL
map `vtv-web` sends every request to it and adds no header. The
HTTPS proxy holds a Google-managed certificate for `var.domain`, the
SSL policy `vtv-web-tls` (`MODERN`, at least TLS 1.2; C-14) and TLS
early data off. Two forwarding rules share the global address
`vtv-web-address`: 443 to that proxy, 80 to an HTTP proxy whose URL
map `vtv-web-redirect` only redirects to HTTPS on the same host and
path, keeping the query, with Google's default code. Logging is written off,
so no request address with a signed token is kept here (C-14). The
output `web_address` is where the owner's DNS points `var.domain` (T2).

### Decision 9 — The `run.app` address off, no invoker check

The service now writes `default_uri_disabled = true`, so its
`run.app` address does not answer, and `invoker_iam_disabled = true`,
Google's way to admit requests with no Google identity (plan section
6.9): the app signs its users in itself, and an `allUsers` binding,
refused by P5, and by a domain-restricted organization policy where
the project has one (Q13), is not needed. Its ingress stays
"Internal and Cloud Load Balancing", so from the internet only the
load balancer reaches it. No invoker binding is written: P6 allows
no Cloud Run IAM type, and P4 refuses any.

### Decision 10 — The owner's answer to PT-10 Q9

Each value is an entry of `infra/approved-values.json` citing its line:

- **V7** `http_keep_alive_timeout_sec`, HTTPS proxy: **610** s.
- **V7b** `http_keep_alive_timeout_sec`, HTTP proxy: **610** s.
- **V8** backend `timeout_sec`: **3600** s, fixed by Google (`fixed`).
- **V8b** backend `connection_draining_timeout_sec`: **300** s.
- **V9** URL map retry policy: **absent**; Google retries once.
- **V10** backend outlier detection: **absent**, no ejection.
- **V11** Cloud Armor rate rule: **absent** at launch (P4, not P7).

610 s equals Google's default and 300 s Google's draining default;
both are written. V8 is Google's 60 minutes for a serverless NEG,
where writing `timeout_sec` fails; Cloud Run's 300 s (V1) is the limit
that matters. With no retry policy, Google retries a request with no
body once on 502, 503 or 504, and never a POST. V9 is listed by
`default_route_action.retry_policy.num_retries` of `vtv-web` and V10
by `outlier_detection.base_ejection_time.seconds`. V11 is no time
field, so P4 refuses a security policy, and P1 its types. Google plans
the backend's `cdn_policy` unknown even with CDN off; its cache times
are classified in `not-time.json`, since nothing is cached and P4
refuses a `cdn_policy` written. The proxies' 610 s against the web
container's `KEEP_ALIVE_TIMEOUT` of 620 s is proved at G1 (Q6).

### Decision 11 — The rules

- **P4** (new): the entrance's resources exactly, each once with
  `workloads` on and none off. The service's ingress, `run.app`
  address off and invoker check off; the NEG serverless; the backend
  `EXTERNAL_MANAGED`, CDN and logging off, one backend; the redirect
  map's `https_redirect`; the policy `MODERN` at TLS 1.2; early data
  off; each rule `EXTERNAL_MANAGED` on 443 or 80. Each is written as
  a constant and planned so. Each link is written as a reference to
  its one resource, from each rule to the service, and the
  certificate names `var.domain` alone. Refused, written or planned:
  another kind of NEG, or its `cloud_run` `tag` or `url_mask`; a
  Cloud Armor policy, a request header, a health check, outlier
  detection, a `cdn_policy`, `iap` or `security_settings` on the
  backend (the last two can hold a client secret or a key, which P2
  does not read below the top level); any route or `header_action`
  on `vtv-web` but its backend; on `vtv-web-redirect` a backend, a
  route, a `header_action` or another host or path; a backend
  service named by either rule; a certificate map or mutual TLS; an
  address other than Google's external default.
  Refused anywhere: a domain mapping, a Cloud Run invoker binding, a
  backend bucket and a Cloud Armor policy.
- **P13**: a Compute resource planned with no region, location or
  zone must be of a listed global type: the network and its peered
  range (ADR-0215), and the load balancer's global types (Q5(a)). Any
  other global type is refused, whatever P1 lists.
- **P7**: Decision 10's entries.

One negative fragment, `second-entrance`: a third forwarding rule, on
8080 to the HTTPS proxy, of a type P1 lists, refused by P4 alone. A
fragment can only add a resource, so P4's other cases are Vitest's.

### Decision 12 — The preflight and a backend service's `backend`

The backend service names its NEG in a nested block called `backend`,
the keyword ADR-0212 Decision 4 has the preflight refuse as a block,
meaning OpenTofu's state backend. That one always has a label and
lives only in a `terraform` block, which the preflight allows only as
`versions.tf`'s pinned text. The preflight now passes exactly the
line `backend {`, with no label, one level inside a
`resource "google_compute_backend_service"` block, counting `{` and
`}` outside strings and comments. A labelled `backend`, one at any
other depth, in any other block or after the resource closes, and
`backend{`, stay refused, each with a test.

### Measured

On 2026-12-03, offline as in "Measured" above, with the same two
zips: the root plans the load balancer with `workloads` on, and its
plan passes every rule; each negative fragment, `second-entrance`
included, is refused by its own rule alone; with `workloads = false`
from a tfvars file no load balancer is planned and only P12 refuses,
for the fixture's value. The global address plans its `address_type`
null when written `EXTERNAL`, so nothing writes it. The backend plans
`cdn_policy`, `timeout_sec` and `protocol` unknown; the certificate
plans its domain, the NEG the service's name.

### Not decided here, by PT-10a11

- DNS and the certificate: G1 points `var.domain` at `web_address`;
  Google issues the certificate only once that resolves (applying).
- The backend's protocol to Cloud Run is Google's default, unwritten.
- What the invoker check off admits from inside the VPC: G1 (TODO).
- The jobs: PT-10a12.
