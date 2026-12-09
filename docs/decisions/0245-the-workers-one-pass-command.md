# ADR-0245 — The worker's one-pass command

Status: Accepted (PT-15a, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, calls C-2, C-5, C-7, C-8, C-12, C-13, C-14 and
C-23 with findings F7, S1, S3 and S9, and the CTO's amendments for
PT-14a2, PT-16b and PT-15a of the same day. A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26. No
migration, setting, number or production value; CI still runs 13
checks. The start check still refuses every production start, so
nothing runs in production.

Builds on: ADR-0108 (the development pipeline command and its counts),
ADR-0176 Decision 7 (part 2 amends the guards for a production FFmpeg
launch), ADR-0237 (the start file and the start check; Decision 3: no
route, no start), ADR-0239 (the production assembly), ADR-0240 (the
folder guard), ADR-0241 and ADR-0242 (the pass size, the policy and
the six work values) and ADR-0244 (the defect recorder).

Supersedes in part: ADR-0244 Decision 4's "the repository's static
test now names the development assembly as its one builder"; the
production pass is the second, named in that test. ADR-0239 Decision
4's "the tests of the route steps ... are not touched", for media
recovery's guard alone, which now admits the pass for `.runOnce(`
(Decision 5).

## Context

`main.ts pass` ran the start check and, on a start it accepts, ended
with nothing run and exit code 0 (TODO "An accepted start ends with
nothing run"). The production assembly builds the eight
provider-neutral steps and runs none; nothing gave it a process runner
or a defect recorder. PT-15a adds the pass that runs them once.

## Decision 1 — One pass, then the end (C-12, S9)

`runWorkerPass` (`apps/worker/src/production/pass.ts`) walks
`WORKER_STEPS`, the literal list of the eight steps in the order work
flows, once, and calls each step's `runOnce` once with the pass size
(`WORKER_PASS_ITEMS`, ADR-0241). Maintenance and the final validation
each get a `worker.<step>` context with a new correlation id. A later
step takes rows an earlier one just moved, as a development cycle does
(ADR-0108 Decision 2). It never runs a second round, asks again,
waits or starts itself: the next pass is whatever runs the command
again, which the job's declaration decides, behind A5. An item a step
could not handle is counted and left to its lease or retry delay; the
composition plan, composition and the final validation record their
defects (ADR-0244). A step that throws stops the pass there, and no
later step runs.

## Decision 2 — One line, then the exit code (C-5, F7)

A pass that ends writes `worker pass finished` at the `INFO` level
with `counts`, each step's rows moved and items not handled, and sets
exit code 0, whether or not an item failed. A pass a step stopped
writes `worker pass stopped` at the `ERROR` level with `step`, `code`
(an `AppError`'s code, or `null` for any other error) and the counts
of the steps before it, and sets exit code 3. A pass that throws
while it is built writes the same line with `step` `null` and empty
counts. Nothing else of an error is kept: no message, stack or value.
The counts are the development command's (ADR-0108 Decision 4), from
the same tables. The lines use the logger `main.ts` makes before the
environment is read, so `LOG_LEVEL` does not apply to them (TODO "Open
in PT-15a"). The database client is closed in `finally`, and a
failure to close it is swallowed.

## Decision 3 — Loaded after an accepted start, built by nothing else (C-2, S1)

`main.ts` imports the start check, its loader and the logger
statically, and loads `./production/pass` with one `import()` only
after `checkWorkerStart` returns an accepted start. A refused start
loads no pass and builds no client, process runner, assembly or store;
a test proves it with spies on all five. If the pass cannot be
loaded, `main.ts` writes `worker start refused` and sets exit code 4,
as for a check that throws; so does anything that escapes the loaded
pass, which can only be its own error line throwing, since
`runProductionPass` catches every other throw. No production route
exists (ADR-0237 Decision 3), so no production start reaches the
pass; tests reach it through their own fakes.

## Decision 4 — What the pass builds (C-7, C-12, S3)

`runProductionPass` takes the accepted start and builds:

- the database client, `getPrismaClient()`, which reads the
  `DATABASE_URL` the check accepted;
- the process runner, `createDefaultProcessRunner()`, once, wrapped by
  `twoProgramRunner` so that any program but `/usr/bin/ffmpeg` and
  `/usr/bin/ffprobe` (the composer's and the probe's exported
  constants) is answered `LAUNCH_FAILED` and never launched, and given
  to the assembly alone;
- the defect recorder, `createWorkDefectRepository(prisma)`, given to
  the assembly, which gives it to I, J and G (ADR-0244);
- the assembly, with the start's policy and six work values, the
  clock `Date.now` and ids from `randomId`.

## Decision 5 — The guards name the pass for its calls (C-8, C-14)

No guard is exempted as a whole; each admits `pass.ts` by name for
the calls named below only:

| Guard | Admits `pass.ts` for |
|---|---|
| `managed-output/dormancy.test.ts` | `createDefaultProcessRunner(` |
| `media-validation-lifecycle/dormancy.test.ts` | `.runOnce(`, `createDefaultProcessRunner(` |
| `scene-delivery/dormancy.test.ts` | `.runOnce(` |
| `deliverable-composition-execution/dormancy.test.ts` | `.runOnce(` |
| `media-recovery/dormancy.test.ts` | `.runOnce(` |
| `work-defect-repository.test.ts` | `createWorkDefectRepository` |

Media validation's guard bans the process runner's builder in any
production file too, so it admits the pass for it as the managed-output
guard does. Media recovery's guard bans any production `.runOnce(`, a
caller of any runner, so it admits the pass as it admits the
development command; its recovery calls stay banned everywhere, and
the assembly builds no recovery. This departs from C-8's "the five
route steps' guards are not touched" and from ADR-0239 Decision 4,
which leaves the route steps' tests untouched: without it no
production file can call a runner, so C-12 cannot be built. The CTO
accepted it on 2026-12-09: C-8 names the pass's `.runOnce(` itself,
and no route step's own call is admitted (TODO "Open in PT-15a").
The other guards of the eight steps ban no `.runOnce(` caller. The
reconciliation guard needs nothing: the pass names no builder.

The folder guard (ADR-0240) lists `pass.ts` and `pass.test.ts`, and
over the folder's code, comments removed, refuses `while`, `do {`,
`for (;;`, `setImmediate`, `nextTick`, `queueMicrotask`,
`beforeExit`, `child_process`, `worker_threads`, `cluster` and a
Cloud Run run or execution address (`run.googleapis.com`,
`/executions`, `:run`, `/jobs/`); it refuses them in
`apps/worker/src/tally.ts` too, which the pass imports from outside
the folder. It requires `.runOnce(` eight times, in `pass.ts` alone,
one `for` there, over `WORKER_STEPS`, `createDefaultProcessRunner(`
once, wrapped and given as `processes`, and no call of the pass from
its own walk. The timer guard is unchanged.

## Decision 6 — The count tables are shared (the row's seam)

The tables that count each step's report move from the development
command to `apps/worker/src/tally.ts`, unchanged, typed from the
domain's report types, since the production folder may not import the
development assembly. The command imports them and behaves as before.
This was the PR's first commit.

## Decision 7 — No signal handler, no Cloud Run names (C-13, C-23)

The pass handles no signal. A job's task timeout ends the process;
claims are leases and settlements are compare-and-swap, so a killed
pass is taken over after its lease. The worker reports neither
`CLOUD_RUN_JOB` nor `CLOUD_RUN_EXECUTION`: Cloud Logging labels a
job's lines with its execution, task and attempt.

## The sequence

```mermaid
sequenceDiagram
  participant Job as Whatever runs the command (none yet)
  participant Main as main.ts
  participant Check as start check
  participant Pass as production/pass.ts
  participant Asm as production assembly
  participant Steps as eight steps
  participant DB as PostgreSQL
  Job->>Main: node … pass
  Main->>Check: checkWorkerStart
  alt refused (every production start today)
    Check-->>Main: one line, exit code 4
    Note over Main: no pass loaded, nothing built
  else accepted (no route exists yet)
    Check-->>Main: env, policy, pass size, work values
    Main->>Pass: import(), runProductionPass
    Pass->>Pass: client, two-program runner, recorder
    Pass->>Asm: assembleProductionWorker
    loop WORKER_STEPS, once each
      Pass->>Steps: runOnce(pass size)
      Steps->>DB: claim, move, settle, record defects
    end
    Pass->>DB: disconnect (finally)
    Pass-->>Main: finished: exit 0, or stopped: exit 3
  end
```

The loop in the diagram is the one walk over the fixed list of eight;
nothing repeats it.

## Considered and not done

- **Running until quiet, as the development command does.** A loop
  inside a run, with a new bound; the next pass is the job's.
- **Exit code 1 when an item failed, as the development command
  does.** C-5's codes are 0, 2, 3 and 4; a failed item is left to its
  lease or delay and does not stop the pass.
- **Moving the steps' sums too.** Only the tables moved, so the
  development command is unchanged; the six sums it writes inline for
  steps that report counts are written again in the pass.
- **A signal handler, or reporting the job's names.** C-13, C-23.

## Consequences

- `main.ts pass` on an accepted start runs one pass. No production
  start is accepted until PT-25 adds a route, behind A5 and A6.
- The production assembly is given a process runner and a recorder,
  and the repository has a second builder.
- The job that runs the command, its account, role, environment and
  values, is the job-declaration row's (TODO "Open in PT-15a").

## Tests

`apps/worker/src/production/pass.test.ts`: each `runOnce` once, in
order, with the pass size and the two contexts, then the end, with
the counts; a throw at each of the eight steps stops there with the
code alone; a non-`AppError` keeps no code; the two programs launched
and any other answered `LAUNCH_FAILED`; the runner built once,
wrapped, given with the start's values and the repository to the
assembly; one line and exit 0 or 3; the client closed even when the
build throws and closing fails. `apps/worker/src/main.test.ts`:
nothing built after a refused start, with spies on the pass, the
client, the process runner, the assembly and the store; the pass's
exit code after an accepted start; the one `import()` after the
check. The folder guard and the six guards above.
