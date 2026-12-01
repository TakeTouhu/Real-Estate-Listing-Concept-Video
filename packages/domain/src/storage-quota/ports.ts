/**
 * Reads an organization's storage usage in bytes (ADR-0198 Decision 1): its
 * counted photos and each video project's current delivered video, derived
 * from the rows on every read. No counter is kept. Scoped to the one
 * organization asked; another's rows never reach the figure.
 */
export interface StorageUsageReader {
  usageOf(organizationId: string): Promise<number>;
}
