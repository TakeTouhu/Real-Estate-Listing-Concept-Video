# ADR-0241 — The reconciliation policy and pass-size settings

Status: Accepted (PT-14b2, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, calls C-10 and C-11, and findings F5, F14, S6
and S14. A milestone of production readiness, part 2, approved by the
product owner on 2026-11-26. No migration; CI still runs 13 checks.
Every production start is still refused for want of a route (ADR-0237
Decision 3); the pass that takes these values is PT-15a's.

Builds on: ADR-0054 (Decision 4: production policy values configurable
and versioned, and batch size set by load testing), ADR-0153 (Decision
1: a limit a client keeps for its own question needs no question),
ADR-0156 (Decision 3: gaxios's own question limit), ADR-0237 (the
worker's schema and start check) and ADR-0239 (Decision 1: the
assembly takes the policy, and the pass size is the pass's).

## Context

The production assembly takes a validated `ReconciliationPolicy` and
has no default for it (ADR-0239 Decision 1). The domain refuses to
invent one: the stale threshold is unresolved, and the window is
configurable, at most 24 hours, with the threshold strictly less
(`docs/decisions/TODO.md`, "Phase 4C-3B-2G-1"). ADR-0054 Decision 4
wants production policy values configurable and versioned, not
hard-coded, and batch size set by load testing. So both, and the
number of items each step takes in one pass, are settings with no
default (C-10, F5, F14). The owner's values are asked on the decision
card of 2026-12-09 (Q1 and Q3) and are set where the worker's job is
declared, never in code.

## Decision 1 — Three settings, required in production (C-10, S14)

`workerEnvSchema` gains `RECONCILIATION_WINDOW_MS`,
`STALE_SUBMITTING_AFTER_MS` and `WORKER_PASS_ITEMS`
(`WORKER_REQUIRED_NUMBERS`). Each is read from decimal digits alone,
`^[1-9][0-9]*$`, before it becomes a number, so a sign, exponent, base
prefix, fraction, blank, padding or leading zero is refused and the
number judged is the one written. Where the configured `NODE_ENV` is
production, each is required. None has a default, and no value for
any is written in code. An unset or malformed one refuses the start
as `ENVIRONMENT_INVALID`, named in `variables`, never with its value.

## Decision 2 — The policy, by the domain's own validator

The start check builds the policy with `validateReconciliationPolicy`,
which never defaults or clamps. A refusal adds
`RECONCILIATION_POLICY_INVALID`, and the line carries the validator's
closed reason as `policyReason`, one of its four: a window not
positive, a window too long, a threshold not positive, or a threshold
not before the deadline. A digits-only number beyond the safe integers
is refused by the validator's own test, as not positive. The field is
written only with that problem, so every other refused start's line
keeps ADR-0237 Decision 5's keys.

## Decision 3 — The pass size, by the steps' own ceilings (F14)

`WORKER_STEP_CEILINGS` in `apps/worker/src/production/context.ts`
names each of the eight steps' own batch ceiling, the constant its
`runOnce` checks, and writes no number. `WORKER_PASS_ITEMS_CEILING` is
the smallest of them. A digits-only pass size above that ceiling, or
beyond the safe integers, adds `PASS_ITEMS_INVALID`; anything the
schema refuses, `0` among them, is `ENVIRONMENT_INVALID` (Decision 1).

The two problems sit after `STORAGE_NOT_GOOGLE` and before
`NO_PRODUCTION_ROUTE`. Like the database and store rules, they are
judged only when the environment parses (ADR-0237 Decision 2).

## Decision 4 — What the check hands on

An accepted start returns `WorkerStartAccepted`: the parsed
environment, the validated policy, the type the assembly's `policy`
takes, and the pass size. `acceptedWorkerStart` builds it from a
parsed environment, and is tested alone, since no start reaches it
while the routes are empty. Where it gives none, which the schema's
production requirement leaves unreachable, `checkWorkerStart` refuses
the start as `ENVIRONMENT_INVALID`, naming any setting unset, so a
refusal is never reported without a code; that branch has no test,
since no input reaches it. Nothing calls the assembly yet:
PT-15a's pass gives the policy to the assembly and the pass size to
each `runOnce` (C-12).

## Decision 5 — Limits that need no question (C-11)

These are recorded, not changed:

- **A limit a library or Node.js keeps for one process or request**
  (ADR-0153 Decision 1): the composer's FFmpeg run,
  `DEFAULT_COMPOSE_TIMEOUT_MS`, 20 minutes; the probe's FFprobe run,
  `DEFAULT_PROBE_TIMEOUT_MS`, 15 seconds, each an option Node.js keeps
  for the one process the runner launches; gaxios's question limit,
  `GOOGLE_CLOUD_STORAGE_QUESTION_LIMIT_MS`, 3 seconds (ADR-0156
  Decision 3); and the limits Prisma keeps for its own connections.
- **Already decided and merged:** the window's 24-hour ceiling,
  `MAX_RECONCILIATION_WINDOW_MS`, and the strictly-less rule; the
  composition byte caps; the eight steps' batch ceilings; and the
  runners' own validators' ranges.
- **Transfers.** A put, a delete and a whole object's read (ADR-0156
  Decision 3), and a streamed read's bytes (ADR-0157 Decision 4), get
  no limit in the repository's code. That the job's own time limit alone ends a
  stalled pass is the CTO's proposal, put to the owner as Q4 and not
  yet answered, so the TODO item on transfers stays open (S6).

## Considered and not done

- **A start problem for an unset setting.** The validator has no
  reason for it; the schema names the setting instead.
- **Parsing as the web app's schema does**, `z.coerce.number()`. It
  takes hexadecimal, exponents and padding (S14).
- **The development command's ceiling.** It counts launch and
  submission, and the production folder may not import it.
- **A new file for the ceiling.** It describes the steps, so it sits
  beside them in `context.ts`, and the folder guard's list is
  unchanged.

## Consequences

- An operator must set all three settings before a production start;
  until then the start is refused as `ENVIRONMENT_INVALID` with their
  names.
- `start-check.ts` now imports `@app/domain` and `./context`, and
  takes `WORKER_REQUIRED_NUMBERS` from `@app/shared`; the static test
  lists both new modules. Neither is an adapter.
- The lease and retry settings are PT-14b3's.

## Tests

`packages/shared/src/worker-env.test.ts`: the three keys, required in
production only, no default, and every malformed form refused by its
name alone. `apps/worker/src/production/start-check.test.ts`: each of
the validator's four reasons on the problem, and the reason in the
line; the pass size at 1, at the ceiling, past it and past the safe
integers; both problems with the others, in order; the ceiling the
smallest of the eight, each step's own validator taking it; no number
in the ceilings' list; a malformed value named, never shown; what
`acceptedWorkerStart` hands on, and its `null` for a setting refused or
unset. `assembly.test.ts`: the accepted start's policy is the
assembly's type. The rules listed in `docs/migration-notes.md`,
section PT-14b2, were checked by mutation.
