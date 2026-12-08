# tests

Cross-cutting suites that do not belong to a single workspace package.

## `tests/integration/*.db.test.ts`

Live-PostgreSQL integration tests. They are **excluded** from the default
`pnpm test` run (see `vitest.config.ts`) so the required checks stay offline and
deterministic, and are run explicitly with:

```bash
export DATABASE_URL="postgresql://user:pass@localhost:5432/revt_test?schema=public"
pnpm --filter @app/database run db:migrate
pnpm test:db
```

`DATABASE_URL` must point at a disposable database. These suites create and
delete rows under fixture ids and must never run against production data. CI
runs them in the `database` job against a PostgreSQL 16 service container with
throwaway credentials.

The development pipeline's suite runs each case on the shared folder and, when
`GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT` names a Cloud Storage emulator, again in a
fresh bucket there (ADR-0162). The `database` job names one, and in CI a missing
name fails the file; a local run without one runs the folder's cases alone.

## `tests/media/*.media.test.ts`

Suites that run the real `ffmpeg` and `ffprobe` (ADR-0072): the dormant
deliverable composer and media inspector on synthetic clips, and the committed
disclosure images laid over a real encode. They are **excluded** from
`pnpm test` and run explicitly, with FFmpeg on the `PATH`:

```bash
pnpm test:media
```

Every input is generated in the test or committed in `assets/disclosure/`; no
customer or provider media is used. Without FFmpeg the run fails, its tests
reported as skipped. CI runs them in the `media` job on Ubuntu 24.04.

## `tests/storage/*.gcs.test.ts`

Suites that speak to the Cloud Storage emulator (ADR-0156 to ADR-0161):
the Google Cloud Storage adapter storing, reading, streaming and deleting
objects in a bucket of each test's own, the web app's own storage as a
bucket and an endpoint choose it, and the worker's view of a bucket under
its staging sink, composition, media validation and Clean Master seams,
with the proxy variables naming a proxy that is not there. They are
**excluded** from `pnpm test` and run explicitly, with the emulator
running and named:

```bash
export GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT=http://127.0.0.1:4443
pnpm test:gcs
```

Without the variable the run fails: Vitest marks the file failed and its
tests skipped. An origin that is not on this machine is refused, and the
adapter sends no request through a proxy and no token to any store but
Google's, so no suite reaches a real store. The
emulator has no permissions, so what Google answers a caller that may not
read or list is not seen here. Nor does it check a resumable upload's
precondition before its last chunk, or cancel one, so when Google checks
the precondition, and that a cancel cancels, are not seen here either. CI
runs them in the `storage` job beside the emulator's service container.
*Amended in PT-11a2: `first-deployment.gcs.test.ts` runs the
first-deployment checks CL0, LP3, LP4, PT1, PT2, WF1 and CL1 on the
`emulator` target and asserts each line, outcome and facts.*
*Amended in PT-11a3: it runs RP1, RP1b and RP2 too, before CL1. RP1
shows the emulator checking a resumable upload's precondition at the
completion of two uploads sent through the staging sink's client, each
with its first part sent before either was completed. WF2 and WF3 move
to PT-11a3b by the CTO's order at the named seam.*
*Amended in PT-11a3b: it runs RP3, RP4, RP5, RP6 and RP6b too, after
RP2. The emulator stores a wrong-MD5 last chunk, finishes an object on
a status query, takes a middle chunk off the 256 KiB rule, and cancels
nothing on a `DELETE`, so RP3 to RP6 are `not-measurable`; RP6b is
`observed`. WF2 and WF3 move to PT-11a3c.*
*Amended in PT-11a3c: it runs WF2 and WF3 too, after WF1. The
emulator stores a create-only write whose MD5 is not its bytes', so
WF2 is `not-measurable`, and answers an 8 MiB create-only write to a
stored key `412` after the request has read its whole body, so WF3 is
`observed` with `early: "false"`.*
*Amended in PT-11a4: it runs LP1 and LP2 too, after CL0, and SR1 to
SR4, after RP6b. The emulator answers the permission test `404` and the
bucket's metadata read `200`, having no IAM, so LP1 and LP2 are
`not-measurable`; it answers a read pinned to a generation written over
`404` and streams every old byte after an overwrite or a delete, so SR1
and SR2 pass; it does not apply `fields`, so SR3 is `not-measurable`;
SR4 is `observed`. TK1 to TK4 move to PT-11a4b.*
*Amended in PT-11a4b: it runs TK1 to TK4 too, after SR4. The
emulator is sent no token and the metadata server is never asked, so
TK1 (a list, answered `200`) and TK2 are `not-measurable`; TK3 reads
the machine's own `/etc/resolv.conf`, counts alone, and is `observed`;
TK4 is `not-run`.*

## `tests/scanner/*.clamav.test.ts`

Suites that speak to a ClamAV daemon (ADR-0163): the ClamAV scanner
passing clean photos and finding EICAR, a ZIP holding it behind a real
JPEG, and that ZIP at the end of a photo as large as an upload may be;
failing a photo past the daemon's limit and a scan no daemon answers; and
an upload through `completeUpload` ending `READY`, `QUARANTINED` and
`FAILED`; and the web app's scanner, built from `CLAMAV_HOST` and
`CLAMAV_PORT`, asking the daemon (ADR-0164). They are **excluded** from
`pnpm test` and run explicitly, with a daemon on this machine and its
port named:

```bash
export CLAMAV_TEST_PORT=3310
pnpm test:clamav
```

Without the variable the run fails: the file fails as it loads, and none
of its tests runs. The host is always `127.0.0.1`. CI runs them in the
`storage` job beside a pinned ClamAV service container.

## `tests/email/*.smtp.test.ts`

Suites that speak to Mailpit, a mail catcher, over SMTP (ADR-0166): the
SMTP email sender delivering one email over STARTTLS, with Mailpit's own
certificate as the only authority trusted, its Japanese subject and body,
an emoji, lines that are or start with a dot, and a body of the longest
length on one line, all arriving intact and as seven-bit text in lines
SMTP allows; and refusing, with nothing arriving, Mailpit's certificate
when it is not trusted, the same certificate under another name, and
TLS from the first byte against a server that speaks STARTTLS. They are
**excluded** from `pnpm test` and run explicitly, with Mailpit on this
machine and its two ports named:

```bash
export MAILPIT_TEST_SMTP_PORT=1025 MAILPIT_TEST_API_PORT=8025
pnpm test:smtp
```

Without either variable the run fails: the file fails as it loads, and
none of its tests runs. The host is always `127.0.0.1`, for SMTP and for
reading back through Mailpit's API. CI runs them in the `storage` job
beside a pinned Mailpit service container.

## `tests/e2e/*.spec.ts`

The browser test (ADR-0121): Playwright's Chromium drives the web app, which
the run starts under `next dev` with the test provider and a shared folder
under `.e2e/`. It is **excluded** from `pnpm test` and run explicitly, with a
disposable, migrated database on this machine and FFmpeg on the `PATH`:

```bash
export DATABASE_URL="postgresql://user:pass@localhost:5432/revt_e2e?schema=public"
pnpm --filter @app/database run db:migrate
pnpm test:e2e
```

The test goes from sign-up to a Property's photos analyzed from the review
page (GS-13b, ADR-0122). Each test signs up its own owner and organization, so
runs never meet. Its helpers live in `tests/e2e/support/`; their own unit tests
(`*.test.ts`) run with `pnpm test`. CI runs it in the `e2e` job.

## `tests/container-images.test.ts`

A text guard of every container image's recipe it lists (ADR-0175),
run with `pnpm test`. It reads a Dockerfile as Docker does, comment lines
dropped before continued lines are joined, and holds: the first line
`# check=error=true` and no `# syntax=` or `# escape=`; every outside
image in `FROM`, `COPY --from=` or a mount's `from=` pinned by tag and
digest, one digest for all; no `ARG`, `ADD`, `ONBUILD`, `HEALTHCHECK` or
here-document; no `--chown`, `--chmod`, `chown` or `chmod`; no proxy in
any instruction, and no setting of the app, banned name or name that
reads as a secret in `ENV`; a numeric non-root last `USER` in the
image's own stage; every line of each `<Dockerfile>.dockerignore`,
none starting with `!`, and no root `.dockerignore`. For the web image:
standalone output, one `next build`, under `env -u NODE_ENV`;
`pnpm fetch` and an offline install from the lockfile; the `.env`
refusal, `apps/web` included; the OpenSSL 3 engine required alone; and
the runtime stage word for word. It reads the `web-image` job field by
field: `contents: read`, only `actions/checkout` with
`persist-credentials: false`, `if:` only on the last step, the build
word for word with `-f` for each image, and Docker only to build, run,
exec, read logs, remove and inspect. Anywhere in the workflow: no
`docker` outside that job, and no push, secret, token, build argument,
cache, output, schedule or proxy. It builds nothing: CI's `web-image`
job does.

Since RD-10c (ADR-0176) it lists the worker's Dockerfile too, reads
each image's builds in its own job (`--target` allowed, word for word),
and holds the worker image: its three stages word for word; its ignore
file of exactly the required lines; `check.sh` executable in the
checkout and word for word but its comments, and run under `/bin/sh`
against stand-in `ffmpeg` and `ffprobe` in a temporary folder, where
it passes 7.1 and refuses another series, `libx264rgb` alone and a
changed, missing or extra file;
`apps/worker/image/disclosure-layers.sha256` equal to
`DISCLOSURE_LAYER_ASSETS` line for line and to the committed images'
SHA-256, with `layer-v1-*.png` matching exactly the listed files; and
every step of the `worker-image` job: its name, time limit and whole
`run:` text.

*Amended in PT-8c (ADR-0192): it lists the migration image's
Dockerfile too, holds the `migrate-image` job in `IMAGE_JOBS` (one
build, the scan last), bans `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK` in
every Dockerfile, and holds the migration image: its final
`ENTRYPOINT`, `CMD` and four `ENV` names, `ca-certificates` alone and
no PostgreSQL package, the two `COPY` lines, the install from the
lockfile alone, the six-folder copy and engine check, its ignore file
of exactly the required lines, and the job's files check, path and
hash comparison and offline run.*
*Amended in PT-9b (ADR-0206): it lists the ops image's Dockerfile
too, holds the `ops-image` job in `IMAGE_JOBS` (one build, the scan
last), and holds the ops image: its final `ENTRYPOINT`, no `CMD`, its
three `ENV` names, `ca-certificates` alone and no PostgreSQL package,
its one `COPY`, the build stage equal to the migration image's through
the offline install, the unminified bundle command, the client's
one-folder copy, link and `*.ts` deletion, the engine check, its
ignore file of exactly the required lines, and the job's steps: every
step bounded, the checkout's included, every run of the image offline,
read-only, with no capability and `no-new-privileges`, and the files
check, the six offline runs and the print step each pinned whole.*
*Amended in PT-9c1 (ADR-0206 "Built in PT-9c1"): `production-mode`
builds three tags, the ops image's included, its runs and networks
held word for word as before; the grants file
`infra/database/provision-subscription-grants.sql` holds exactly the
CTO's five statements and names no role made or credential; the job's
"Make the provisioning role" step is pinned whole, between the
migrations and the browser, and alone runs `psql` and writes
`ops.env`; and the production spec runs the ops image through one
helper, `tests/production/support/ops.ts`, whose argument list and
check of each output against the listed values are pinned, with the
env file in the job's folder from `productionRun().folder`, no other
Docker flag in any file the spec reaches, no `DATABASE_URL` in the
spec's own files, none of them naming the e2e specs' `pnpm` path
(`provisionPremiumPlan`), and three runs.*
*Amended in PT-10a1 (ADR-0212): a third kind, `TOOL_JOBS`, holds the
`infrastructure` job, which runs pinned tools and builds no image: its
keys, `contents: read`, env and every step's name, time limit and
whole `run:` text word for word; every `docker run` is the pinned
Node.js image, offline, confined and the runner's user, given only
the temp folder and the dummy token; only the listed OpenTofu
subcommands run, `init` on one line, and nothing aims a plan or
reaches a backend, an input or a cloud identity. The no-`docker`-
elsewhere rule now names the tool jobs too. A new suite,
`tests/infra/preflight.test.ts`, runs the infrastructure preflight on
the repository and on copies of `infra/tofu/` with one change each,
and checks that Git tracks and ignores no state, plan or input file
but the fixture.*
*Amended in PT-10a2 (ADR-0214): the `infrastructure` job's offline
step and its new **Check the policies** step are held word for word
too. A new suite, `tests/infra/policy.test.ts`, runs the policy engine
on `tests/infra/fixtures/plan-good.json` and on copies with one change
each, runs it as CI does with Node.js, and holds each negative
fragment in `tests/infra/negative/` to name one rule. The preflight's
suite also refuses a location not written as `var.region` alone.*
*Amended in PT-10a3 (ADR-0214, "Built in PT-10a3"): the policy suite
also gives the engine `tests/infra/fixtures/schema-good.json`, the
provider's schema cut to the planned type, and refuses each P7 case
on the good plan with one change and a list and record of the test's
own; a second fragment names P7. The preflight's suite refuses a
location key spelled with an escape or parentheses, on one line or
across lines, each template and heredoc form by kind, comments
included, also in the fixture and the lock file, a code line ending
inside a string, a for expression's `=>` on a line after its key and
an iterator named `var`, and passes code spanning lines whose every
line closes its strings. A key computed by an expression is not read
(TODO).*
*Amended in PT-10a4 (ADR-0215): the policy suite's fixtures hold the
network, the bucket and the registry, cut from the offline plan and
schema; each P5 case is refused, and the owner's Q2 values are held
on the list. The preflight's suite refuses a `dynamic` block, nested
or not.*
*Amended in PT-10a5 (ADR-0215): the fixtures also hold the secret
containers, the accounts, the role, the bindings and the default
accounts; each P2 and P6 case is refused, each leak in a plan string
and in a scanned file, never printed. The leaks are built from pieces
in the suite, since P2 scans `tests/infra` too. The preflight's
suite refuses a call of each refused name, also after a `-`.*
*Amended in PT-10a6 (ADR-0216): the fixtures also hold the Cloud SQL
instance, its database and the three sizing inputs; each P15 case is
refused, a disabled, deprecated or beta custom role fails P6, a
write-only root password fails P2, and the owner's Q3 values are held
on the list. A fourth fragment, a second database, names P15. The
image guard pins `infra/database/revoke-public-temporary.sql` to its
one statement and the provisioning step's line applying it.*
*Amended in PT-10a7 (ADR-0217): the fixtures also hold the log
buckets, sinks, exclusions and view, the two audit configs and the
two pgaudit flags; each P16 case, each audit config case of P6 and
each flag case of P7 is refused, and the owner's Q4 and Q5(b) values
and V22 by flag name are held on the list. A fifth fragment, a sink
keeping token URLs, names P16.*
*Amended in PT-10a8 (ADR-0218): `IMAGE_JOBS` holds the
`clamav-image` job (one build, the scan last, the stop step always),
and the no-`docker`-elsewhere rule counts its Dockerfile, which stays
out of `DOCKERFILES`: its own block holds its five instructions, its
`FROM` equal to CI's `CLAMAV_IMAGE`, its ignore file of `clamd.conf`
alone, the job's step limits, every run and exec, and its two proof
steps word for word. The policy suite holds the owner's V31 and V32
on the list and refuses each P9 case and each file case of P7 on the
repository's ClamAV files with one change.*
*Amended in PT-10a9 (ADR-0218 "Built in PT-10a9"): the three rules
that held `production-mode`'s ClamAV stand-in hold our image: four
pinned images, `CLAMAV_IMAGE` not among them; four builds, the ClamAV
Dockerfile last; clamd's run word for word, in the web container's
network namespace. The ClamAV block reads CI's pin from the `storage`
job's `clamav:` service, its `FROM` equal to it, and holds the new
start step whole, the two `web.env` ClamAV lines as the job's only
ClamAV settings, the two port checks, the browser step's clamd log
check and the stop step's log line.*
*Amended in PT-10a10 (ADR-0219): the policy suite plans the web
service in its good plan. It refuses each P1, P3, P6, P7, P9, P10 and
P14 case on it with one change, `SESSION_TTL_SECONDS` and `LOG_LEVEL`
set among them, and holds the owner's V1 to V6 on the list. It holds
`web-env.json`'s names to the environment schema, its secrets to
`secrets.json` and the web account's bindings, and the four names a
production start needs among them. It reads the installed Next.js's
`KEEP_ALIVE_TIMEOUT` code. No negative fragment is added: each rule's
cases are Vitest's (ADR-0219 Decision 7).*
*Amended in PT-10a11 (ADR-0219, "Built in PT-10a11"): the policy
suite plans the load balancer in its good plan. It refuses each P4
case with one change, the invoker bindings by P4 and P6, P13's other
global types and the NEG outside the region, and P7's V7 to V10, and
holds the six entries on the list. The negative fragment
`second-entrance`, a third forwarding rule, is refused by P4 alone.
The preflight suite passes the backend service's `backend` block and
refuses each other `backend`.*
*Amended in PT-10a12 (ADR-0220): the policy suite plans the migrate
and ops jobs in its good plan, and a plan with `workloads` off. It
refuses each P1, P3, P6, P7, P11 and P14 case on them with one change,
among them an image by `:latest`, a Docker Hub path, a short digest
and another project's path, a sandbox and a volume, and holds V12 to
V15 on the list. The
fixture's images are the fake project's registry path. The image
guard holds CI's second plan and both checks word for word. No negative
fragment is added: each rule's cases are Vitest's.*
*Amended in PT-10a12b (ADR-0220, "Built in PT-10a12b"): the policy
suite plans the runner role, the runners' two bindings and the ops
job's own record in its good plan. It refuses P6's view and expiry
cases, a P8 case for each line of ADR-0206 Decision 4, a third or a
`group:` runner, a runner on the migrate job or the project, a
predefined role and `run.jobs.update` in the role, and P16's and P7's
cases on the two record buckets. A small reader of the filters' query
language checks that each kind of entry is kept in exactly its buckets.
No negative fragment is added.*
*Amended in PT-10a14 (ADR-0221): the policy suite builds a plan of
real inputs from the good plan, every fake value replaced by a
placeholder (a made-up project, the owner's Q13 region, hosts and the
runner under the reserved `.test` name, digests of each image's name),
and passes it with `--real`, `workloads` on and off, and with hosts
under the `.example` name or merely ending in a refused name's
letters. It refuses each fake value or shape
of the fixture in real-plan mode by P12 alone, refuses the real plan
in CI's mode by fixture equality, and checks the command line: exit 0
on a pass, 1 on a refusal, 2 on any argument but `--real` third.*
*Amended in PT-10b2 (ADR-0223): the policy suite's schema fixture
holds the alert policy, the log-based metric and the notification
channel, and its good plan the eleventh API. It refuses an uptime
check, a snooze and seven other monitoring types as not listed, a
plan without the Monitoring API, any of the three types declared in
`infra/tofu/`, and each alert threshold, duration, window, count,
severity, `auto_close` and notification rate written with no owner's
entry by P7; it admits the three types with no place, holds every
time-like field of them classified, and the fields not the owner's
exactly the listed ones. No fragment is added.*
*Amended in PT-10b3 (ADR-0223, "Built in PT-10b3"): the good plan
holds the input `alert_recipients` and its two channels. The policy
suite refuses by P17 a channel of another kind, a literal or shared
address, a credential, a second label, `for_each`, a `count` not from
`var.workloads` and the input, a channel turned off, user labels and
unlisted texts, and a recipients list of none, seventeen, a repeat or
another shape; by P2 `sensitive_labels`; by P1 an uptime check and a
snooze as triggers. Real-plan mode swaps the recipients to hosts under
`vtv-stg.notlocalhost` and refuses one under a reserved or local name.
Two fragments are added: `channel-literal` (P17) and `uptime-check`
(P1).*
*Amended in PT-10b5 (ADR-0223, "Built in PT-10b5"): the policy suite
gives the engine two fixture policies and a list of its own, and
refuses by P17 each check of P17.4 to P17.6. One fragment is added,
`log-match` (P17), nine in all.*
*Amended in PT-11a5 (ADR-0227): it lists the check image's Dockerfile
too and holds the `checks-image` job in `IMAGE_JOBS` (one build, the
scan last), and the check image: its final `ENTRYPOINT`, no `CMD`,
`ENV NODE_ENV=production` alone, its one `COPY`, no package and no
Prisma, the build stage equal to the ops image's through the offline
install, the unminified bundle command, its ignore file of exactly the
required lines, and the job's steps: every step bounded, every run of
the image offline and confined, and the files check, the origins
check, the six refused starts and the print step each pinned whole.*
*Amended in PT-11a6: `production-mode` builds the check image as
`checks-image` does and runs it once in the foreground, held word for
word with its step, whose limit is the migrations'; the emulator's
external URL is Google's origin. `check-image-outcomes.txt` is the
run's expected table: every check in the suite's order, F1's four
fails and LP1's (the same lack of IAM), and the summary they make.
A new block fails on `FIRST_DEPLOYMENT_CHECK_TARGET` in any file but
the documents, the suite's folder, the storage test's `emulator`
line, this test and the workflow, and there in three steps alone, an
unnamed step read as such (C-7).*
*Amended in PT-11b2: `production-mode`'s two servers' TLS settings,
leaves, key mode and owner and their file are held word for word, and
the two new steps, each with the migrations' limit, and the outage
step's last read. The stand-in rule admits PostgreSQL with those
settings alone and the ops image's one foreground run, and
`own-connection-tls.sql`, which the migration image runs, is pinned.*
*Amended in PT-11b3: `web-image`'s stand-in address and the line
naming its three TLS parameters, and `ops-image`'s refused run of an
address without them, are held, the address lines as booleans or
word for word as before, never printed.*
*Amended in PT-11b4 (ADR-0228): the policy suite's good plan holds the
tenth secret container, `database-server-ca`, and its three readers,
written by hand as the offline plan writes the other bindings; a new
block refuses a version of it in code, a fourth account, a person, a
wider role, a reader missing or under a condition, the container not
planned and its version's key missing, and holds the readers' block
in `iam.tf` and the container's line in `secrets.tf` word for word.
The fragment `ca-fourth-reader` names P6, ten in all.*
*Amended in PT-11b5 (ADR-0228): the good plan holds the CA's volume
and mount on the web service and both jobs, written by hand; a new
block refuses by P3, written and planned, a wider `default_mode` or
`items.mode`, an item's mode unset, a second item, the version unset
or `latest`, another secret, a second volume, the bucket beside it or
in its place, no volume, a `sub_path`, another directory, a second
mount and no mount, and reads no values of a reader being destroyed;
shows the schema has no field for a writable mount; and holds the
blocks in `web.tf` and `jobs.tf` word for word. No fragment is added:
a fragment can only add a resource, and a new Cloud Run resource is
refused by P1 too.*
*Amended in PT-11b6 (ADR-0229): the good plan writes and plans the
instance's server CA mode as `GOOGLE_MANAGED_CAS_CA`, by hand; a new
block refuses by P15 the mode missing, `GOOGLE_MANAGED_INTERNAL_CA`,
`CUSTOMER_MANAGED_CAS_CA`, lower case, each written alone and planned
alone, from an input, a second written block and a CA pool; finds the
mode in the pinned schema; and holds the `ip_configuration` block of
`database.tf` word for word. No fragment can change the one instance,
so none is added.*
*Amended in PT-11b6b: the good plan and the schema fixture hold the
private DNS zone and record and the twelfth API, the schema read from
the provider's source at v8.12.0 (CI's pinned schema is the check);
a new block refuses by P15 each wrong zone or record and by P7 a TTL,
and holds `dns.tf` word for word. Two fragments, `public-dns-zone`
and `second-dns-record`, each name P15, twelve in all.*
*Amended in PT-11a7 (ADR-0230): the good plan holds the check job and
its two inputs as the pinned OpenTofu planned the fixture offline; a
new block refuses the job by P1 (input off, missing, not a bool,
protected, two tasks, another name), P3 (a command, arguments, a
volume), P6, P7 (V44, V45), P11 and P14, and holds the input's
validation, `checks_image`'s and the job word for word. Under
`--real` it passes the plan removing the job, its delete alone with
the input off, and refuses that delete with the input on or not a
bool, by another provider or as a data source, and a replacement; the
ops job's delete is read as before. The earlier
blocks count a third job. No fragment is added.*
*Amended in PT-11a8: a block after it refuses `vpc_access` on the
check job by P1, written, planned or both, in both modes, and passes
the migrate and ops jobs' own; under `--real` it refuses by P12 the
input on in production or with `environment` not `staging`, the
job planned or `workloads` off, and passes it off; and it passes
`checks_image`'s zeros with the input off (no job, or the job
removed), with `workloads` off, and in production with the input off,
and refuses them with the job planned or the input not a bool, as it
does another image's zeros and the fixture's own value. No fragment
is added: a fragment can only add a resource.*

## Unit tests

Unit tests live next to their source as `*.test.ts` and run via the root
`vitest.config.ts` with `pnpm test`.

## Not present yet

End-to-end Playwright suites (Phase 3B onward, once there is a review UI worth
driving through a browser).

## Fake data in tests (PT-10b3)

*Added in PT-10b3 (ADR-0223, "Built in PT-10b3"; S12).* The policy
and preflight tests in `tests/infra/`, their fixtures, the negative
fragments and CI's fixture (`infra/tofu/ci-fixture.tfvars`) never
hold a person's address or a host of ours. Nothing in them is applied
or sent anywhere. The rest of the suite is not yet held to this rule
(`TODO.md`, "Open in PT-10b3").

- Apart from Google's names below and the names in the next two
  items, every invented host or email address uses RFC 2606's names:
  `example.com`, `example.net`, `example.org` or a host under them,
  such as `alerts@example.com`, or a host under the reserved top-level
  names `.test`, `.example`, `.invalid` and `.localhost`, such as the
  fragments' `example.invalid`.
- Any other special-use or private-use name, such as `localhost`,
  `.local`, `.internal` or `home.arpa`, appears in test data only in a
  value a test refuses, such as `alerts@vtv-stg.local` or `clamav.internal`.
- Real-plan mode's placeholders are under `.notlocalhost`, such as
  `alerts@vtv-stg.notlocalhost`. The exceptions are PT-10a14's, merged
  (ADR-0221): the placeholder host `vtv-stg.test` and its runner,
  `vtv-stg.example` and `notexample.test`, under reserved names, and
  `smtp.vtv-stg.notinvalid`, under a name no registry holds today.
  Keeping them is the CTO's call (`TODO.md`, "Open in PT-10b3").
- No invented host sits under a domain a third party could register
  today.
- Public names appear as they are, where a rule needs them: Google's
  service and host names (`*.googleapis.com`, `*-docker.pkg.dev`,
  `*.iam.gserviceaccount.com`), with an invented project, and a
  region that is invented or the owner's (`asia-northeast1`), such as
  `zz-offline1-docker.pkg.dev` and
  `vtv-web-run@offline-google-ci.iam.gserviceaccount.com`; the
  provider's registry address
  (`registry.opentofu.org/hashicorp/google`; other providers'
  addresses appear only to be refused); and public image names
  (`docker.io/...`), which appear only to be refused.
- Project ids in accounts and image paths are invented. CI's fixture
  uses `offline-google-ci`, which Google refuses as a project id
  because it holds `google`. Tests that need a second project or a
  real-plan input use other invented ids, such as `other-project` or
  `vtv-stg-test1`; none is a project of ours.
- No test holds a person's name, address or phone number, or a
  real-looking file name.

## `tests/database/*.dbtls.test.ts` (PT-11b1)

What Prisma verifies of a PostgreSQL server's certificate (ADR-0226),
pinned case by case. It is **excluded** from `pnpm test`. CI runs it
in the `database` job, which makes the certificates with
`tests/database/dbtls-certificates.sh`, starts two servers of its own
image that take TLS alone on `127.0.0.1:5433` (a certificate naming
`localhost` and 127.0.0.1) and `127.0.0.1:5434` (one naming no host),
each with role and database `dbtls` and no password, and then runs
`pnpm test:dbtls` with `DBTLS_DIR` naming the certificates' folder and
`DATABASE_URL` its own server, which has TLS off. Without either
variable the run fails: the file fails as it loads. The certificates
are made at the job's start; none is committed.

## `tests/production/scanner-outage.spec.ts` (PT-11b7)

A ClamAV outage beside the web image as built. Its two tests, tagged
`@scanner-down` and `@scanner-back`, are excluded from
`pnpm test:production` by the configuration's `grepInvert`. CI's
`production-mode` job runs each with
`pnpm test:scanner-outage --grep <tag>` (configuration
`playwright.scanner-outage.config.ts`): the first after it stops our
clamd, the second after it starts it again. Both load the signed-in
state the browser spec saves to `signed-in.json` in the job's folder,
and pass the photo's ids in `scanner-outage.json` beside it; they have
no meaning elsewhere.

## `tests/production/metadata-server.test.ts` (PT-11a4b)

Runs `production-mode`'s metadata stand-in, `metadata-server.mjs`, as
a child process at a port found free on `127.0.0.1` (the stand-in
listens on every interface, as in the job), waits for the line it logs
once it listens, and asks it with `access-token.ts`'s two functions,
as the first-deployment probe calls them: the token's facts (3,600
seconds left, scopes not answered) and the account (`vtv-web-run`);
every other path, another flavor or a `POST`, `404`; its log holds no
token and no email. It runs in `pnpm test`.
