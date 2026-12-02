# API Changes — PT-9d3

The Units page shows an Enterprise organization its agreed monthly
amount, recorded at provisioning since PT-9d1, in place of the
¥298,000 list price (ADR-0207, Q2(c); ADR-0209). **No route, request,
stored value, setting, permission, command, image, CI job or
migration changes.** The repository keeps no OpenAPI file; this
summary is the change record.

## The page's price line

The line keeps its wording, `<how it is paid> · <price> excluding tax
per month`, and its readers: holders of `unit.view` and `billing.view`
(ADR-0066 Decision 3, ADR-0069), unchanged.

| Subscription | Price shown |
| --- | --- |
| Standard, Premium | the catalog price, unchanged |
| Enterprise, an amount recorded | that amount, e.g. `Paid by invoice · ¥250,000 excluding tax per month` |
| Enterprise, no amount recorded (a row written before PT-9d1 or a test fixture) | the catalog's ¥298,000, unchanged (ADR-0209 Decision 2, a CTO default) |

## Code

- `packages/domain/src/entitlement/units-overview.ts`: the billing
  facts' `monthlyPriceYenExTax` is the subscription's
  `agreedMonthlyAmountYenExTax` for an Enterprise plan that records
  one, and the catalog price otherwise. The type and every other field
  are unchanged.
- The page, its loader (`apps/web/src/lib/units.ts`) and the
  subscription repository are unchanged: `findByOrganization` already
  returns the amount (PT-9d1), as
  `tests/integration/units-provisioning.db.test.ts` shows.

## Not changed

The ops command and its receipts, the revenue reader (PT-9d2), the
audit entries and the purchase page. No migration, so no
`docs/migration-notes.md` entry: not applicable. No change-log entry
(the CTO's call).

## Tests

- `packages/domain/src/entitlement/units-overview.test.ts`: Enterprise
  with an amount shows it before and during a period, to `OWNER`,
  `ADMIN` and `BILLING`; with none (null or absent), ¥298,000;
  Standard and Premium keep their catalog prices whatever a row
  carries; a `MANAGER` without `billing.view` sees no price; another
  organization's amount is never shown, and its overview is refused to
  a non-member.
- `apps/web/src/app/organizations/[organizationId]/units/units-page.test.tsx`:
  the page's line for an Enterprise `OWNER` with an amount, a
  `BILLING` member with none, and no price for a `MANAGER`.
