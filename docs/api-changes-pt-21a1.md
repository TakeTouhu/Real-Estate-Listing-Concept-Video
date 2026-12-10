# API Changes — PT-21a1

The free-retry allowance and its decision (ADR-0250). Production
readiness, part 2. No migration, dependency, setting or
customer-visible text. No route changes.

## HTTP

No route or answer changes. Nothing shows the allowance, a count or a
retry, and nothing will (ADR-0052 Decision 5).

## Database

No schema change. The decision table is PT-21a2's.

## Internal API

- `@app/domain`: `ENTITLEMENT_PLAN_KEYS`, `isEntitlementPlanKey`,
  `serviceRetryAllowance` (3, 10 or 30 from the period's plan),
  `SERVICE_RETRY_OUTCOMES`, `SERVICE_RETRY_REASONS`,
  `serviceRetryRequestLimit` (required, validated, no default),
  `isServiceRetryCandidate`, `decideServiceRetry`, and the types
  `EntitlementPlanKey`, `ServiceRetryOutcome`, `ServiceRetryReason`,
  `ServiceRetryRequestLimit`, `ServiceRetryFacts` and
  `ServiceRetryVerdict`. Nothing calls them yet.

## Logs and exit codes

None.

## Tests and CI

`packages/domain/src/service-retry/allowance.test.ts` and
`packages/domain/src/service-retry/decision.test.ts`. No new CI
check: the `verify` job runs them.

Not applicable: the architecture and sequence diagrams (no new
component runs: pure functions, none called), the ER diagram (no
schema change), OpenAPI (no route changes), `CHANGELOG.md` (no entry
for this plan's PRs).
