# ADR-0208 — The Enterprise agreed monthly amount is recorded when the plan is provisioned

Amends ADR-0066 Decision 1 (options).

Status: Accepted (PT-9d1, 2026-12-02). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 (row
PT-9 of the plan named in
`docs/production-readiness-part2-gap-analysis.md`). Migration 38.
PT-9d1 builds Decisions 1 to 4. PT-9d2 takes no ADR of its own and
edits none (the CTO's decisions for PT-9, S4): what it is to build is
recorded here as "Built in PT-9d2", planned, not built. ADR-0066 and
ADR-0205 are not edited.

## Context

- ADR-0093 Decision 2: on 2026-10-28 the product owner decided that
  when an operator provisions an Enterprise plan, the agreed monthly
  amount is recorded with it, entered **tax-exclusive**, and that the
  Cost Safety Guard counts it as the cycle's plan revenue. An
  Enterprise cycle with no recorded amount stays unknown and keeps
  pausing. Nothing recorded it: `organization_subscriptions` had no
  such column, and `provision-subscription` (ADR-0066 Decision 1) had
  no such option (`TODO.md`, "Record an Enterprise organization's
  contracted monthly amount").
- ADR-0207, Q2: (a) build it now, as PT-9d1 (recorded) and PT-9d2
  (counted); until both merge, only Standard and Premium are
  provisioned in production. (b) The lowest agreed monthly amount
  accepted is ¥1. (c) The Units page shows the agreed amount once it
  is recorded, in its own PR, PT-9d3.
- The CTO's decisions for PT-9: the database CHECKs are "Enterprise
  only" and "not negative", a technical bound (S10); the lowest amount
  for a new Enterprise row is enforced in the domain's
  `provisionRefusal`, so every caller meets it, and `TODO.md` records
  where it comes from (F18).

## Decision 1 — The option (built in PT-9d1)

`provision-subscription` gains `--monthly-amount-yen`, the agreed
monthly amount in whole yen, tax-exclusive:

| Option | Meaning |
| --- | --- |
| `--monthly-amount-yen` | `--plan enterprise` only, and required with it: the contract's agreed monthly amount, whole yen, tax-exclusive |

- **Required for `--plan enterprise`, refused for `standard` and
  `premium`.** So `--plan enterprise` is accepted only with it.
  ADR-0066 Decision 1's "every option is required" now reads: every
  option but this one, which Enterprise alone requires and the other
  plans refuse.
- **Digits only**, once spaces at either end are trimmed, from 1 to
  2,147,483,647. A sign, a decimal point, an exponent, a thousands
  separator or a currency sign is refused. Only spaces are trimmed: a
  tab, a line break or any other character at either end is refused.
- **Each refusal exits 2 with a fixed line and the usage, and never
  shows the value** (ADR-0205 Decision 1's rule):
  - `--monthly-amount-yen is required for --plan enterprise`
  - `--monthly-amount-yen is accepted only with --plan enterprise`
  - `--monthly-amount-yen must be whole yen in digits, from 1 to
    2147483647` (one line)
- ADR-0205 Decision 1's raw credential scan covers this option as it
  covers every argument, and its `--<name> needs a value.` now names
  one of the command's **seven** options, not six.
- The usage gains one line for it, after `--plan`.

## Decision 2 — The domain holds the rule for every caller (built in PT-9d1)

`provisionRefusal` (`packages/domain/src/entitlement/subscription.ts`)
answers `INVALID_SUBSCRIPTION`, before any database work, for:

- an Enterprise plan with no amount, or with an amount that is not a
  whole number from `AGREED_MONTHLY_AMOUNT_YEN.min` (1) to
  `AGREED_MONTHLY_AMOUNT_YEN.max` (2,147,483,647);
- a Standard or Premium plan with any amount, on either channel.

The lowest, ¥1, is the owner's answer (ADR-0207, Q2(b)). The highest
is the column's limit, a technical bound and not a price rule (the
PT-9 plan's call C13). The command reads its bounds from the domain,
so the two cannot differ. The channel is checked first: Enterprise on
the self-service channel stays `CHANNEL_NOT_OFFERED`.

## Decision 3 — Stored, compared on replay and audited (built in PT-9d1)

- **Migration 38** (`00000000000038_enterprise_agreed_monthly_amount`)
  adds the nullable `INTEGER` column `agreedMonthlyAmountYenExTax` to
  `organization_subscriptions`, Prisma's
  `OrganizationSubscription.agreedMonthlyAmountYenExTax`, and two
  CHECKs:
  - `organization_subscriptions_agreed_amount_plan_check`: the amount
    is NULL or `planKey = 'ENTERPRISE'`;
  - `organization_subscriptions_agreed_amount_check`: the amount is
    NULL or `>= 0`.

  The database requires no amount for Enterprise, and its lower bound
  is 0: an Enterprise row with no amount stays representable, since
  ADR-0093 says such a cycle stays unknown. The command and the domain
  require one for a new row.
- **The replay rule compares the amount too.** The same plan, start,
  contract and amount writes nothing, whoever runs it. A different
  amount, or an amount against a row that holds none, is a conflict:
  exit 1, nothing written.
- **The audit entry** `subscription.provisioned` records
  `agreedMonthlyAmountYenExTax` in its metadata for an Enterprise
  plan. A Standard or Premium entry is unchanged.
- **The subscription** read back (`OrganizationSubscription`) carries
  the amount, or null.

## Decision 4 — The receipts (built in PT-9d1)

- An Enterprise plan's receipt states its amount after
  `invoice-paid`, written out with no locale, as in `Provisioned
  organization org_1: Enterprise, invoice-paid, ¥298,000 a month
  tax-exclusive, from …, contract ….` The replay's receipt says the
  same facts.
- A conflict's receipt shows what the organization already has
  (ADR-0066 Decision 1), but for an Enterprise plan only whether an
  amount is recorded, `an agreed monthly amount` or `no agreed monthly
  amount`, never the figure (see "Accepted cost").
- Standard and Premium receipts are unchanged.

## What is unchanged

- The plan is always `SALES_ASSISTED`; the subscription is written
  once with its audit entry in one transaction; exit codes 0 to 4
  (ADR-0205 Decision 2).
- **The grants.** `infra/database/provision-subscription-grants.sql`
  grants `SELECT` and `INSERT` on `organization_subscriptions` at the
  table level, which covers a new column, so the file is unchanged.
- **The ops image** bundles the command from source, so it carries the
  option with no change to its Dockerfile or its CI job. CI's runs
  give Premium, so their arguments gain nothing.

## Accepted cost

ADR-0205's accepted cost (the CTO's C-11) stands as it is: a mistyped
organization id prints another organization's plan, start and
contract reference into the job's log. It is not widened to a price.
A conflict says only whether an Enterprise amount is recorded, so a
different-amount conflict reads like any other conflict on the same
plan, start and reference; only the operator's own command line
names the amount they gave. Showing the stored figure would widen
that accepted cost, which is the CTO's call, not this ADR's.

## Built in PT-9d2

Planned, not built:

- `billingCycleRevenueYen`, in
  `packages/domain/src/authorization/revenue.ts`, returns for
  Enterprise the recorded amount plus the period's non-cancelled Unit
  purchases; with no recorded amount it still returns `null`, which
  keeps the guard paused. Standard and Premium are unchanged.
- `readBillingCycleRevenueWithin` supplies the amount from the
  subscription of the period's organization.
- Unit and database tests; the `TODO.md` item closes. The guard stays
  dormant: paid generation is BLOCKED (ADR-0054 Decision 7).
- PT-9d2 edits no ADR.

## Risks

- **An Enterprise row written before PT-9d1 keeps no amount for
  good.** The row is written once, so every later run of the command
  for it is a conflict (the CTO's F18). Such rows can exist only in
  development and staging: Enterprise is not provisioned in
  production until PT-9d1 and PT-9d2 merge (ADR-0207, Q2(a)).
  Correcting one is break-glass (ADR-0207, Q6).
- **A mistyped amount is permanent**, like every other fact of the
  row (ADR-0207, Q6). The receipt states it, so a mistake is seen at
  once, not prevented.
- Prices are not versioned (ADR-0091 Decision 4); the amount is the
  contract's, fixed for the life of the row.

## Not decided here

- What the Units page shows an Enterprise organization: PT-9d3
  (ADR-0207, Q2(c)).
- Changing an agreed amount during a contract: plan changes, the
  billing plan's.
- An Enterprise contract's own user and storage caps (ADR-0194, Q15).

## Consequences

- Enterprise becomes provisionable in production once PT-9d1 and
  PT-9d2 have merged and `docs/operator-procedures.md`'s preconditions
  hold, with `--monthly-amount-yen` given.
- Every new Enterprise subscription carries an amount, so PT-9d2 can
  count it.
