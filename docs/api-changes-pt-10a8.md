# API Changes — PT-10a8

Our ClamAV image: the pinned digest, our `clamd.conf`, run unprivileged
with no network; the twelfth check, `clamav-image` (ADR-0218).
Production readiness, part 2. **No API change**: no route, request,
response, stored value, setting, permission or migration changes, and
no application code. What changes is a new image, CI and the policy
engine. Nothing is applied, deployed or pushed. The repository keeps
no OpenAPI file; this summary is the change record.

## The image

- `infra/clamav/Dockerfile`: `FROM` CI's ClamAV pin,
  `clamav/clamav:1.5.5@sha256:64e30c0b…9614`; our `clamd.conf` copied
  over the image's; `ENV CLAMAV_NO_FRESHCLAMD=true
  CLAMAV_NO_MILTERD=true CLAMD_STARTUP_TIMEOUT=180`; `USER 100:101`,
  the pinned image's `clamav` user and group; `ENTRYPOINT
  ["/init-unprivileged"]`. No `RUN`.
- `infra/clamav/Dockerfile.dockerignore`: `*`, then
  `!infra/clamav/clamd.conf`, so the build context holds that file
  alone.
- `infra/clamav/clamd.conf`: `Foreground yes`, `LocalSocket
  /tmp/clamd.sock`, `TCPSocket 3310`, `TCPAddr 127.0.0.1`, the size
  limits 100M, 100M and 400M, `AlertExceedsMax yes`, `AlertBrokenMedia
  no`, `ScanImageFuzzyHash yes`, `MaxThreads 10`, `MaxQueue 100`,
  `MaxConnectionQueueLength 200`, and the six time values of V31. No
  `User` and no `LogFile` line. A file too large to scan fully fails
  closed as a scan failure, which may be retried.

Build it from the repository root: `docker buildx build --platform
linux/amd64 -f infra/clamav/Dockerfile .`. Nothing runs it outside CI
yet: `production-mode` moves to it in PT-10a9, the web service's
sidecar is PT-10a10's.

## The owner's list

`infra/approved-values.json` holds the owner's answers to PT-10 Q8,
citing ADR-0218 Decision 4: V31's six `clamd.conf` values
(`ReadTimeout` 120, `CommandReadTimeout` 30, `SendBufTimeout` 500,
`IdleTimeout` 30, `MaxScanTime` 120000, `SelfCheck` 600) and the
image's `CLAMD_STARTUP_TIMEOUT` 180, and V32's `CLAMAV_NO_FRESHCLAMD`
`true`. An entry's address may now be `file:infra/clamav/clamd.conf`
or `file:infra/clamav/Dockerfile`, its path the setting's key, its kind
`value`.

## The engine

`node infra/policy/check-plan.ts <plan.json> <schema.json>` now also
reads those two files. As **P7**, it refuses a file entry on a setting
that is not the owner's, one not written or written otherwise, an
owner's setting written with no entry, and one neither written nor
listed. As **P9**, its file half, it refuses a file it cannot read, a
setting neither the owner's nor listed (a `User` or `LogFile` line among
them), one written twice, a listed setting written otherwise (`TCPAddr
0.0.0.0`, `MaxFileSize 25M`, `AlertBrokenMedia yes`), and an image whose
`CLAMAV_NO_FRESHCLAMD` is not `true`. It prints `Policies passed: P1,
P2, P5, P6, P7, P9, P12, P13, P15, P16.`

## The CI job

`clamav-image`, the twelfth check: it builds the image, checks its user,
entrypoint, environment, inherited health check, the entrypoint's socket
wait and `clamd.conf` as `clamconf` reads it, runs clamd with `--network
none` and a read-only root with `/tmp` in memory, and proves it
unprivileged, still running after the wait and without freshclam, finds
EICAR and passes a 30 MiB file on `127.0.0.1:3310`, then writes the SBOM
and scans it with Grype, as the other image jobs. Its 30-minute limit is
the owner's answer to PT-10 Q1 (2026-12-02 08:48Z); the step limits, 2
to 10 minutes each, are the CTO's values inside it.

## Tests

- `tests/container-images.test.ts`: `clamav-image` is in
  `IMAGE_JOBS`; the ClamAV Dockerfile stays out of `DOCKERFILES` and
  has its own block: its five instructions, its `FROM` equal to CI's
  `CLAMAV_IMAGE`, its ignore file, the job's step limits, every run
  and exec, and its two proof steps word for word.
- `tests/infra/policy.test.ts`: the list holds V31 and V32; each P9
  case and each file case of P7 is refused.
