/**
 * The first-deployment probe (ADR-0225), a subpath of its own: only the
 * first-deployment checks in `apps/ops/src/first-deployment/` load it, and
 * neither `@app/storage` nor `@app/storage/google-cloud-storage` exports it.
 */
export {
  FIRST_DEPLOYMENT_KEY_ROOT,
  createGoogleCloudStorageProbe,
  isFirstDeploymentKey,
} from "./probe";
export type {
  ChunkAnswer,
  CreateOnlyAnswer,
  GoogleCloudStorageProbe,
  GoogleCloudStorageProbeOptions,
  PreconditionReason,
  ResumableSession,
  ResumableStart,
} from "./probe";
