# API Changes — PT-11a5

The check image and its CI job (ADR-0227). Production readiness, part
2. **No HTTP API change**: no route, request, response, stored value,
audit entry, application permission or migration changes. The
repository keeps no OpenAPI file; this summary is the change record.

New files:

- `apps/ops/checks.Dockerfile` and its ignore file: the image
  `node /app/first-deployment-checks.mjs`, `NODE_ENV=production`
  alone, user `1000:1000`, no default arguments, no package added, no
  Prisma.
- `apps/ops/src/bin/first-deployment-checks.ts`: the entry. It runs
  `FIRST_DEPLOYMENT_CHECKS` on its own arguments and environment and
  exits 0, 1, or 2 when refused; an uncaught exception or a stray
  rejection prints `{"error":"<code>"}` on standard error and exits 1.

Package interfaces:

- `apps/ops/src/first-deployment/runner.ts` gains
  `strayFailure(stderr, exit)`, the handler the entry gives
  `uncaughtException` and `unhandledRejection`. Nothing else in the
  folder changes; `runner.ts` stays the one production file that names
  the probe's subpath.

CI: a new job, `checks-image`, the 13th check, 30 minutes. It builds
the image, checks its user, entrypoint, environment names and files,
reads the bundle's origins, runs six refused starts with no network,
prints what the image holds, then writes its SBOM and scans it.
Nothing is pushed. `tests/container-images.test.ts` lists the
Dockerfile and the job, and holds the new steps word for word. No
`CHANGELOG.md` entry, as for the other PT milestones. CI now runs 13
checks.
