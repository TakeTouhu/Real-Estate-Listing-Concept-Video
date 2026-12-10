/**
 * Whether a provider failure gets a free retry (ADR-0052 Decision 5, ADR-0250).
 *
 * The persistence layer reads the locked rows into {@link ServiceRetryFacts}
 * and asks this module what they decide. Pure: it counts nothing and writes
 * nothing. The step's query and Transaction K's wait must share its
 * candidate conditions (C-18, C-21; PT-21b1, PT-21c), so that a request
 * this calls no candidate is one neither offers.
 *
 * One use of the allowance is one `RETRIED` decision, that is, one retry of one
 * scene: the owner's Q2 default, not yet answered.
 */

import { AppError } from "@app/shared";
import { isTerminalAttemptState } from "../orchestration/state-machines";
import type {
  GenerationAttemptState,
  GenerationJobState,
  GenerationReservationState,
  GenerationSceneState,
  SceneGenerationRequestKind,
  SceneGenerationRequestState,
  SubmissionCertainty,
} from "../orchestration/types";
import type { PropertyStatus } from "../property/types";
import { serviceRetryAllowance, type EntitlementPlanKey } from "./allowance";

/** What a decision row records. */
export type ServiceRetryOutcome = "RETRIED" | "NOT_RETRIED";

export const SERVICE_RETRY_OUTCOMES: readonly ServiceRetryOutcome[] = ["RETRIED", "NOT_RETRIED"];

/** Why a failure was not retried (C-22). Closed codes; a `RETRIED` row has none. */
export type ServiceRetryReason =
  /** The organization's period has used its allowance. */
  | "BUDGET_EXHAUSTED"
  /** The request has used its free retries. */
  | "REQUEST_LIMIT_REACHED"
  /** The retry could not be planned or admitted now; declined, never postponed (C-23). */
  | "NOT_ADMITTED"
  /** The decision's transaction threw; a second one records this. */
  | "STEP_FAILED";

export const SERVICE_RETRY_REASONS: readonly ServiceRetryReason[] = [
  "BUDGET_EXHAUSTED",
  "REQUEST_LIMIT_REACHED",
  "NOT_ADMITTED",
  "STEP_FAILED",
];

declare const requestLimitBrand: unique symbol;

/** How many free retries one request may get, once validated. */
export type ServiceRetryRequestLimit = number & { readonly [requestLimitBrand]: "ServiceRetryRequestLimit" };

/**
 * Validate the per-request limit. Required and never defaulted: its value is
 * the owner's Q3, not yet answered.
 */
export function serviceRetryRequestLimit(value: number): ServiceRetryRequestLimit {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AppError("VALIDATION_FAILED", "The free-retry limit per request must be an integer of at least 1");
  }
  return value as ServiceRetryRequestLimit;
}

/** The rows a decision reads, under the locks the persistence layer took. */
export interface ServiceRetryFacts {
  readonly requestKind: SceneGenerationRequestKind;
  readonly requestState: SceneGenerationRequestState;
  /**
   * Anything delivered: the request's `deliveredAt`, a delivered request named
   * by the scene, or a deliverable held by the job (K's `INITIAL` shape).
   */
  readonly requestDelivered: boolean;
  /**
   * Every attempt of the request, newest last. `null` is a row with no
   * orchestration state, which has not ended, as in K's query.
   */
  readonly attemptStates: readonly (GenerationAttemptState | null)[];
  readonly newestAttemptCertainty: SubmissionCertainty | null;
  readonly sceneState: GenerationSceneState;
  readonly jobState: GenerationJobState;
  /** `null` when the job has no reservation. */
  readonly reservationState: GenerationReservationState | null;
  readonly propertyStatus: PropertyStatus;
  /** Another scene of the job is one Transaction K can fail now. */
  readonly siblingSettleable: boolean;
  /** A decision already exists for the newest attempt. */
  readonly newestAttemptDecided: boolean;
  /** The plan the reservation's period froze; `null` when it has no period. */
  readonly periodPlanKey: EntitlementPlanKey | null;
  /** `RETRIED` decisions of the organization in that period. */
  readonly periodRetried: number;
  /** `RETRIED` decisions of the request. */
  readonly requestRetried: number;
}

export type ServiceRetryVerdict =
  /** Not a candidate any more: write nothing. */
  | { readonly kind: "NOT_A_CANDIDATE" }
  /** Admit a new attempt; a refusal is `NOT_ADMITTED`. */
  | { readonly kind: "ADMIT" }
  | { readonly kind: "DECLINE"; readonly reason: "REQUEST_LIMIT_REACHED" | "BUDGET_EXHAUSTED" };

/** C-17 and C-18: an initial request whose newest attempt failed retryably, undecided. */
export function isServiceRetryCandidate(facts: ServiceRetryFacts): boolean {
  const newest = facts.attemptStates.at(-1);
  return (
    facts.requestKind === "INITIAL" &&
    facts.requestState === "GENERATING" &&
    !facts.requestDelivered &&
    newest === "FAILED_RETRYABLE" &&
    facts.attemptStates.every((state) => state !== null && isTerminalAttemptState(state)) &&
    facts.newestAttemptCertainty !== null &&
    facts.newestAttemptCertainty !== "SUBMISSION_UNKNOWN" &&
    facts.sceneState === "GENERATING" &&
    facts.jobState === "GENERATING" &&
    facts.reservationState === "RESERVED" &&
    facts.propertyStatus !== "DELETED" &&
    !facts.siblingSettleable &&
    !facts.newestAttemptDecided &&
    facts.periodPlanKey !== null
  );
}

/** Validate the limit, then decide in the plan's order: candidate, the request's limit, the allowance. */
export function decideServiceRetry(
  facts: ServiceRetryFacts,
  requestLimit: ServiceRetryRequestLimit,
): ServiceRetryVerdict {
  const limit = serviceRetryRequestLimit(requestLimit);
  if (!isServiceRetryCandidate(facts) || facts.periodPlanKey === null) return { kind: "NOT_A_CANDIDATE" };
  if (!isCount(facts.periodRetried) || !isCount(facts.requestRetried)) {
    throw new AppError("INTERNAL_ERROR", "A free-retry count is not a whole number");
  }
  if (facts.requestRetried >= limit) return { kind: "DECLINE", reason: "REQUEST_LIMIT_REACHED" };
  if (facts.periodRetried >= serviceRetryAllowance(facts.periodPlanKey)) {
    return { kind: "DECLINE", reason: "BUDGET_EXHAUSTED" };
  }
  return { kind: "ADMIT" };
}

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
