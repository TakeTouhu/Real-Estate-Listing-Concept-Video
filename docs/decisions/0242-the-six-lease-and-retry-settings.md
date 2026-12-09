# ADR-0242 — The six lease and retry settings

Status: Accepted (PT-14b3, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, call C-10 and findings F5 and S14, and the
CTO's amendment for PT-14b3 of the same day. A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26. No
migration; CI still runs 13 checks. Every production start is still
refused for want of a route (ADR-0237 Decision 3); the pass that takes
these values is PT-15a's.

Builds on: ADR-0054 (Decision 4: production policy values configurable
and versioned, not casually hard-coded), ADR-0237 (the worker's schema
and start check), ADR-0239 (Decision 1: the assembly takes a lease and
a retry delay for each of media validation, J and G, with no default,
each value's range its runner's own validator's) and ADR-0241 (the
same parsing and the same start check for the policy and the pass
size).

## Context

The assembly refuses a missing lease or retry value by its name, since
a runner would put its own default in its place (ADR-0239 Decision 1).
The comment above media validation's retry delay calls its fixed
thirty seconds enough to stop a tight loop, and says a production
backoff curve and a dead-letter policy are decisions this dormant phase
has no authority to make
(`packages/domain/src/media-validation-lifecycle/durable.ts`). The
CTO's call C-10 makes every runner value a required setting with no
default, checked at start by the domain's own validators, with no
value written in code (F5). How long a stopped item waits before
another run takes it over, and how long a postponed item waits before
it is tried again, is the owner's Q2 on the decision card of
2026-12-09, not yet answered; its answer is set where the worker's job
is declared.

## Decision 1 — Six settings, required in production (C-10, S14)

`workerEnvSchema` gains `MEDIA_VALIDATION_LEASE_MS`,
`MEDIA_VALIDATION_RETRY_DELAY_MS`, `COMPOSITION_LEASE_MS`,
`COMPOSITION_RETRY_DELAY_MS`, `DELIVERABLE_VALIDATION_LEASE_MS` and
`DELIVERABLE_VALIDATION_RETRY_DELAY_MS` (`WORKER_WORK_SETTINGS`), and
`WORKER_REQUIRED_NUMBERS` lists them after ADR-0241's three. Each is
read as ADR-0241 Decision 1 reads its three: decimal digits alone,
`^[1-9][0-9]*$`, before it becomes a number; required where the
configured `NODE_ENV` is production; no default, and no value written
in code. An unset or malformed one refuses the start as
`ENVIRONMENT_INVALID`, named in `variables`, never with its value.

## Decision 2 — Each value, by its runner's own validator

The start check judges each setting with the validator of the runner
the assembly gives it to, imported from `@app/domain` and never
copied: `validateMediaValidationLeaseMs`,
`validateMediaValidationRetryDelayMs`, `validateCompositionLeaseMs`,
`validateCompositionRetryDelayMs`,
`validateDeliverableValidationLeaseMs` and
`validateDeliverableValidationRetryDelayMs`. A value one refuses adds
one problem, `WORK_VALUES_INVALID`, after `PASS_ITEMS_INVALID` and
before `NO_PRODUCTION_ROUTE`, judged only when the environment parses,
like ADR-0241's two. A digits-only value beyond the safe integers is
refused by the validator's own test.

The validators have no closed reasons: they throw, with a message
naming the range. The check keeps nothing of what they throw. The line
names instead which settings were refused, as `workSettings`, in the
schema's order: closed names, never a value or a range. The field is
written only with that problem, so every other refused start's line
keeps the keys it had.

## Decision 3 — What the check hands on

`WorkerStartAccepted` gains `work`: the six values, as the validators
returned them, in the shape the assembly's `work` takes
(`mediaValidation`, `composition` and `deliverableValidation`, each
with `leaseMs` and `retryDelayMs`). A type test pins that shape to the
assembly's. `acceptedWorkerStart` gives none where any of the six is
unset or refused. The assembly still passes each value to its runner
explicitly and refuses a missing one by name (ADR-0239 Decision 1); a
test builds it with the values an accepted start hands on and reads
each one in its runner's arguments.

## Decision 4 — The ceilings' comment

The comment above `WORKER_STEP_CEILINGS` in
`apps/worker/src/production/context.ts` now says what each entry is:
the limit its step's `runOnce` checks on the items it is given, and
reconciliation's per category. ADR-0241 Decision 3's wording stands as
merged.

## Considered and not done

- **A reason code for each validator.** The merged validators have
  none; giving them closed reasons would change six domain functions
  for a line the setting's name already makes plain.
- **A start problem for each step.** One problem, as the CTO's row
  names, with the settings' names beside it.
- **Copying the ranges into the schema.** A second copy could drift
  from the runner's; the runner's own validator is the rule.

## Consequences

- An operator must set all six before a production start; until then
  the start is refused as `ENVIRONMENT_INVALID` with their names.
- No production value is written in the repository; its tests use
  fixtures, labelled as such.
- `start-check.ts` imports six more functions from `@app/domain`; the
  static test's list of the file's imports is unchanged.

## Tests

`packages/shared/src/worker-env.test.ts`: the six keys in order,
required in production only, no default, and every malformed form
refused by its name alone. `apps/worker/src/production/
start-check.test.ts`: each setting at its validator's own ceiling
taken, and at 1, one past that ceiling and past the safe integers
refused as `WORK_VALUES_INVALID` with its name; at a fixed list of
probes, each setting refused exactly where its own validator throws,
which tells apart two validators that share a ceiling but not a
floor; all six together in order, after the pass size's problem and
before the route's, and not judged when
the environment does not parse; each unset one named; the six handed
on in the assembly's shape and none where one is refused or unset; the
line's `workSettings` with no value. `assembly.test.ts`: the type of
`work`, and each runner built with the values the start check
accepted. `main.test.ts` and `store.test.ts` add the six to their
complete production environments. The rules listed in
`docs/migration-notes.md`, section PT-14b3, were checked by mutation.
