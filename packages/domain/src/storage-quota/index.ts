export {
  admitsUpload,
  countedPhotoBytes,
  planStorageCapBytes,
  storageStanding,
  storageUsageFromSum,
} from "./quota";
export type { StorageStanding } from "./quota";
export type { StorageUsageReader } from "./ports";
export { StorageStandingService, maySeeStorageFigure } from "./standing-service";
export type { StorageStandingDeps, StorageStandingView } from "./standing-service";
