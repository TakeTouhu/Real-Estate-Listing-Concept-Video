# ADR-0227 — The check image and its own CI job, the thirteenth check

Status: Accepted (PT-11a5, 2026-12-08). The CTO's decisions for PT-11
of 2026-12-03, row PT-11a5, with calls C-7 (in part) and C-9, findings
S2, S11 and S13, and the CTO's amendment of 2026-12-03 that withdrew
Q4. The decisions named ADR-0226 for this row; 0226 went to PT-11b1
at merge, 0224 is held for PT-10b6, and this is the next free number,
so PT-11a7's ADR takes the next one free when it merges. A milestone
of production readiness, part 2, approved by the product owner on
2026-11-26. It writes no owner value. No migration, route or stored
value changes. CI now runs 13 checks.

Builds on: ADR-0054 Decision 7 (no scheduler, timer or paid call),
ADR-0175 (the rules every image keeps), ADR-0180 (the pinned scan),
ADR-0192 Decision 4 (one tag per image job, the scan last), ADR-0205
Decision 3 (an unminified bundle), ADR-0206 Decision 3 (the ops image's
own job), ADR-0213 (no npm at run time) and ADR-0225 (the suite).

## Context

ADR-0225 built the first-deployment suite with no entry, image or job.
At G1 it runs once as the job `vtv-checks-job`, as the web identity
(C-8), so the image it runs gets the deployed images' build and scan
floor (C-9). S2 asks that its bundle reach no origin but Google's
storage and metadata origins and hold no Prisma; S11 that the image
carry none of the names its job sets.

## Decision 1 — Contents and entrypoint

`apps/ops/checks.Dockerfile`: the build stage is the ops image's,
line for line, through the offline install; then esbuild bundles
`apps/ops/src/bin/first-deployment-checks.ts` with every dependency
inside (no `--external`), unminified. The image's own stage removes
npm, npx and corepack first, as root, sets `NODE_ENV=production`
alone, copies the bundle alone to `/app`, runs as `1000:1000`, and its
entrypoint is `["node", "/app/first-deployment-checks.mjs"]`, with no
`CMD`. It installs no package: Node.js's own roots verify Google's
origin, and `ca-certificates`, which the ops image keeps for Prisma's
engine, has no user here. Its ignore file,
`apps/ops/checks.Dockerfile.dockerignore`, holds exactly the required
lines.

## Decision 2 — The entry

`first-deployment-checks.ts` runs `FIRST_DEPLOYMENT_CHECKS` on its own
arguments and environment and sets the exit code: 0, 1, or 2 when
refused. Before the run it sends an uncaught exception and a rejection
nothing awaits to `strayFailure` (`runner.ts`): the one crash line of
ADR-0225 Decision 4, then exit 1 at once, so Node.js never prints a
stack. No `package.json` script names it; the image is its one runner.

## Decision 3 — Its own job (C-9, S13)

`checks-image` builds the image and, with no network, a read-only
root, no capability and `no-new-privileges`, checks: user `1000:1000`
and `id -u` 1000; the entrypoint literal; `Cmd` null; the environment
names exactly `NODE_ENV NODE_VERSION PATH YARN_VERSION`, none of them
`FIRST_DEPLOYMENT_CHECK_TARGET`, `GOOGLE_CLOUD_STORAGE_*` or
`NODE_EXTRA_CA_CERTS` (S11); `/app` holding the bundle alone, root's,
mode 644, in a folder of mode 755; and `/tmp` root's, mode 1777, the
base image's, where WF1 makes its folder. It then prints what the
image holds and runs ADR-0180's three scan steps word for word, last.
Its limit is 30 minutes, as every image job's (ADR-0206 Decision 3),
and every step has its own. It is a job of its own for ADR-0192
Decision 4's reason. Nothing is pushed.

## Decision 4 — The bundle's origins (S2)

The job copies the bundle out with `cat` and prints every
`http(s)://` origin it names. Of Google's domains (`googleapis.com`,
`google.com`, `google.internal`, `googleusercontent.com`) it requires
exactly five names: `storage.googleapis.com`,
`metadata.google.internal`, `www.googleapis.com` written only as the
scopes' prefix `https://www.googleapis.com/auth/` (TK2's words), and
`googleapis.com` and `.googleapis.com`, the settings' rule that
refuses Google's API domain. No `secretmanager`, `@prisma/`,
`PrismaClient`, `libquery_engine` or `schema-engine` may appear. The
other origins (schema ids, documentation links in comments, one
setting's default) are printed, not asserted: the token goes only to
the adapter's constant origin, so G1 reads the printed list (the CTO's
call of 2026-12-08, "Open in PT-11a5").

## Decision 5 — Each unsafe start refused offline

Each run has `--network none` and every name but the one refused, so
its line names one reason, and a gate that opened would reach
nothing. The whole log must be that one line, with exit 2:

| Run | Given | Line |
|---|---|---|
| off | nothing | `{"refused":["off"]}` |
| ci | `google`, all names, `CI=true` | `{"refused":["ci"]}` |
| job | `google`, no `CLOUD_RUN_JOB` | `{"refused":["not-check-job"]}` |
| emulator | endpoint `http://192.0.2.1:4443` | `{"refused":["emulator-endpoint"]}` |
| argument | `google`, all names, `--go` | `{"refused":["argument"]}` |
| options | `google`, all names, `NODE_OPTIONS` | `{"refused":["trust-widening"]}` |

The bucket is a stand-in, `vtavision-ci`, and `CLOUD_RUN_EXECUTION`
is `ci-run`. These runs are the refusal runs C-7's name guard
(PT-11a6) is to allow. Decision 3's S11 step and the test's pins name
`FIRST_DEPLOYMENT_CHECK_TARGET` too; C-7 lists neither, and PT-11a6's
guard is to allow both by name (the CTO's call of 2026-12-08, "Open in
PT-11a5").

## What was run

The job's four checking steps ran on the build machine, each exit 0,
on the image's own stage built with the Dockerfile's bundle; the build
stage and the scan first run whole in CI (`docs/migration-notes.md`).
`tests/container-images.test.ts` pins the ignore file line for line,
the Dockerfile's build stage as the ops image's through the offline
install, the bundle command and the final stage's `ENTRYPOINT`, `CMD`,
`ENV`, `COPY` and `RUN`, and the job's steps by their commands, the
three scan steps word for word; `runner.test.ts` runs the entry.

## Consequences

- A pull request shows 13 checks. The self-merge rule counts 13 from
  this merge (the CTO's amendment of 2026-12-03).
- The image is built and scanned in CI alone; the release and
  bootstrap steps that build it for G1 are PT-11a9's (C-17).

## Risks

- The bundle carries all of `@app/shared`'s settings schema, one
  default origin included; a new origin outside Google's domains is
  printed, not refused.
- The gate stops accidents, not intent (ADR-0225 Decision 2).
