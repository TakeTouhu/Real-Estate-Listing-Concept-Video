import {
  STORAGE_BYTES_PER_GB,
  type CustomerPlanKey,
  type GenerationQualityTier,
  type SubscriptionChannel,
} from "@app/domain";

/** How the Units page writes plans, qualities, channels, prices, instants and storage. */

export const PLAN_NAMES: Record<CustomerPlanKey, string> = {
  standard: "Standard",
  premium: "Premium",
  enterprise: "Enterprise",
};

/** The only quality names a customer sees: never a model or provider. */
export const QUALITY_NAMES: Record<GenerationQualityTier, string> = {
  NORMAL: "Normal",
  HIGH_QUALITY: "HQ",
};

export const CHANNEL_NAMES: Record<SubscriptionChannel, string> = {
  SALES_ASSISTED: "Paid by invoice",
  SELF_SERVICE: "Paid by card",
};

const YEN = new Intl.NumberFormat("ja-JP");

/** A tax-exclusive amount, labelled as such (ADR-0053 Decision 1). */
export function formatYenExTax(amount: number): string {
  return `¥${YEN.format(amount)} excluding tax`;
}

const JST = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** An instant in Japan time, which is where every customer is. */
export function formatJst(instant: Date): string {
  return `${JST.format(instant)} JST`;
}

/** A package as a customer sees it: "+10 Normal Units". */
export function packageName(offer: { readonly quality: GenerationQualityTier; readonly units: number }): string {
  return `+${offer.units} ${QUALITY_NAMES[offer.quality]} Units`;
}

const GB = BigInt(STORAGE_BYTES_PER_GB);

/** Gigabytes (Q14: 10^9 bytes) to one decimal, cut, never rounded up: 49.99 GB is "49.9". */
function gigabytesCut(bytes: bigint): string {
  const tenths = (bytes * 10n) / GB;
  return `${tenths / 10n}.${tenths % 10n}`;
}

/**
 * The storage usage figure (PT-5a, ADR-0204): "41.2 GB of 50 GB used (82%)".
 * Usage and its percentage are cut, never rounded up, so neither reaches the
 * cap's number or 100% before usage reaches the cap; a small usage reads
 * "0.0 GB" and "0%". The cap is the catalog's whole GB. Usage can pass the
 * cap through work already admitted (Q16, ADR-0198); the percentage then passes 100.
 */
export function formatStorageFigure(usedBytes: number, capBytes: number): string {
  const used = BigInt(usedBytes);
  const cap = BigInt(capBytes);
  const capText = cap % GB === 0n ? `${cap / GB}` : gigabytesCut(cap);
  return `${gigabytesCut(used)} GB of ${capText} GB used (${(used * 100n) / cap}%)`;
}
