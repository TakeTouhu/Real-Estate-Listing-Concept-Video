# API Changes — PT-9d2

The Cost Safety Guard's revenue reader counts an Enterprise
organization's agreed monthly amount, recorded at provisioning since
PT-9d1, as its cycle's plan revenue (ADR-0093 Decision 2; built as
ADR-0208's "Built in PT-9d2" planned). **No route, request, response,
stored value, setting, permission, command, page, image, CI job or
migration changes, and no ADR is written or edited.** The repository
keeps no OpenAPI file; this summary is the change record.

## What a billing cycle's revenue is now

| Period's plan | Revenue (tax-exclusive) |
| --- | --- |
| Standard, Premium | the catalog's monthly price plus the period's non-cancelled Unit purchases, unchanged (ADR-0091) |
| Enterprise, the subscription records an amount | that amount plus the period's non-cancelled Unit purchases |
| Enterprise, no amount recorded (no subscription, or a row written before PT-9d1) | unknown (`null`), so the guard keeps pausing, unchanged |

A total past a safe integer still throws rather than rounding,
including an amount plus purchases. The catalog's Enterprise price, a
list price, is never read.

## The guard stays dormant

Nothing calls the gate in production: paid generation is BLOCKED
(ADR-0054 Decision 7). No activation, scheduler, timer or provider
call is added.

## Code

- `packages/domain/src/authorization/revenue.ts`:
  `BillingCycleRevenueFacts` gains the required
  `agreedMonthlyAmountYenExTax` (`Yen` or `null`), read for Enterprise
  only; `billingCycleRevenueYen` counts it in place of a plan price.
- `packages/database/src/billing-cycle-revenue-reader.ts`:
  `readBillingCycleRevenueWithin` reads the amount from the
  subscription of the period's organization, in the same single
  statement as the period and its purchases.

## Tests

- `packages/domain/src/authorization/revenue.test.ts`: Enterprise with
  an amount is the amount plus non-cancelled purchases; with none,
  `null`; Standard and Premium ignore any amount; the safe-integer
  throw holds for an amount plus purchases.
- `tests/integration/billing-cycle-revenue-reader.db.test.ts`: on
  PostgreSQL, an Enterprise period counts its organization's recorded
  amount plus its purchases, a second period the same amount, another
  organization's period nothing of it; a subscription with no amount
  leaves the cycle unknown.
