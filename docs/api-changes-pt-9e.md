# API Changes — PT-9e

Additional Unit purchases are closed in production until generation
is activated (ADR-0207, Q7; ADR-0210). Production is the configured
or the ambient `NODE_ENV` set to `production`, the test provider's
route's own rule. **No stored value, setting, permission, command,
image, CI job or migration changes**, and development, the test
suites and the browser test behave as before. The repository keeps no
OpenAPI file; this summary is the change record.

## Route: `POST /api/organizations/{organizationId}/unit-purchases`

Its fields, its order of checks and its other answers are unchanged
(`docs/api-changes-up-3.md`, ADR-0173). In production:

| Who posts | Response |
| --- | --- |
| a holder of `billing.manage` | `303` → `/organizations/{id}/units/buy?error=Additional Units are not sold yet. Nothing was bought.`, audited `unit_purchase.refused` with reason `SALES_CLOSED`; nothing is bought |
| a member without `billing.manage` | unchanged: `303` → the buy page, "You cannot buy Units for this organization. Nothing was bought.", audited `LACKS_BILLING_MANAGE` |
| a non-member | unchanged: the same text, unaudited |

The approval is counted per account before the service, as every
approval is (ADR-0173). No new HTTP status or error code.

## Pages

- `/organizations/{id}/units/buy`, in production, to a holder of
  `billing.manage`: "Additional Units are not sold yet." and the link
  back; no package, price, confirmation step or form, whatever
  `?package` asks. Anyone else: unchanged.
- `/organizations/{id}/units`, in production: the "Buy additional
  Units" link a holder of `billing.manage` saw is replaced by
  "Additional Units are not sold yet." Nothing else changes.

## Internal API (`@app/domain`)

- `UnitPurchaseSales`: `OPEN` or `CLOSED`.
- `UnitPurchaseDeps.sales` (required). `CLOSED` makes `offers` answer
  `SALES_CLOSED` once `billing.manage` is authorized, and `approve`
  refuse `SALES_CLOSED` (audited) once the membership and
  `billing.manage` are, before a purchase is read or anything else is
  written.
- `UnitPurchaseRefusal` and `UnitPurchaseOffers` gain `SALES_CLOSED`.

## Web app

- `unitPurchaseSales(env)` (`apps/web/src/lib/unit-purchase-sales.ts`):
  `CLOSED` in production, given or ambient; `OPEN` elsewhere.
  `getUnitPurchaseService` and the Units page use it.
- `SALES_CLOSED` (`apps/web/src/lib/unit-purchase-form.ts`): the words.

## Audit entries

`unit_purchase.refused` gains the reason `SALES_CLOSED`; its metadata
is unchanged.

## Not changed

Reading purchases and blocks, the revenue reader,
`cancel-unit-purchase`, `export-unit-purchases`, the rate limit. No
migration, so no `docs/migration-notes.md` entry: not applicable. No
change-log entry (the CTO's call).

## Tests

- `packages/domain/src/entitlement/unit-purchase.test.ts`: closed
  sales offer nothing and refuse an approval, a replay included,
  audited, reading no purchase and writing nothing else; non-members
  and members without `billing.manage` are refused as before.
- `apps/web/src/lib/unit-purchase-sales.test.ts`: closed in
  production, configured or ambient; open otherwise; the service is
  built with it.
- `tests/api/unit-purchase-routes.test.ts`: the route in production.
- The buy page's and the Units page's tests, in production.
- `tests/production/sign-up-to-storage.spec.ts` (`production-mode`):
  the Units page, the buy page and a posted approval, against the
  production image.
