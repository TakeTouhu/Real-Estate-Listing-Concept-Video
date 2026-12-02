# ADR-0209 — The Units page shows an Enterprise organization its agreed monthly amount

Status: Accepted (PT-9d3, 2026-12-02). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 (row
PT-9 of the plan named in
`docs/production-readiness-part2-gap-analysis.md`). No migration. It
builds the owner's answer ADR-0207, Q2(c). ADR-0066, ADR-0069 and
ADR-0208 are not edited.

## Context

- ADR-0207, Q2(c): the Units page shows an Enterprise organization
  the agreed amount once it is recorded, not the ¥298,000 list price,
  in its own PR after PT-9d2.
- Since PT-9d1 (ADR-0208, migration 38) the subscription carries
  `agreedMonthlyAmountYenExTax`, Enterprise only, and
  `findByOrganization` reads it back. Since PT-9d2 the revenue reader
  counts it.
- The page's price line, `<channel> · <price> excluding tax per
  month`, showed the catalog price for every plan (ADR-0066
  Decision 3), which for Enterprise is a list price nobody agreed to.

## Decision 1 — The price line (built in PT-9d3)

`UnitsOverviewService.overview` gives the billing facts' monthly
price as:

| Subscription | Monthly price shown, excluding tax |
| --- | --- |
| Standard, Premium | the catalog price, unchanged, whatever a row carries |
| Enterprise with a recorded amount | that amount |
| Enterprise with no recorded amount | the catalog's ¥298,000, unchanged (Decision 2) |

The wording and format are the existing line's, so an Enterprise
organization reads `Paid by invoice · ¥250,000 excluding tax per
month` for an amount of 250,000. The amount is shown as stored: the
command records at least ¥1 (ADR-0208), and the overview does not
re-check that minimum. The amount is read from the
organization's own subscription, in the same read as before; the page,
its loader and the repository are unchanged.

## Decision 2 — No recorded amount keeps today's line (CTO default)

The owner's answer covers an Enterprise organization with a recorded
amount. With none, the page keeps today's ¥298,000 list price, with no
new message. Production never provisioned Enterprise before PT-9d1,
which requires the amount, so such a row exists only in development,
staging or a test fixture (ADR-0208, "Risks"). Recorded in `TODO.md`
for the owner.

## Who sees it: unchanged

The overview still needs `unit.view`, and the price line still needs
`billing.view` as well (`OWNER`, `ADMIN` and `BILLING` by default, or
an individual or group grant; ADR-0066 Decision 3, ADR-0069). A
non-member and a member without `unit.view` are refused before the
subscription is read. The amount replaces the price in the same field,
so no one who could not see the plan's price sees the amount. It is
the customer's own contract amount, read by the authorized
organization's id only; no other organization's row is read.

## Consequences

- No migration, route, permission, command or audit entry changes.
  Viewing still writes nothing.
- The ops command, its receipts and the revenue reader are untouched.
- Tests: the overview's unit tests (with and without an amount,
  Standard and Premium unchanged, `billing.view` only, another
  organization's amount never shown) and the page's.
