# ADR-0213 — The runtime images carry no npm, npx or corepack

Status: Accepted (PT-10a1, 2026-12-02). The CTO's decision on a red
image scan, in the open PT-10a1 pull request. Supersedes nothing; it
adds a third fix to ADR-0180 Decision 7 and does not edit ADR-0180.
No migration, no application code.

## Context

On 2026-12-02 the `ops-image` and `migrate-image` scans failed on a
newly published critical advisory, GHSA-ghv9-86vm-4v8m: `cross-spawn`
7.0.6, fixed in 7.1.0. The flagged copy is the base image's own npm
10.9.9, at `/usr/local/lib/node_modules/npm/node_modules/cross-spawn`,
in `node:22-trixie-slim@sha256:f0960f8d…` (Node.js v22.23.5); the web
and worker images carry the same copy, from the same base (measured
below). The newest `node:22-trixie-slim` was the same digest that day,
so ADR-0180 Decision 7's refresh cannot fix it yet. Accepting it by its
location (Decision 6) waits on who may accept a critical finding,
which is still the owner's question (`TODO.md`, "Open in PT-6b").

## Decision 1 — Remove the tools from every runtime stage

The first instruction of each image's own stage (web, worker, ops,
migrate), run as root before anything else, is one `RUN` that removes
`/usr/local/lib/node_modules`, which holds npm and corepack alone, and
the `npm`, `npx` and `corepack` links in `/usr/local/bin`; then it
fails the build if `command -v` still finds any of the three or the
folder still exists. In the worker it is in the `runtime` stage, not
the `ffmpeg` stage it shares with `media-test`.

Nothing at run time uses them: the web image runs `node` through
`/usr/bin/env`, the ops and migration images run `node` directly, the
worker's default is a `/bin/sh` refusal through the base's
`docker-entrypoint.sh`, and `worker-image-check` runs FFmpeg and
`sha256sum`. No CI step runs npm, npx or corepack in a runtime image.
The build stages and `media-test` keep corepack, which pnpm needs;
none of them is shipped or scanned; `media-test` is a CI-only image.

## Decision 2 — The guard holds it

`tests/container-images.test.ts` requires that line word for word as
the second instruction of each image's own stage, once per file, with
the file's one `USER` after it and no later instruction naming npm,
npx, corepack or `/usr/local/lib`; the web and worker stages it holds
whole include it. The removal is one more layer, so `worker-image`'s
layer check sets the image's top four layers aside (the removal and
the three `COPY` lines), not three, before comparing the rest with
the media stage's.

## Decision 3 — A third fix in ADR-0180 Decision 7

A finding in the base image's own npm or corepack is fixed by
refreshing the base digest, accepted by its location (Decision 6), or
**now by its absence**: the runtime images hold neither, so a later
finding there is out of the image and is not matched. Decision 6's
exception for them now matches nothing in a runtime image: no image
has `/usr/local/lib/node_modules`. The guard's allowance for such an
entry is left as it is; an entry written now would match nothing.

Who may accept a critical finding stays open; this decision answers
only this finding, by removal, and accepts nothing.

## What was measured

Locally, on 2026-12-02, with the changes "Not measured" names:

- The base holds npm and corepack in `/usr/local/lib/node_modules`
  (18 MB) and one `cross-spawn`, npm's; the check in the removal line,
  run on the base, refuses with "npm is still reachable".
- All four images built. In each, `command -v` finds none of npm, npx
  and corepack, and `/usr/local/lib/node_modules` does not exist.
- Searching each whole image, as root, for a file named `cross-spawn`
  finds none in the ops, migration and worker images. The web image
  holds one: Next.js's own compiled copy,
  `next/dist/compiled/cross-spawn`, whose `package.json` names no
  version. Whether Syft lists it and Grype matches it was not measured
  (the scanners could not be fetched here); CI's scan shows it.
- Each image still runs as CI runs it, with no network: the ops
  image's bare run exits 2 with its usage, with no database setting 4,
  and against a port nothing listens on 3 with P1001; the migration
  image prints Prisma 5.22.0 and its schema engine and exits 0, and
  `migrate deploy` fails with P1001; the worker's default exits 2 with
  its refusal, and its layer check passes counting four layers (and
  fails counting three); the web image refuses to start with no
  settings and, with stand-ins, answers `/api/health` 200, `/login`
  200 and readiness without the token 401, as user 1000.

## Not measured

The sandbox's proxy refuses `deb.debian.org`, and build containers
reach the npm registry only through it. So the local builds used a
local copy of each Dockerfile: the base given the proxy's CA file,
proxy settings in the build and `media-test` stages only, and each
`apt-get` step replaced (the runtime's CA bundle copied from the host;
no FFmpeg). The removal line and every other runtime instruction were
unchanged. The worker's `worker-image-check` and the media suites,
which need FFmpeg, and the Grype scan, which needs `grype.anchore.io`,
were not run here; CI runs them.

## Consequences

- The base image's Yarn 1.22.22, under `/opt/yarn-v1.22.22`, stays;
  it was not flagged, and removing it is not decided.
- No one can run npm or npx inside a runtime container; nothing
  documented does.
- After the next base digest refresh, the removal is checked again
  against that base (`TODO.md`, "Open in PT-10a1").
