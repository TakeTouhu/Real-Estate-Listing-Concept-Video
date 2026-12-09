import type {
  AttemptSubmissionReport,
  DeliverableValidationRunReport,
  JobLaunchReport,
  MediaFailureResolutionReport,
  MediaValidationRunReport,
  ProviderOutputBatchReport,
} from "@app/domain";

/**
 * How each step's report is counted (ADR-0108 Decision 4), for the development pipeline command and the production
 * worker's pass alike (ADR-0245): the tables moved here from the command unchanged, typed from the domain's reports.
 */

/** What one pass did: rows it moved, and items it could not handle. */
export interface PassCount {
  readonly changed: number;
  readonly failed: number;
}

/**
 * How an item's outcome counts (ADR-0108 Decision 4): a row this pass moved,
 * an item it could not move and will offer again, or neither (still at the
 * provider, already done, held by another worker, not yet due, or waiting
 * for another job to move first).
 */
type Tally = "CHANGED" | "FAILED" | "NEITHER";

// Each step's report, as its runner returns it.
type LaunchOutcome = JobLaunchReport["outcomes"][number]["outcome"];
type SubmissionOutcome = AttemptSubmissionReport["outcomes"][number]["outcome"];
type ProviderOutputKind = ProviderOutputBatchReport["results"][number];
type MediaValidationKind = MediaValidationRunReport["outcomes"][number]["outcome"]["kind"];
type ResolutionOutcome = MediaFailureResolutionReport["outcomes"][number]["result"];
type FinalValidationKind = DeliverableValidationRunReport["outcomes"][number]["outcome"]["kind"];

// Each table names every kind its step can report, so a kind added or renamed
// does not compile until it is counted.
const LAUNCH: Readonly<Record<Exclude<LaunchOutcome["kind"], "NOT_LAUNCHABLE">, Tally>> = {
  LAUNCHED: "CHANGED",
  ENDED: "CHANGED",
  AT_LIMIT: "NEITHER",
  NOT_NEXT: "NEITHER",
  SAME_REQUEST_RUNNING: "NEITHER",
  NO_SUBSCRIPTION: "FAILED",
  NOT_PLANNED: "FAILED",
  NOT_ENDED: "FAILED",
  FAILED: "FAILED",
};
const NOT_LAUNCHABLE: Readonly<Record<Extract<LaunchOutcome, { kind: "NOT_LAUNCHABLE" }>["reason"], Tally>> = {
  // Launched or ended by another writer.
  NOT_WAITING: "NEITHER",
  // The runner ends these two at once; either reaching the command means a job that should have moved.
  PROPERTY_DELETED: "FAILED",
  SHAPE_CONFLICT: "FAILED",
  FACTS_CHANGED: "FAILED",
};
const SUBMISSION: Readonly<Record<Exclude<SubmissionOutcome["kind"], "NOT_SENT">, Tally>> = {
  SENT: "CHANGED",
  ENDED: "CHANGED",
  MOVED: "NEITHER",
  NOT_PREPARED: "FAILED",
  NOT_AUTHORIZED: "FAILED",
  FAILED: "FAILED",
};
const NOT_SENT: Readonly<Record<Extract<SubmissionOutcome, { kind: "NOT_SENT" }>["reason"], Tally>> = {
  JOB_ENDING: "NEITHER",
  PASS_STOPPED: "NEITHER",
  PROPERTY_NOT_DELETED: "NEITHER",
  SOURCE_URL_STALE: "FAILED",
  OTHER_PROVIDER: "FAILED",
};
export const PROVIDER_OUTPUT: Readonly<Record<ProviderOutputKind, Tally>> = {
  PROVIDER_COMPLETION_APPLIED: "CHANGED",
  OUTPUT_VERIFIED: "CHANGED",
  STILL_PROCESSING: "NEITHER",
  PROVIDER_COMPLETION_REPLAYED: "NEITHER",
  INGESTION_ALREADY_CLAIMED: "NEITHER",
  OUTPUT_VERIFICATION_REPLAYED: "NEITHER",
  ALREADY_VERIFIED: "NEITHER",
  ATTEMPT_NOT_FOUND: "NEITHER",
  ATTEMPT_NOT_APPLICABLE: "NEITHER",
  LOST_CONCURRENCY: "NEITHER",
  OUTPUT_LOCATOR_UNAVAILABLE: "FAILED",
  TRANSFER_RETRYABLE_FAILURE: "FAILED",
  TRANSFER_SOURCE_FAILED: "FAILED",
  STATUS_SOURCE_FAILED: "FAILED",
  STATUS_OBSERVATION_MALFORMED: "FAILED",
  TRANSFER_OUTCOME_MALFORMED: "FAILED",
  PROVIDER_REALITY_CONFLICT: "FAILED",
  ATTEMPT_CONTEXT_INVALID: "FAILED",
};
export const MEDIA_VALIDATION: Readonly<Record<MediaValidationKind, Tally>> = {
  VALID: "CHANGED",
  INVALID_MEDIA: "CHANGED",
  INTEGRITY_MISMATCH: "CHANGED",
  NOT_CLAIMED: "NEITHER",
  ALREADY_TERMINAL: "NEITHER",
  NOT_ELIGIBLE: "NEITHER",
  LOST: "NEITHER",
  // Not read this time; checked again after its delay.
  RELEASED: "FAILED",
};
export const FINAL_VALIDATION: Readonly<Record<FinalValidationKind, Tally>> = {
  PUBLISHED_AND_CONSUMED: "CHANGED",
  PUBLISHED_AS_REPLACEMENT: "CHANGED",
  PROPERTY_DELETED: "CHANGED",
  INVALID_MEDIA: "CHANGED",
  INTEGRITY_MISMATCH: "CHANGED",
  NOT_PUBLISHABLE: "NEITHER",
  ALREADY_PUBLISHED: "NEITHER",
  NOT_CLAIMABLE: "NEITHER",
  ALREADY_TERMINAL: "NEITHER",
  NOT_ELIGIBLE: "NEITHER",
  NOT_FOUND: "NEITHER",
  LOST: "NEITHER",
  RELEASED: "FAILED",
  FAILED: "FAILED",
};

export function launchTally(outcome: LaunchOutcome): Tally {
  return outcome.kind === "NOT_LAUNCHABLE" ? NOT_LAUNCHABLE[outcome.reason] : LAUNCH[outcome.kind];
}

export function submissionTally(outcome: SubmissionOutcome): Tally {
  return outcome.kind === "NOT_SENT" ? NOT_SENT[outcome.reason] : SUBMISSION[outcome.kind];
}

export function resolutionTally(result: ResolutionOutcome): Tally {
  switch (result.kind) {
    case "RECOVERY":
      return result.outcome.kind === "ADMITTED" ? "CHANGED" : "NEITHER";
    case "SETTLEMENT":
      return result.outcome.kind === "SETTLED" ? "CHANGED" : "NEITHER";
    case "RECONCILED":
    case "RESOLVED":
      return "CHANGED";
    // No retry could be planned now; offered again after its delay.
    case "DEFERRED":
      return "FAILED";
    case "SKIPPED":
      return "NEITHER";
  }
}

export function tally(tallies: readonly Tally[]): PassCount {
  return {
    changed: tallies.filter((entry) => entry === "CHANGED").length,
    failed: tallies.filter((entry) => entry === "FAILED").length,
  };
}
