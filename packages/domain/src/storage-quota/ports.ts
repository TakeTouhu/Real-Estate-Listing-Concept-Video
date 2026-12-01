/**
 * Reads an organization's storage usage in bytes (ADR-0198 Decision 1): its
 * counted photos and each video project's current delivered video, derived
 * from the rows on every read. No counter is kept. Scoped to the one
 * organization asked; another's rows never reach the figure.
 */
export interface StorageUsageReader {
  /**
   * `excludingAssetId` leaves out that one photo's row, exactly what the read counts for it, and nothing else. Only
   * the admission at `READY` asks for it (ADR-0201): its photo is summed at its final size, not beside its own
   * declared size.
   */
  usageOf(organizationId: string, excludingAssetId?: string): Promise<number>;
}
