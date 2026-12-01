import type { PropertyRepository } from "../property/ports";
import { countedPhotoBytes } from "../storage-quota/quota";
import type { StorageUsageReader } from "../storage-quota/ports";
import type { InMemoryMediaAssetRepository } from "./in-memory-property";

/** A video project's current delivered video, as the usage read finds it (ADR-0198 Decision 1). */
export interface InMemoryCurrentVideo {
  readonly organizationId: string;
  readonly propertyId: string;
  /** The composition's `outputSizeBytes`; NULL counts 0. */
  readonly sizeBytes: number | null;
}

/**
 * The storage usage read over the in-memory photos and Properties, with the
 * delivered videos set directly. Videos are kept by project id, so a project
 * has one, as the Prisma reader's `DISTINCT ON` keeps the newest job's.
 */
export class InMemoryStorageUsageReader implements StorageUsageReader {
  readonly currentVideos = new Map<string, InMemoryCurrentVideo>();

  constructor(
    private readonly assets: InMemoryMediaAssetRepository,
    private readonly properties: Pick<PropertyRepository, "findById">,
  ) {}

  async usageOf(organizationId: string, excludingAssetId?: string): Promise<number> {
    let usage = 0;
    for (const asset of this.assets.rowsOf(organizationId)) {
      if (asset.id === excludingAssetId) continue;
      const property = await this.properties.findById(organizationId, asset.propertyId);
      if (property !== null) usage += countedPhotoBytes(asset, property.status);
    }
    for (const video of this.currentVideos.values()) {
      if (video.organizationId !== organizationId) continue;
      const property = await this.properties.findById(organizationId, video.propertyId);
      if (property !== null && property.status !== "DELETED") usage += video.sizeBytes ?? 0;
    }
    return usage;
  }
}
