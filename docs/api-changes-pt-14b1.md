# API Changes — PT-14b1

The worker's store (ADR-0238). Production readiness, part 2. **No
migration, no dependency, no setting and no customer-visible text.**
Nothing calls the store yet: the production assembly is PT-14a3's.

## HTTP

No route or answer changes.

## Internal API

| Change | Where |
| --- | --- |
| `createWorkerStore`, `WorkerStore`, `WorkerStoreEnv`: Google's views at Google's origin, refused unless a bucket is set, no endpoint is, and both `NODE_ENV` values say production; an endpoint with `NonProductionAdapterError` where either value says production, every other refusal with `CONFIGURATION_ERROR` | `apps/worker/src/production/store.ts` |

The views sign with a random secret made when they are built; a link
they sign is refused by the web app's verifier.

## Logs and exit codes

None added.

## Tests and CI

`apps/worker/src/production/store.test.ts`, run in `verify`. The
construction guard in
`packages/storage/src/google-cloud-storage/google-cloud-storage.test.ts`
names `apps/worker/src/production/store.ts` in its three lists. No new
CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component runs; the
worker's node changes in PT-14a3), OpenAPI (no route changes),
`CHANGELOG.md` (no entry for this plan's PRs).
