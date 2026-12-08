/**
 * The first-deployment probe (ADR-0225), a subpath of its own: only the
 * first-deployment checks in `apps/ops/src/first-deployment/` load it, and
 * neither `@app/storage` nor `@app/storage/google-cloud-storage` exports it.
 */
export {
  BUCKET_PERMISSIONS,
  FIRST_DEPLOYMENT_KEY_ROOT,
  createGoogleCloudStorageProbe,
  isFirstDeploymentKey,
} from "./probe";
export type {
  BucketPermission,
  ChunkAnswer,
  CreateOnlyAnswer,
  GoogleCloudStorageProbe,
  GoogleCloudStorageProbeOptions,
  ObjectFields,
  PinnedRead,
  PreconditionReason,
  RefusalReason,
  ResumableSession,
  ResumableStart,
} from "./probe";
export type { TokenFacts, TokenScopeWord } from "../access-token";
