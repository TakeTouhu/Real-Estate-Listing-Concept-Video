export {
  getPrismaClient,
  getRateLimitPrismaClient,
  getReadinessPrismaClient,
  getSignedInRateLimitPrismaClient,
  limitedDatabaseUrl,
  statementLimitedDatabaseUrl,
  type PrismaClient,
} from "./client";
export { createPrismaIdentityRepositories } from "./repositories";
export { createPrismaPropertyRepositories } from "./property-repositories";
export { createPrismaAnalysisRepository } from "./analysis-repositories";
export { createPrismaReviewTransaction } from "./review-transaction";
export { createPrismaStoryboardRepositories } from "./storyboard-repositories";
export { createPrismaSceneGenerationRepository } from "./generation-repositories";
export { createPrismaSceneGenerationExecutionRepository } from "./generation-execution-repository";
// Explicit, not `export *`.
//
// `admitAttemptWithin` is a within-transaction helper that assumes a lock it
// does not take, exactly like `armProviderBoundaryWithin`. Re-exporting the
// module wholesale published it from the package root, which contradicted its
// own contract: a caller reaching it through `@app/database` would be admitting
// an attempt with no request lock held. It is reachable only through a relative
// path inside this package, and a static regression proves it is absent here.
export {
  appendGenerationEvent,
  armProviderBoundaryWithin,
  createGenerationJobRepository,
  createGenerationPricingSnapshotRepository,
  createGenerationReservationRepository,
  createGenerationSceneRepository,
  createGenerationStartRepository,
  createGenerationTransitionEventRepository,
  createSceneGenerationAttemptRepository,
  createSceneGenerationRequestRepository,
} from "./orchestration-repositories";
export {
  createPaidSubmissionAuthorizationRepository,
  type PaidSubmissionAuthorizationRepositoryOptions,
} from "./paid-submission-authorization-repository";
export { createSubmissionOutcomeRepository } from "./submission-outcome-repository";
export { createReconciliationRepository } from "./reconciliation-repository";
export { createCompletionRepository } from "./completion-repository";
export { createProviderPollingContextReader } from "./provider-output-repository";
export { createMediaValidationLifecycleRepository } from "./media-validation-lifecycle-repository";
export { createValidatedSceneDeliveryRepository } from "./validated-scene-delivery-repository";
export { createAutomaticMediaRecoveryRepository } from "./media-recovery-repository";
export { createMediaFailureResolutionRepository } from "./media-failure-resolution-repository";
export { createDeliverableCompositionPlanRepository } from "./deliverable-composition-repository";
export { createDeliverableCompositionExecutionRepository } from "./deliverable-composition-execution-repository";
export { createDeliverableValidationRepository } from "./deliverable-validation-repository";
export { createAttemptFailureSettlementRepository } from "./attempt-failure-settlement-repository";
export { createFailedJobSceneClosureRepository } from "./failed-job-scene-closure-repository";
export { createJobLaunchRepository } from "./job-launch-repository";
export { createLaunchedJobEndingRepository } from "./launched-job-ending-repository";
export { createUnlaunchableJobEndingRepository } from "./unlaunchable-job-ending-repository";
export { createAttemptSubmissionRepository } from "./attempt-submission-repository";
export { createVideoProgressRepository } from "./video-progress-repository";
export {
  ENTITLEMENT_AUDIT_ACTION,
  createUnitEntitlementRepository,
} from "./unit-entitlement-repository";
export { SUBSCRIPTION_AUDIT_ACTION, createSubscriptionRepository } from "./subscription-repository";
export { createUnitPurchaseRepository } from "./unit-purchase-repository";
export { createUnitPurchaseInvoicingRepository } from "./unit-purchase-invoicing-repository";
export { createUnitPurchaseCancellationRepository } from "./unit-purchase-cancellation-repository";
export { readBillingCycleRevenueWithin } from "./billing-cycle-revenue-reader";
export { createStorageUsageReader } from "./storage-usage-reader";
export { createWorkDefectRepository } from "./work-defect-repository";
export { createWorkDefectListingRepository } from "./work-defect-listing-repository";
// `cost-admission-lock` is deliberately absent. A caller outside this package
// holding that lock would hold it without the transaction that makes it mean
// anything, and one key formula is worth nothing if it can be taken from
// somewhere this package cannot see.
export { createPrismaRateLimitStore, RATE_LIMIT_PRUNE_PER_HIT } from "./rate-limit-store";
