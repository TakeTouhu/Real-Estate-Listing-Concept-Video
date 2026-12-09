# API Changes — PT-14b2

The reconciliation policy and pass-size settings (ADR-0241).
Production readiness, part 2. No migration, no dependency and no
customer-visible text. No route changes.

## HTTP

No route or answer changes.

## Settings

The worker's schema gains three settings, each required where the
configured `NODE_ENV` is production, with no default, read from
decimal digits alone: `RECONCILIATION_WINDOW_MS`,
`STALE_SUBMITTING_AFTER_MS` and `WORKER_PASS_ITEMS`. The web app's
schema is unchanged. No production value is written in the
repository, whose tests use fixtures; the owner's are set where the
worker's job is declared.

## Internal API

- `@app/shared`: `WORKER_REQUIRED_NUMBERS`; `WorkerEnv` gains the
  three, as numbers.
- `apps/worker/src/production/context.ts`: `WORKER_STEP_CEILINGS` and
  `WORKER_PASS_ITEMS_CEILING`.
- `apps/worker/src/production/start-check.ts`: `WORKER_START_PROBLEMS`
  gains `RECONCILIATION_POLICY_INVALID` and `PASS_ITEMS_INVALID`;
  `WorkerStartRefusal` gains an optional `policyReason`;
  `passItemsAccepted`; `acceptedWorkerStart`, which builds
  `WorkerStartAccepted` (environment, validated policy, pass size)
  from a parsed environment; `checkWorkerStart` returns it in place of
  the environment alone.

## Logs and exit codes

A refused start's line gains `policyReason`, the policy validator's
closed reason, only when `RECONCILIATION_POLICY_INVALID` is among its
problems. No new message; exit code 4 as before.

## Tests and CI

`worker-env.test.ts`, `start-check.test.ts` and `assembly.test.ts`
gain the tests ADR-0241 lists; `store.test.ts` and `main.test.ts` add
the three settings to their complete production environments. Run in
`verify`. No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture and sequence diagrams (nothing runs
differently), OpenAPI (no route changes), `CHANGELOG.md` (no entry for
this plan's PRs).
