# API Changes — PT-14a3b

The worker's two guards (ADR-0240). Production readiness, part 2.
**Tests only: no API change.** No migration, no dependency, no
setting, no customer-visible text, and nothing in `src` changes.

## HTTP

No route or answer changes.

## Internal API

None: no export is added, changed or removed.

## Logs and exit codes

None added.

## Tests and CI

New, run in `verify`:

- `packages/domain/src/reconciliation/dormancy.test.ts`: reconciliation
  maintenance and its two services are named in production code only
  by the files that define them and the two assemblies, each of which
  calls all three and calls no `.runOnce(` (F12).
- `apps/worker/src/production/dormancy.test.ts`: the production folder
  holds exactly its listed files, loads nothing of a provider, the
  development pipeline or a test kit, and is imported by `main.ts`
  alone (S10).

These close TODO "Open in PT-14a3". No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture and sequence diagrams (nothing runs
differently), OpenAPI (no route changes), `CHANGELOG.md` (no entry for
this plan's PRs).
