# ADR-0239 — The production worker's assembly

Status: Accepted (PT-14a3, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, calls C-7 and C-8, with C-3, C-4 and C-9, and
findings F17 and S3. A milestone of production readiness, part 2,
approved by the product owner on 2026-11-26. No migration; CI still
runs 13 checks. Nothing calls the assembly yet: the one-pass command
is PT-15a's. The guards for F12 and S10 are the follow-up PT-14a3b's
(Decision 4).

Builds on: ADR-0054 (Decision 7: the activation gates, and the
measured state that keeps them), ADR-0106 and ADR-0107 (the
development pipeline's assembly), ADR-0108 (Decision 2: the order work
flows), ADR-0176 (Decision 2: Debian's FFmpeg; Decision 4: the
disclosure images at `/app/assets/disclosure`; Decision 7: what part 2
adds), ADR-0237 (Decision 3: no route, no start) and ADR-0238 (the
worker's store).

## Context

The worker's runners are built in one place today, the development
pipeline's assembly, which builds all twelve steps on the test
provider and refuses production (ADR-0106, ADR-0107). Production needs
the steps that move work a route has started, on Google's store and
the image's FFmpeg, with nothing of a route, the test provider or a
process launcher built inside.

Each step's dormancy test admits the development assembly; several
admit it for every name they ban at once. Copying that to a production
file would admit more than it builds (S3). Reconciliation maintenance
has no such test at all (F12), and nothing stops another file
importing the production folder (S10); both guards come in PT-14a3b.

## Decision 1 — Eight steps, every build value given (C-7)

`assembleProductionWorker(env, deps)` in
`apps/worker/src/production/assembly.ts` builds eight steps, in
ADR-0108 Decision 2's order: reconciliation maintenance, K, L, media
validation, F, I, J and G. It builds no launch, submission, provider
output or media failure resolution, so nothing it builds reaches a
provider's route, and it imports nothing of the development pipeline
or `@app/video-providers`. It runs no step and returns them. The
production routes stay empty (C-3).

Every value its runners are built with is a dependency, with no
default: the database client, the process runner, the reconciliation
policy, a lease and a retry delay for each of media validation, J and
G, the clock and the id source. The pass size, C-10's other runner
value, is not the assembly's: PT-15a's pass gives it to each
`runOnce`. A missing dependency or work value is refused by its name
with `CONFIGURATION_ERROR` before anything is built, since a runner
would put its own default in a missing value's place. Each
value's range is its runner's own validator's. The policy and the work
values come from PT-14b2's and PT-14b3's settings; the process runner
from PT-15a's pass (C-12). PT-16b adds the defect recorder. The
composer's, the probes' and the validator's own limits, a time limit
for each process, each probe's output cap and the validator's byte
ceiling, keep their merged defaults, which C-11 records as limits that
need no question.

Its own constants are the two programs and the disclosure directory.
`PRODUCTION_COMPOSE_PROGRAM` (`/usr/bin/ffmpeg`) in
`ffmpeg-composer.ts` and `PRODUCTION_PROBE_PROGRAM`
(`/usr/bin/ffprobe`) in `ffprobe.ts` are Debian's paths in the image
(ADR-0176 Decision 2), named without the probe's own word, which the
managed-output guard refuses outside the probe's file. The composer
and both probes take them, so no `PATH` chooses a program. The
development pipeline keeps the bare names. The composer reads
`/app/assets/disclosure`, the start check's
`WORKER_DISCLOSURE_DIRECTORY` (ADR-0176 Decisions 4 and 7).

## Decision 2 — One store, built here (C-9)

The assembly calls `createWorkerStore(env)` once and gives that one
store, and its bucket, to every step that reads or writes an object.
ADR-0238 Decision 2 asked this, since each call makes a new signing
secret. The store refuses unless both `NODE_ENV` values say production
and Google's bucket alone is set, so the assembly is refused there too,
reading the ambient value through the store and never taking it in
(C-4). The store comes after the dependency checks, so a missing
dependency builds nothing.

## Decision 3 — `worker.<step>` contexts

`workerContext(step, correlationId)` in `context.ts` makes a worker's
transition context with the event type `worker.<step>`, beside the
development pipeline's `pipeline.<step>`. There is no vocabulary of
event types to add it to: `eventType` is free text in the code and in
`generation_transition_events`. `WORKER_STEPS` lists the eight steps
in order for the pass. The correlation comes from the id source.
Maintenance and G take their context per pass, from PT-15a.

## Decision 4 — Guards admit named constructors (C-8, S3)

Each step's dormancy test admits `PRODUCTION_ASSEMBLY` for the
constructors the eight steps use, each listed by name in the test, and
for nothing else: no `.runOnce(`, no process runner, no route step. A
name later added to a test's banned list is not admitted for the file.
The tests of the route steps (launch, submission, provider output,
media failure resolution, media recovery) are not touched.

The CTO's split names this milestone's seam: the reconciliation guard
(F12) and the production folder's guard (S10) go to a follow-up PR,
PT-14a3b, and `TODO.md` records it. Until it merges, as before this
PR, no guard holds which files build reconciliation maintenance or
import the production folder; the assembly's own test pins the
assembly's imports.

## Decision 5 — ADR-0054 Decision 7's measured state

ADR-0054 Decision 7 measured that nothing in production code
constructs a composition runner or a deliverable-validation runner,
among other things. This PR adds the first file built for production
that constructs both, the assembly, and nothing calls it. The
development pipeline's assembly, refused in production, has built them
since ADR-0107. This ADR does not restate the rest of that
measurement: the web app's adapters, the ops first-deployment check's
runner and the worker's store already build cloud storage clients.
The gates are unchanged and held by the start check's refusal of every
production start while no route exists (ADR-0237 Decision 3), by no
job, scheduler or trigger for the worker (C-17), and, from PT-15a, by
one pass that runs each step once.

## Considered and not done

- **The store as a dependency**, as the plan listed it. ADR-0238
  Decision 2 has the production assembly build it once.
- **The development assembly's exemption copied.** It would admit
  every name a test bans (S3).
- **The process runner built here.** C-12 builds it once in the pass,
  wrapped to the two programs.

## Consequences

- Nothing runs differently: of the production folder, `main.ts` loads
  only the start check, which refuses every production start, and no
  file calls the assembly.
- A new step in the production worker needs its own guard's admission,
  by name, in the same PR.
- `docs/architecture.md`'s worker node and row name the assembly.

## Tests

`apps/worker/src/production/assembly.test.ts`, run in `verify`: the
eight steps built on stand-ins and one store, read through a spy on
the store's factory, with no process run; the store's refusals, of a
configured or an ambient value not saying production and of an
endpoint; each dependency
and each work value missing or null, refused by name before the store
is built; each work value out of its range, refused by its own
runner's validator, which names the step and the value; the programs
the composer and both probes are given, the disclosure directory, no
process runner, and the file's imports; the eight steps' order and the
context. `ffmpeg-composer.test.ts` and `ffprobe.test.ts` pin the two
paths. The admissions are in each step's dormancy test (Decision 4).
