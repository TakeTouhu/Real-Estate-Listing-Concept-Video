# ADR-0210 — Additional Unit purchases are closed in production until generation is activated

Status: Accepted (PT-9e, 2026-12-02). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 (row
PT-9 of the plan named in
`docs/production-readiness-part2-gap-analysis.md`). No migration. It
builds the owner's answer ADR-0207, Q7. ADR-0053, ADR-0067, ADR-0068,
ADR-0070 and ADR-0207 are not edited.

## Context

- ADR-0207, Q7: additional Units are not sold at the uploads-only
  launch. The purchase page is closed in production until generation
  exists (Paid Provider Activation, A6), by a small launch-gate PR,
  with no break-glass fallback.
- Why: ADR-0070 makes a customer's mistaken purchase free only if it
  is cancelled within 10 hours of its approval with none of its Units
  used, and has VTaVision cancel its own mistake whenever it is found.
  `cancel-unit-purchase` and `export-unit-purchases` are
  development-only (ADR-0206, "Not decided here"), so neither
  obligation could be met in production without database access.
  Before generation, a Unit has nothing to fund.
- Paid Provider Activation stays BLOCKED (ADR-0054 Decision 7). The
  test provider's route, the only one that starts a video, is refused
  in production (ADR-0090).
- Before PT-9e, a provisioned invoice-paid Standard or Premium plan
  reached the purchase page in production (ADR-0068), and
  `production-mode` provisions exactly such a plan (PT-9c1).

## Decision 1 — The gate signal (CTO default)

The web app runs in production when the configured or the ambient
`NODE_ENV` is `production`, neither vouching for the other: the rule
by which the test provider's route is refused (ADR-0090,
`createFakeRouteKit`) and by which a production start is judged
(ADR-0150 Decision 2, `webStartProblems`). A production start runs
only with production adapters, or it is ended. So purchases are
closed exactly where the app runs with production adapters, all of
them places where generation cannot start, since the test provider's
route is refused there. A development process without
`VIDEO_PROVIDER=fake` cannot start generation either, yet stays open.

`unitPurchaseSales(env)` (`apps/web/src/lib/unit-purchase-sales.ts`)
answers `CLOSED` there and `OPEN` elsewhere. No environment variable,
setting, flag or switch is added; `startup.ts`, `adapter-choice.ts`
and the auth services are not edited. Development, the test suites
and the browser test (`next dev`) are unchanged.

## Decision 2 — One gate, in the purchase service

`UnitPurchaseDeps.sales` (`OPEN` or `CLOSED`) is required, so every
place that builds `UnitPurchaseService` decides it. The web app's one
build site, `getUnitPurchaseService`, passes
`unitPurchaseSales(getServerEnv())`. Every path that buys goes
through `approve`, so the page, the route and any later caller close
together; no other code writes a purchase.

- `offers`: after `billing.manage` is authorized (a non-member or a
  member without it is refused `FORBIDDEN`, unaudited, as before), a
  closed build answers `SALES_CLOSED` before reading the plan.
- `approve`: after the request's validation, the membership and
  `billing.manage` (refused as before: `FORBIDDEN`, unaudited for a
  non-member, audited `LACKS_BILLING_MANAGE` for a member), a closed
  build refuses `SALES_CLOSED`. That is before a purchase is read by
  its key, a period is opened, or a purchase or block is written.
  A replay of a key is refused too: in a closed build this departs
  from ADR-0067 Decision 3, where a replay comes before the plan's
  checks. It is harmless, since no production purchase predates PT-9e.

## Decision 3 — The refusal and its order (CTO call)

- **Audited.** The refusal is `unit_purchase.refused` with reason
  `SALES_CLOSED`, as every refusal of a member is (ADR-0067 Decision
  3), with the same metadata. It is the only row the service writes, as
  with ADR-0194 Decision 1's refusals.
- **The route's order is unchanged:** the origin, the session, the
  form's shape, the per-account count (ADR-0173, which counts refused
  approvals too), then the service. So a non-member and a member
  without `billing.manage` get the existing refusal and never learn
  that sales are closed.
- **The answer** follows the route's own convention (ADR-0068,
  `docs/api-changes-up-3.md`): `303` to the buy page with
  `error=Additional Units are not sold yet. Nothing was bought.` No
  new HTTP status or error code is added.

## Decision 4 — What the customer sees

- **The buy page**, to a holder of `billing.manage`: "Additional Units
  are not sold yet." and the link back to the Units page; no package,
  price, confirmation step or form, whatever `?package` asks for.
  Anyone else keeps "You cannot buy Units for this organization."
- Whatever the plan or channel, Enterprise through sales included:
  Enterprise's package list and "bought through your VTaVision
  representative" text, and a card-paid plan's notice, are replaced
  by the same line while sales are closed.
- **The Units page**: where it linked a holder of `billing.manage` to
  the buy page, it says "Additional Units are not sold yet." Other
  members see no change.
- The words name no provider or model and promise no date.

## Decision 5 — No break-glass, no switch

Nothing reopens sales at run time. Reopening them is a code change in
a later PR, made only with the owner's yes once A6 is authorized; and,
by Q7's own condition, after `cancel-unit-purchase` and
`export-unit-purchases` each have a production image and job, and the
export's destination is decided. A purchase is never made for a
customer by database access.

## What does not change

Reading this period's purchases and blocks on the Units page, the
revenue reader, `cancel-unit-purchase`, `export-unit-purchases`, the
rate limit and every other billing view. No migration, permission,
command, image or CI job changes.

## Consequences

- A rollback past PT-9e reopens purchases in production: PT-10 and G2
  are to name it, with PT-1, among the releases not to roll back past
  (`TODO.md`).
- A staging deployment with `NODE_ENV=production` is closed too.
- Tests: the service (`unit-purchase.test.ts`), the gate and its
  wiring (`unit-purchase-sales.test.ts`), the route
  (`tests/api/unit-purchase-routes.test.ts`), the buy page and the
  Units page, and `production-mode`'s browser spec, which checks the
  Units page, the buy page and a posted approval against the
  production image.
