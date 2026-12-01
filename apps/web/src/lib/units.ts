import { StorageStandingService, UnitsOverviewService } from "@app/domain";
import {
  createStorageUsageReader,
  createSubscriptionRepository,
  createUnitEntitlementRepository,
  createUnitPurchaseRepository,
  getPrismaClient,
} from "@app/database";
import { getIdentityServices } from "./identity";

let overview: UnitsOverviewService | undefined;
let storage: StorageStandingService | undefined;

/**
 * What an organization has left to generate with (ADR-0066 Decision 3).
 * Server-only. It reads the subscription, the Unit ledger and the period's
 * purchases, and writes nothing.
 */
export function getUnitsOverviewService(): UnitsOverviewService {
  if (overview) return overview;
  const prisma = getPrismaClient();
  overview = new UnitsOverviewService({
    identity: getIdentityServices().deps,
    subscriptions: createSubscriptionRepository(prisma),
    ledger: createUnitEntitlementRepository(prisma),
    purchases: createUnitPurchaseRepository(prisma),
  });
  return overview;
}

/**
 * The storage usage figure on the Units page (PT-5a, ADR-0204). Server-only.
 * It reads the subscription and the uploads' usage statement outside any
 * transaction, without the organization's lock, and writes nothing.
 */
export function getStorageStandingService(): StorageStandingService {
  if (storage) return storage;
  const prisma = getPrismaClient();
  storage = new StorageStandingService({
    identity: getIdentityServices().deps,
    subscriptions: createSubscriptionRepository(prisma),
    usage: createStorageUsageReader(prisma),
  });
  return storage;
}
