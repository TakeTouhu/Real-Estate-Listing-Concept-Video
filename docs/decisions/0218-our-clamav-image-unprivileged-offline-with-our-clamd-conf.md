# ADR-0218 — Our ClamAV image: the CI pin, our clamd.conf, unprivileged and offline

Status: Accepted (PT-10a8, 2026-12-02). V31 and V32 are the owner's
answers to PT-10 Q8, and the new check's 30-minute limit the owner's
answer to Q1 (2026-12-02 08:48Z, every PT-10 question as recommended);
the image's shape, the settings that are not time values and the step
limits are the CTO's (C-12, plan section 8.2). A milestone of
production readiness, part 2, approved by the product owner on
2026-11-26 (row PT-10; the PT-10 split's eighth PR). No migration, no
application code. ADR-0163 and ADR-0175 are not edited. The PT-10
decisions call this record 0217; ADR numbers move up by one at merge.
PT-10a9 adds a "Built in PT-10a9" section here.

## Context

ADR-0163 Decision 6 says what a deployment's clamd needs: loopback or
a private network, scan limits never below the 1.5.5 defaults,
`AlertBrokenMedia` off. CI runs the official image with its own
configuration. Cloud Run has no configuration map, so the CTO chose a
small image of our own, the web service's sidecar (plan C6, C7). The
critique found that our `clamd.conf` must keep the socket the image's
entrypoint waits for, or the container exits (F3), and that the
image's init runs as root (S9). C-12: if the pinned digest differs
from what was read upstream, or its time values differ from the
owner's, this milestone stops.

## Decision 1 — What the pinned digest ships, read on the digest

Read on 2026-12-02 by pulling `clamav/clamav:1.5.5@sha256:64e30c0b…
9614` (CI's pin, the index's SHA-256 checked) and running it with no
network:

- Alpine 3.24.4, ClamAV 1.5.5, signatures `daily` 28191 of
  2026-11-22, `main` 63, `bytecode` 339; entrypoint `/init`, no
  `USER`, and a `HEALTHCHECK` running `clamdcheck.sh`.
- The user `clamav` is uid **100**, its group `clamav` gid **101**.
- `/init-unprivileged` exists. It waits for `/tmp/clamd.sock` alone,
  a second at a time, and exits 1 once its count passes
  `CLAMD_STARTUP_TIMEOUT` (1800 by default); it starts freshclam's
  daemon unless `CLAMAV_NO_FRESHCLAMD=true`, fetches signatures first
  only when `main.cvd` is missing, and then waits for ever. The root
  entrypoint `/init` also accepts `/run/clamav/clamd.sock`, as the
  PT-10 decisions read upstream.
- The shipped `clamd.conf` sets `LogFile`, `LogTime`, `LocalSocket
  /tmp/clamd.sock`, `TCPSocket 3310` and `User clamav`, and no time
  value. `clamconf` and clamd's start log read `ReadTimeout` 120,
  `CommandReadTimeout` 30, `SendBufTimeout` 500, `IdleTimeout` 30,
  `SelfCheck` 600 and a global time limit of 120000 ms: ClamAV's
  defaults, equal to V31.

Nothing differs, so C-12's stop condition is not met. CI asserts the
user and group, the socket wait and the timeout variable again on
every run (Decision 6), so a re-pin that changes one fails.

## Decision 2 — The image

`infra/clamav/Dockerfile` has five instructions and no `RUN`, `ARG` or
`ADD`: `FROM` CI's pin, the very image `production-mode` names as
`CLAMAV_IMAGE` and the `storage` job runs; `COPY` of our `clamd.conf`
over the image's, root's and read-only to others; `ENV
CLAMAV_NO_FRESHCLAMD=true CLAMAV_NO_MILTERD=true
CLAMD_STARTUP_TIMEOUT=180`; `USER 100:101`; and `ENTRYPOINT
["/init-unprivileged"]`, so the init, clamd and everything else run as
the clamav user (S9). Its ignore file sends our `clamd.conf` alone: `*`,
then `!infra/clamav/clamd.conf`, narrower than the app images' list. It
is the first image not built on the Node.js base, so it stays out of the
guard's `DOCKERFILES` (F8) and has a guard block of its own holding all
five instructions and the ignore file word for word. The base image's
`HEALTHCHECK` is inherited: `clamdcheck.sh` with a 360-second start
period, as read on the digest. It is the base image's value, not ours
and not the owner's; CI asserts it (Decision 6), so a re-pin that
changes it fails. Cloud Run does not run it (inferred), and the
sidecar's startup probe is V5's (PT-10a10).

## Decision 3 — Our clamd.conf

Every setting is written, so the image's file, with its `User` and
`LogFile` lines, is replaced whole: clamd runs as uid 100 with no `User`
line, and logs to its output, which Cloud Logging keeps. `Foreground
yes`; `LocalSocket /tmp/clamd.sock`, the socket the entrypoint waits for
(F3); `TCPSocket 3310` and `TCPAddr 127.0.0.1`, loopback alone.
`StreamMaxLength 100M`, `MaxFileSize 100M`, `MaxScanSize 400M`, ADR-0163
Decision 6's floors. `AlertExceedsMax yes`: a whole stream past
`StreamMaxLength`, or content clamd reports as past a limit
(`Heuristics.Limits.Exceeded`), is mapped to `SCAN_FAILED`
(`clamav-scanner.ts`), so it fails closed as a scan failure, which may
be retried (Q8; F15). clamd's `OK` still does not prove that it read
embedded content past a limit (ADR-0163 Context); a provider only ever
gets sharp's re-encode (ADR-0163 Decision 6). `AlertBrokenMedia no`;
`ScanImageFuzzyHash yes`, `MaxThreads 10`, `MaxQueue 100` and
`MaxConnectionQueueLength 200`, ClamAV's defaults. The time values are
Decision 4's.

## Decision 4 — The owner's answers to PT-10 Q8

The owner answered PT-10 Q8 on 2026-12-02 at 08:48Z, with every PT-10
question, as recommended: no automatic signature download; clamd's
own time values, ClamAV's defaults; a startup wait of 180 s. Each
value below is an entry of `infra/approved-values.json` citing its
line:

- **V31** `ReadTimeout`: **120** seconds.
- **V31** `CommandReadTimeout`: **30** seconds.
- **V31** `SendBufTimeout`: **500** milliseconds.
- **V31** `IdleTimeout`: **30** seconds.
- **V31** `MaxScanTime`: **120000** milliseconds.
- **V31** `SelfCheck`: **600** seconds.
- **V31** the image's `CLAMD_STARTUP_TIMEOUT`: **180** seconds.
- **V32** the image's `CLAMAV_NO_FRESHCLAMD`: **true**, no download.

The six clamd values are ClamAV's defaults, read on the digest
(Decision 1). 180 s equals the window of the sidecar's startup probe
(V5). Signatures are as fresh as the pinned digest: the CTO re-pins
it weekly and at once on a ClamAV security release (Q8; applying,
TODO). `BytecodeTimeout` (10000 ms) and the on-access values, unused,
are not on the plan's V31: left unwritten at ClamAV's defaults.

## Decision 5 — P7 reads the files; P9's file half

ADR-0214 Decision 8 refused a `file:` address until this milestone. An
entry's address may now be `file:infra/clamav/clamd.conf` or
`file:infra/clamav/Dockerfile`, its path the setting's key, its kind
`value`; it is cited as any other. P7 refuses such an entry not among
the engine's owner's settings of that file, not written there, or
written otherwise, an owner's setting written with no entry, and one
neither written nor listed, so ClamAV's default cannot stand in for the
owner's value unseen. The new rule P9, its file half, refuses a file it
cannot read, a setting neither the owner's nor listed, one written
twice, a listed setting not written as listed (so `TCPAddr 0.0.0.0`,
`MaxFileSize 25M`, `AlertBrokenMedia yes`, a `User` or `LogFile` line),
and an image whose `CLAMAV_NO_FRESHCLAMD` is not `true`. Its plan half,
the sidecar, is PT-10a10's.

## Decision 6 — The twelfth check, `clamav-image`

A new image job, in the guard's `IMAGE_JOBS`: it builds the image and,
with no network, checks the user `100:101` against the image's `clamav`
user and group, the entrypoint, the environment, the inherited health
check, the entrypoint's socket wait and timeout variable, our
`clamd.conf` byte for byte, and each of its lines as `clamconf` reads
it. It runs clamd with `--network none`, a read-only root with `/tmp` in
memory (its socket and scans go there), no capability and
`no-new-privileges`, waits for the entrypoint's "socket found", then
proves the wait read 180, no freshclam started, clamd still runs with
every id 100 or 101 and no process is root's, only loopback exists, and
on `127.0.0.1:3310` EICAR, built at run time from two halves, is found
and 30 MiB of random bytes pass as `OK`. SBOM and Grype run as in the
other image jobs. The guard holds each of its steps whole.

**Time limits (PT-10 Q1, 2026-12-02 08:48Z):** the job at most 30
minutes, the owner's answer, with the CTO's step limits inside it: 5
(checkout), 10 (build), 3 (checks), 8 (run and scan), 2 (print), 5
(SBOM), 8 (database), 3 (scan) and 2 (stop). The run step tries 200
times a second apart, past the entrypoint's own 180-second wait. CI
limits are not on the owner's list, as for every job (plan 7.2).

## Measured

On 2026-12-02, with Docker on the build machine, the image was built and
each functional step of the job run as written: the checks passed, clamd
answered in 13 s, the scans gave `stream: Eicar-Test-Signature FOUND`
and `stream: OK`, and clamd warned that its signatures were older than 7
days. The same steps passed again with clamd's root read-only and `/tmp`
in memory, and with the health check asserted. A built image's
`clamconf` output was compared against a list with one line changed
(`MaxFileSize`, `AlertBrokenMedia`, `TCPAddr` or `ReadTimeout`), and the
comparison failed; a change to the repository's `clamd.conf` itself is
refused by P9 and P7, not by this step. The image is 405,586,497 bytes.
Syft and Grype could not be run here (the build machine cannot reach the
scanners' registry); CI runs them.

## Not decided here

- Whether V31 grows to `BytecodeTimeout` (TODO).
- `production-mode` on this image: PT-10a9.
- The sidecar, its probe and its memory: PT-10a10 (V5, V6, Q12).

## Risks

- Grype may report a fixable critical finding in the Alpine or
  ClamAV packages; the accepted-finding format holds `deb`, `npm` and
  `binary` packages only, so an `apk` finding fails the check until
  the image is re-pinned or the CTO changes that format.
- Signatures age between re-pins; the weekly re-pin is a person's
  step, not a timer.

## Built in PT-10a9

*Appended in PT-10a9, 2026-12-02 (the PT-10 split's ninth PR; the
CTO's call C-13, finding F7). No new ADR: the next free number stays
0219. The text above is not edited; where Decision 2 says
`production-mode` names CI's pin as `CLAMAV_IMAGE`, that held until
this PR. No owner value and no new time value is added.*

**Decision 7 — `production-mode` runs our image in the web
container's network namespace.** The job builds
`infra/clamav/Dockerfile` with the very command of the `clamav-image`
job, within that step's 10 minutes, and pushes it nowhere. The
official image's stand-in, at its own address
(`clamav.rd11.test`), and the job's `CLAMAV_IMAGE` are gone. The web
app's `web.env` sets `CLAMAV_HOST=127.0.0.1` and `CLAMAV_PORT=3310`,
as the sidecar's web container will (plan 8.3), and no other ClamAV
name. clamd runs with `--network container:web`, so it shares the web
container's network and listens where the web app scans: our
`clamd.conf` binds `127.0.0.1` alone. Its other flags are the
`clamav-image` job's: a read-only root, `/tmp` in memory, no
capability and `no-new-privileges`; it runs as the image's own
`USER 100:101`, which the step checks as that job does.

clamd joins the web container, not the other way round, so the web
container keeps every flag it had, word for word: the internal
network alone, a read-only root, no capability and
`no-new-privileges`, and the name `web` by which the front reaches it.
A container started with `--network container:` takes no network,
address or alias of its own; the web app on clamd's namespace would
lose its name, and clamd would hold the internal network's address.

So clamd starts once the web app answers, the reverse of Cloud Run,
where the web container waits on the sidecar (V5): a container can
join only a namespace that exists. No upload meets a clamd not yet
started: the step waits for the entrypoint's "socket found" before
any later step, and readiness does not ask clamd (proposal default
6). The step's limits are the `clamav-image` job's run step's
(Decision 6): 8 minutes, and at most 200 tries a second apart, past
the entrypoint's 180-second wait (V31). The stand-in's 90 tries leave
with it. The job keeps its 60 minutes.

The step then proves that freshclam did not start, that clamd runs as
uid 100 and gid 101 with every process `clamav:clamav`, with the
`clamav-image` job's three lines, and that its network namespace is
the web container's. The next step proves, from inside the web
container, that clamd answers `PONG` on `127.0.0.1:3310` and that
port 3310 is refused on the web container's own address. The browser
spec, unchanged, then uploads three photos to `ready` and has a JPEG
with the EICAR file in a ZIP behind it quarantined: through our
clamd. The browser step then requires clamd's own log to hold
`Eicar-Test-Signature FOUND` for a stream from `127.0.0.1`. The stop
step prints clamd's log and removes clamd before the web container.

The `storage` job keeps the official image, at CI's pin, as the
service its ClamAV suite (`pnpm run test:clamav`) scans with; nothing
of it changes. Its `image:` line is now the one place the workflow
names the pin, and our Dockerfile's `FROM` must equal it.

**Decision 8 — The three stand-in guard rules, rewritten (F7).** In
`tests/container-images.test.ts`:

- *The pins.* `production-mode` names `PG_IMAGE`, `GCS_IMAGE`,
  `MAILPIT_IMAGE` and `NODE_IMAGE`, and no `CLAMAV_IMAGE`; the two
  stand-ins the `storage` job runs are its very pins. The ClamAV
  image's block reads CI's pin from the `storage` job's one `clamav:`
  service, and requires it pinned and equal to the `FROM` line.
- *The builds.* The job builds four images in order, our ClamAV
  image last, each held to the one build command; four tags.
- *The runs.* The stand-in's run is gone; clamd's is held word for
  word, after the front's, with `--tmpfs` a known option and
  `vtavision-clamav:ci` an image built here.

A new test in the ClamAV image's block holds the start step whole,
its wait lines equal to the `clamav-image` job's, its limit 8, its
place between the web app's start and the checks, the two ClamAV
lines of `web.env` as the only lines of the job naming a ClamAV
setting, the two port checks whole, the browser step's clamd log
check, and clamd's log in the stop step.

**Measured in PT-10a9.** On 2026-12-02, with Docker on the build
machine, every `run:` step of `production-mode` from "Build the
ClamAV image" to "Stop the stand-ins" was run in order, as written in
`ci.yml`, and each exited 0: clamd answered in the web container's
namespace, port 3310 was refused on the web container's own address,
the browser spec passed, and clamd's log shows the EICAR upload
scanned from `127.0.0.1` and found. Not run as in CI: the web,
migration and ops images were the ones built here from commit
`786de214`, whose application code is this commit's (their
Dockerfiles since only remove npm at run time); the three stand-ins
were pulled by the same digests from `mirror.gcr.io`, since Docker
Hub refused; Chromium was the installed build under Playwright's
expected name; the actions, the dependency and Chromium installs and
the three application image builds were not run. Separately, with a
Node.js container in the web container's place and flags, an
`INSTREAM` scan from it on `127.0.0.1:3310` found EICAR and passed 1
MiB, and clamd saw that container's interfaces and listened on
`127.0.0.1:3310` alone.

After review, the start step gained the `clamav-image` job's gid and
process lines and the browser step its clamd log check. The same
steps were then run three more times. Once, the start step exited 1
with no message saying which of its checks failed; that run's log was
overwritten, so the check is not known. Neither of the two later
runs, each exiting 0 in every step, nor five runs of that step alone
repeated it.
