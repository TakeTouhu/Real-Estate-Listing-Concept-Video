import type { UnitPurchaseSales } from "@app/domain";
import type { ServerEnv } from "@app/shared";

/**
 * Whether this process sells additional Units (PT-9e, ADR-0210): never in
 * production until generation is activated, the owner's answer Q7 of
 * 2026-12-02 (ADR-0207), with no break-glass.
 *
 * Production is decided as the test provider's route decides it, by the
 * configured or the ambient `NODE_ENV`, neither vouching for the other
 * (ADR-0150 Decision 2): where that route is refused there is no generation,
 * so nothing to spend a Unit on. No setting opens sales; reopening them is a
 * code change, made with the owner's yes once paid activation is authorized.
 */
export function unitPurchaseSales(env: Pick<ServerEnv, "NODE_ENV">): UnitPurchaseSales {
  return env.NODE_ENV === "production" || process.env.NODE_ENV === "production" ? "CLOSED" : "OPEN";
}
