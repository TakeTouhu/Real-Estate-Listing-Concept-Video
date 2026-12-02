-- PT-9d1 — the Enterprise agreed monthly amount (ADR-0208).
--
--   organization_subscriptions.agreedMonthlyAmountYenExTax
--       the monthly amount agreed in an Enterprise contract, whole yen,
--       tax-exclusive, written once with the subscription (ADR-0093
--       Decision 2)
--
-- Additive only, and nullable: every existing row keeps NULL, and an
-- Enterprise row with no amount stays allowed, since ADR-0093 says a cycle
-- with no recorded amount stays unknown. The command requires the amount
-- for a new Enterprise row and refuses it for the other plans; the lowest
-- amount it accepts (1 yen, ADR-0207 Q2(b)) is the domain's, not the
-- database's. No existing row is read, updated or deleted, and migrations
-- 0 through 37 are not touched. No explicit transaction and no
-- CONCURRENTLY (ADR-0193).
--
-- The CHECKs cannot be expressed in Prisma, so the schema drift check does
-- not see them.

-- AlterTable
ALTER TABLE "organization_subscriptions" ADD COLUMN     "agreedMonthlyAmountYenExTax" INTEGER;

-- One statement, so the new column is checked in one pass.
ALTER TABLE "organization_subscriptions"
  ADD CONSTRAINT "organization_subscriptions_agreed_amount_plan_check"
    CHECK ("agreedMonthlyAmountYenExTax" IS NULL OR "planKey" = 'ENTERPRISE'),
  ADD CONSTRAINT "organization_subscriptions_agreed_amount_check"
    CHECK ("agreedMonthlyAmountYenExTax" IS NULL OR "agreedMonthlyAmountYenExTax" >= 0);
