# API Changes — PT-13c1

The password reset's answer timing is kept as it is (ADR-0236).
Production readiness, part 2. **No code, no migration, no dependency,
no setting and no customer-visible text.** ADR-0236 records the product
owner's answer to Q6 of 2026-12-09: A, the reset keeps its answer and
its timing, and the owner accepts the risk that its delay tells whether
an active account uses an address.

## HTTP

No route or answer changes. `POST /api/auth/reset-password/request`
still refuses a post from another site (ADR-0174) and otherwise answers
`sent`, or `limited` with its wait, in the same words for every
address, after the email is sent when an active account uses the
address.

## Internal API

Not applicable: no source file changes.

## Logs

None added or changed.

## Tests and CI

None added: nothing changes. No new CI check.

Migration: none.

Not applicable: `docs/er-diagram.md` and `docs/DataModel.md` (no
migration), the architecture diagram (no new component), OpenAPI (no
route changes), `CHANGELOG.md` (no entry for this plan's PRs).
