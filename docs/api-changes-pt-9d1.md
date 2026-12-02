# API Changes — PT-9d1

The operator command `provision-subscription` records an Enterprise
plan's agreed monthly amount, tax-exclusive, when it provisions the
plan (ADR-0208, building ADR-0093 Decision 2 for provisioning). One
migration, 38. No route, permission, page or setting changes; the
Units page is PT-9d3's and the revenue reader PT-9d2's. The repository
keeps no OpenAPI file; this summary is the change record.

## What an operator gives

```text
--organization <id>
--plan enterprise
--monthly-amount-yen <the agreed monthly amount, whole yen, tax-exclusive>
--starts <the contract's start, with its offset>
--contract <the contract's number>
--operator <the operator's own name>
--reason "Contract <number>, <the order it fulfils>"
```

Standard and Premium take the same options as before, without
`--monthly-amount-yen`.

Each refusal below exits 2 and prints the line shown, then the usage.
The value is never printed, and nothing is read from or written to the
database.

| Input | Printed |
| --- | --- |
| `--plan enterprise` with no `--monthly-amount-yen` | `--monthly-amount-yen is required for --plan enterprise` |
| `--monthly-amount-yen` with `--plan standard` or `premium` | `--monthly-amount-yen is accepted only with --plan enterprise` |
| A value that is not digits once spaces at either end are trimmed (a `+` sign, or a `-` given inline, `.`, `e`, `,`, `¥`, a tab or line break), is 0, or is over 2147483647 | `--monthly-amount-yen must be whole yen in digits, from 1 to 2147483647` |
| `--monthly-amount-yen` with no value, or followed by a separate argument starting with `-` (such as `-1`) | `--monthly-amount-yen needs a value.` |

## What an operator reads

| Outcome | Exit | Line (Enterprise) |
| --- | --- | --- |
| Written | 0 | `Provisioned organization <id>: Enterprise, invoice-paid, ¥298,000 a month tax-exclusive, from <start>, contract <number>. Audited with operator <name>.` |
| Same facts and amount again | 0 | `Organization <id> already has exactly this plan (Enterprise, invoice-paid, ¥298,000 a month tax-exclusive, from …, contract …). Nothing was written.` |
| Another amount, or any other fact | 1 | `Refused: organization <id> already has Enterprise, invoice-paid, an agreed monthly amount, from …, reference …. This command does not change a plan. Nothing was written.` (the stored figure is never shown) |
| A row written before PT-9d1 | 1 | `Refused: … already has Enterprise, invoice-paid, no agreed monthly amount, from …` |

Standard and Premium receipts are unchanged.

## Stored values

- `organization_subscriptions.agreedMonthlyAmountYenExTax`, nullable
  `INTEGER`: the amount for Enterprise, NULL for the other plans. Two
  CHECKs: Enterprise only, and not negative (migration 38;
  `docs/migration-notes.md`, "PT-9d1").
- The audit entry `subscription.provisioned` gains
  `agreedMonthlyAmountYenExTax` in its metadata for Enterprise only.

## Code

- `packages/domain/src/entitlement/subscription.ts`:
  `AGREED_MONTHLY_AMOUNT_YEN` (1 to 2,147,483,647) and
  `isAgreedMonthlyAmount`; `provisionRefusal` answers
  `INVALID_SUBSCRIPTION` for Enterprise with no amount or one outside
  them, and for any other plan with an amount. The input types and
  `OrganizationSubscription` gain the optional
  `agreedMonthlyAmountYenExTax`.
- `packages/database/src/subscription-repository.ts`: writes and reads
  the column, compares it on replay and audits it.
- `apps/ops/src/provision-subscription.ts`: the option, its refusals,
  `MONTHLY_AMOUNT_REFUSAL`, the usage line and the receipts.
- `infra/database/provision-subscription-grants.sql`, the ops image,
  its CI job and `production-mode` are unchanged: the grants on this
  table are table-level, the image bundles the command from source,
  and CI gives Premium.

## Tests

- `packages/domain/src/entitlement/subscription.test.ts`: the amount
  required for Enterprise, refused for Standard and Premium on either
  channel, bounded at 1 and 2,147,483,647, whole yen only; Enterprise
  self-service still `CHANNEL_NOT_OFFERED`.
- `apps/ops/src/provision-subscription.test.ts`: the option read
  with spaces trimmed, inline and at both bounds; other whitespace at
  either end refused; each refusal a fixed line; the Enterprise
  receipt; a conflict saying whether an amount is stored, never its
  figure.
- `tests/integration/units-provisioning.db.test.ts`: on PostgreSQL,
  stored, audited and stated; the same amount replayed writing
  nothing; another amount refused; required for Enterprise and refused
  for Standard through the command and the domain; each CHECK refusing
  a raw insert; a row written with none a conflict.
- The migration tripwires count 39 folders and name migration 38; the
  rules test judges it.
