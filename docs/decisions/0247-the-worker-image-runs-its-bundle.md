# ADR-0247 — The worker image runs its bundle

Status: Accepted (PT-15b2, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, call C-16 with findings F6, F15 and S8, and
the CTO's amendments "PT-15b1 (C-15 reachability)" and "PT-15b2 (PR
to be opened)" of the same day and "PT-15b2 (size and calls)" of
2026-12-10. A milestone of production readiness,
part 2, approved by the product owner on 2026-11-26. No migration,
setting, number or production value; CI still runs 13 checks. The
start check still refuses every production start, so the image runs
no pass.

Builds on: ADR-0176 (the worker image), ADR-0206 Decision 1 (the ops
image's contents and entrypoint), ADR-0213 (no npm, npx or corepack at
run time), ADR-0237 (the start file and the start check), ADR-0245
(the one-pass command) and ADR-0246 (the bundle stage and its `/out`).
**Amends in part ADR-0176 Decision 5** (Decision 2 below).

## Context

ADR-0246 builds the worker's bundle in a stage of its own and leaves
the image unchanged: FFmpeg, the six disclosure images and a default
command that refuses with a sentence naming part 2. This PR puts the
bundle in the image and runs the image as the worker will run, with
no network: each run ends at the start file's arguments refusal or at
the start check, since no production route exists (ADR-0237 Decision
3).

## Decision 1 — The runtime stage

After the removal of npm, npx and corepack (ADR-0213), the runtime
stage:

1. installs `ca-certificates` and requires its bundle to be non-empty
   (`test -s`), the ops image's line word for word, for the database's
   verified TLS connection, which a production address must ask for
   (ADR-0237 Decision 1);
2. sets `NODE_ENV=production`, `SSL_CERT_FILE` and `SSL_CERT_DIR`, the
   ops image's line word for word: the start check requires both
   `NODE_ENV` values to say production (ADR-0237 Decision 4), and the
   two names are set before any client exists (`TODO.md`, "Set the
   two names for the app's own processes");
3. copies the bundle stage's `/out` to `/app` by one `COPY` line:
   `worker.mjs`, the client's one folder and its link, assembled as
   the ops image's (ADR-0246 Decision 3);
4. keeps the six images, their checksum list and the check where
   ADR-0176 Decision 4 put them;
5. runs as `1000:1000`, with `ENTRYPOINT ["node", "/app/worker.mjs"]`
   and no `CMD`.

There is no `WORKDIR`. The entrypoint, the images' directory the start
check reads (`WORKER_DISCLOSURE_DIRECTORY`) and the two programs the
pass may launch are absolute paths, and Node.js resolves
`@prisma/client` from `/app/node_modules`, beside the bundle. The
bundle imports the client at its top (ADR-0246 Decision 6), so every
run of the image loads the client's folder; none loads its engine,
since no run reaches a client.

## Decision 2 — The default and the check (amends ADR-0176 Decision 5)

The default is the bundle with no argument: the start file's
arguments refusal, one line `worker arguments refused`, exit code 2.
`pass` runs the start check, which refuses with exit code 4.
`worker-image-check` checks what it checked (only a comment
changes) and runs as the entrypoint
(`--entrypoint worker-image-check`): given as a command it would
reach the bundle as an argument and be refused (F6). The rest of
ADR-0176 Decision 5 stands: the user, the check's contents and its
mode.

## Decision 3 — What CI proves

The `worker-image` job keeps its builds, its media suites and its
scan, and every step now has a time limit, as the ops image's do. It
proves:

- **The shared stage.** The image's own top layers are the ones its
  runtime stage's `RUN` and `COPY` lines make; `ENV`, `USER` and
  `ENTRYPOINT` make none under BuildKit. The count the step leaves
  off grows by exactly the two new lines, the install and the
  bundle's copy, and its comment names every layer it leaves off.
  Every layer below them must be the media stage's.
- **The image's settings.** User `1000:1000` and `id -u` `1000`; the
  entrypoint exactly `["node","/app/worker.mjs"]`; the command
  `null`; no working directory; the environment's names exactly
  `NODE_ENV`, `NODE_VERSION`, `PATH`, `SSL_CERT_DIR`, `SSL_CERT_FILE`
  and `YARN_VERSION`.
- **`/app`, listed exactly**, as the ops job lists its own: at its
  top `assets`, `node_modules` and `worker.mjs`; under `assets` the
  checksum list and the images it names, read from the commit's list;
  the client's one folder, its link and its two peers; one engine,
  `libquery_engine-debian-openssl-3.0.x.so.node`; no TypeScript, CLI,
  migrations, `tsx`, app or dead link; every file, and the check,
  root's and none writable by others.
- **The programs, the engine and the certificates**, as user 1000:
  `/usr/bin/ffmpeg` and `/usr/bin/ffprobe` executable, the engine a
  non-empty file beside the generated client, the two names set to
  Debian's store, which holds a non-empty bundle.
- **The check**, by `--entrypoint` (Decision 2).
- **The three refusals** (Decision 4).
- **`/tmp`** (Decision 5).

Each run of the image has no network, drops every capability and
gains none. Every run of the image but the one write to `/tmp` has a
read-only root.

## Decision 4 — The three refusals (C-16, S8)

Each is run with no network, a read-only root, a fresh `/tmp`, no
capabilities and no new privileges (the options `--network none`,
`--read-only`, `--tmpfs /tmp`, `--cap-drop ALL` and
`--security-opt no-new-privileges`), must write exactly one line,
and has its contents asserted with `jq`, never by a match on part of
the line; only the absence of the file's values (refusal 3) is a text
match:

1. **No argument**: exit 2; the line, its time aside, is the
   arguments refusal and nothing else.
2. **`pass` with no settings**: exit 4; the problems are
   `ENVIRONMENT_INVALID` and `NO_PRODUCTION_ROUTE`, and the variables
   the nine settings a production start requires, in the schema's
   order (`WORKER_REQUIRED_NUMBERS`).
3. **`pass` with a complete, fake production environment**: a file
   the step writes with every name the worker's schema reads, except
   `NODE_ENV`, which the image sets, and the emulator's endpoint,
   which production refuses. Its values are of the start check's own
   tests' kind: an address on `127.0.0.1` at a port nothing listens
   on, with the three TLS parameters; a bucket name no deployment
   uses; the tests' numbers. Exit 4; the problems exactly
   `["NO_PRODUCTION_ROUTE"]`. So the six images are where the start
   check reads them, since a missing or changed one adds
   `DISCLOSURE_ASSETS_INVALID`. The line, its time aside, is the
   refusal and nothing else; its time must be a timestamp; and none
   of the file's values is in the rest of it.

The start check's own test reads the file's lines from the workflow
and runs the check's function on them, with `NODE_ENV` production: it
must refuse for want of a route alone, and the names must be the
schema's. Outside the production folder only `main.ts` may import it
(ADR-0240 Decision 2), so `tests/container-images.test.ts` holds the
lines word for word and the schema's verdict on them.

## Decision 5 — `/tmp` (F15)

`--tmpfs /tmp` proves Docker, not the image, so it stays on the three
refusals alone. The image's own `/tmp` is read by `stat` on a
read-only root, root's and mode `1777`, and written once by user 1000
on a writable root, the file then being user 1000's. ADR-0176 Decision
7 names a writable `/tmp`, where the composer writes; whether a
deployment's root is writable is the job's, which C-17 leaves to a
later row.

## What this changes in earlier ADRs

Each sentence below is read against that ADR's own "## Decision"
headings.

- **ADR-0176 Decision 1**, "with no code": the image now carries the
  worker's bundle and the client's folder, never the workspace's
  packages. The rest stands.
- **ADR-0176 Decision 5**: amended in part (Decision 2 above). Its
  `CMD`, its sentence and "It sets no `ENTRYPOINT` of its own: the
  base's `docker-entrypoint.sh` stays" are superseded.
- **ADR-0176 Decision 6**: "the base's entrypoint" and "runs
  `worker-image-check` and the default ..., the default to exit 2 with
  its sentence" are superseded by Decision 3 and Decision 4 above.
  Its proxy check gives way to the exact list of the environment's
  names, none of them a proxy's, as the ops job's does, and its print
  of the command to the check that the command is `null` (Decision
  3). The rest stands.
- **ADR-0176 Decision 7**: built but for composition's activation.
  The bundle is ADR-0246's and this ADR's, the two names and
  `ca-certificates` this ADR's, the start check ADR-0237's, the
  images' directory ADR-0239's, the guards' amendment ADR-0245's; the
  writable `/tmp` is Decision 5. Composition's activation still waits
  on counsel's answer on FFmpeg's licensing.
- **ADR-0180 Decision 6**, "in `worker-image`, which copies no app
  `node_modules`, every `npm` finding is one of them": the image now
  carries the client's folder under `/app/node_modules`, so an `npm`
  finding there can be an app package's. Like any `npm` entry, its
  accepted entry's version must be in the lockfile; the exception for
  the base's own npm and corepack still names a location under
  `/usr/local/lib/node_modules/`, which holds no app package. The rest
  stands.
- **ADR-0213 Decision 1**, "the worker's default is a `/bin/sh`
  refusal through the base's `docker-entrypoint.sh`": the image now
  runs `node` directly, as the ops and migration images do. Nothing at
  run time still runs npm, npx or corepack, so the decision stands.
- **ADR-0213 Decision 2**, "sets the image's top four layers aside
  (the removal and the three `COPY` lines), not three": superseded by
  Decision 3 above. The step sets aside the layers the runtime stage's
  `RUN` and `COPY` lines make: the removal, the install and the four
  `COPY` lines. The rest stands.
- **ADR-0246 Decision 7**, "the image's build skips the `bundle`
  stage": the image now copies from it, so its build builds the stage
  too. The step stays, so a bundle its checks refuse fails before the
  image is built.

## Considered and not done

- **`WORKDIR /app`, as the ops image has.** Nothing needs it: every
  path the worker reads or runs is absolute (the CTO's amendment).
- **`NODE_ENV` in the fake file.** The image sets it; leaving it out
  proves the image's own value reaches the start check.
- **Loading the engine in CI.** No run reaches a client: every start
  is refused first. A run that loads it waits for an accepted start
  (PT-25, behind A5 and A6), as `TODO.md` records ("No run in CI loads
  the pass's code").

## Consequences

- The image runs the worker's bundle and nothing else by default. A
  deployment that replaces the entrypoint with another command runs
  that command instead; the job's declaration is a later row's (C-17).
- The image is larger by the bundle, the client's folder and
  `ca-certificates`; CI prints its size and packages, and scans it.

## Tests

`tests/container-images.test.ts`: the worker image's instructions word
for word; its entrypoint, no `CMD` or `WORKDIR`, three names in `ENV`,
`ffmpeg` and `ca-certificates` the only packages installed, and the
ops runtime's two lines found in the ops Dockerfile; the start check's
directory and the two program constants equal to the paths the image
and the job use; the runtime takes the bundle's `/out` alone from
another stage; the `worker-image` job step by step, word for word,
its names list drawn from `WORKER_REQUIRED_NUMBERS`; the count of top
layers the shared-stage step sets aside equal to the runtime stage's
`RUN`, `COPY` and `ADD` lines, its only other lines being `ENV`, `USER`
and `ENTRYPOINT`; every run of the
image confined, one alone with a writable root and one with Docker's
`/tmp`; and the fake environment's names the schema's, which takes
it, while an environment with no settings names the nine required.
`apps/worker/src/production/start-check.test.ts`: the fake
environment, read from the workflow, refused for want of a route
alone. Two of the job's checking steps, "Check the image's user,
files, entrypoint and environment" (rewritten) and "Refuse each start
offline" (new), were run on the build machine against a stand-in for
`docker` (`docs/migration-notes.md`, PT-15b2); the others are first
run by CI.
