/**
 * The dormant deliverable-validation and publication runner.
 *
 * Coordinates two collaborators that must never be merged:
 *
 * ```text
 * repository   database work only, in short transactions
 * validator    S3 read, temp materialization, ffprobe
 * this runner  the order in which those two are allowed to happen
 * ```
 *
 * ## The ordering this class exists to guarantee
 *
 * ```text
 * claim (tx opens, tx closes)
 *   → validate()                 no transaction open, no row lock held
 *     → finalize (tx opens, tx closes)
 *       → publish  (Transaction G: tx opens, tx closes)
 * ```
 *
 * The validator streams a composed deliverable — hundreds of megabytes — and then
 * launches a subprocess. Holding a row lock and a pooled connection across that
 * would let one slow object-store read exhaust the pool for work that is not
 * touching the database at all. The repository port takes no callback, so this
 * ordering is structural rather than a convention.
 *
 * Transaction G is the *last* step and a separate commit on purpose. It takes the
 * entitlement lock, and an entitlement lock held across a download is contention
 * with every cost workflow in the system.
 *
 * ## What a non-`VALID` verdict does here
 *
 * The repository settles the job in the verdict's own commit (ADR-0082): an
 * initial generation fails and its Unit is released, so no Unit is consumed for a
 * video that was never delivered; a replacement returns the job to
 * `DELIVERABLE_READY` and the customer's pointer does not move, so a video they
 * already hold is never lost to one that could not be validated. The runner hands
 * over its transition context for those events and decides nothing about them.
 *
 * Transaction G settles a first video the same way when its Property was deleted
 * (ADR-0103), and the runner reports its answer, `PROPERTY_DELETED`, unchanged.
 *
 * ## A usable video that is not the planned one
 *
 * A `VALID` answer from the validator says the bytes are a usable video. It is
 * then compared with the claim's plan, the composition's frozen frame size and
 * the job's admitted length, and a video of another size or length is
 * finalized `INVALID_MEDIA` rather than `VALID`, with the reason the repository
 * derives from its own read of the plan (ADR-0081).
 *
 * ## One bad candidate never poisons the batch
 *
 * `runOnce` isolates each candidate: a thrown defect is reported as that
 * candidate's `FAILED` outcome and the sweep goes on (ADR-0080). `runOne` throws
 * it to its caller.
 *
 * ## Dormant
 *
 * Two assemblies construct this runner, and two commands call its `runOnce`:
 * the development pipeline command, on the test provider only, and the
 * production worker's one pass (ADR-0245), which no production start reaches
 * until a route exists (ADR-0237). Nothing schedules it. Its tests drive it with
 * fakes and against a real database.
 */

import {
  parseManagedOutputMediaValidationOutcome,
  type ManagedOutputMediaValidationOutcome,
} from "../provider-output/media-validation";
import {
  DEFAULT_DELIVERABLE_VALIDATION_LEASE_MS,
  DEFAULT_DELIVERABLE_VALIDATION_RETRY_DELAY_MS,
  DeliverableValidationDefect,
  type DeliverableValidationDefectCode,
  validateDeliverableValidationBatchLimit,
  validateDeliverableValidationLeaseMs,
  validateDeliverableValidationRetryDelayMs,
} from "./durable";
import { deliverableOffPlanReason } from "./plan";
import {
  DeliverableSettlementDefect,
  type DeliverableSettlementDefectCode,
} from "../deliverable-settlement/settlement";
import type {
  DeliverableMediaValidationPort,
  DeliverableValidationClaim,
  DeliverableValidationLeaseTokenFactory,
  DeliverableValidationPublicationTarget,
  DeliverableValidationRepository,
} from "./ports";
import type { TransitionContext } from "../orchestration/ports";
import { offerWorkDefect, type WorkDefect, type WorkDefectRecorder } from "../work-defect/work-defect";

/**
 * What one attempt at one deliverable version did. Closed and application-owned.
 *
 * The two published arms are distinct because they are different business facts:
 * one spent a customer's unit, the other replaced a video they had already paid
 * for. A caller that cannot tell them apart cannot report either honestly.
 */
export type DeliverableValidationRunOutcome =
  | { readonly kind: "PUBLISHED_AND_CONSUMED" }
  | { readonly kind: "PUBLISHED_AS_REPLACEMENT" }
  | { readonly kind: "ALREADY_PUBLISHED" }
  /** Validated, but the job moved on before publication. Ordinary. */
  | { readonly kind: "NOT_PUBLISHABLE" }
  /** Validated, and its Property deleted: the job failed and its Unit was released (ADR-0103). */
  | { readonly kind: "PROPERTY_DELETED" }
  /** Terminal verdict written and its job settled (ADR-0082). Nothing published. */
  | { readonly kind: "INVALID_MEDIA" }
  | { readonly kind: "INTEGRITY_MISMATCH" }
  /** Returned to `PENDING`. Not a verdict. */
  | { readonly kind: "RELEASED" }
  /** Another worker owns it, or it is not yet due. */
  | { readonly kind: "NOT_CLAIMABLE" }
  /** A terminal non-`VALID` verdict already exists. */
  | { readonly kind: "ALREADY_TERMINAL" }
  | { readonly kind: "NOT_ELIGIBLE" }
  | { readonly kind: "NOT_FOUND" }
  /** Claimed and finalized, but the write matched zero rows — reclaimed. */
  | { readonly kind: "LOST" }
  /**
   * `runOnce` only: something threw, the attempt stopped and the sweep went on.
   * The code is kept when it was one of this module's defects or a settlement
   * defect of a terminal verdict (ADR-0082), and nothing else about the error
   * is: a database or adapter error's text is not this report's to carry.
   * `runOne` throws instead, unchanged.
   */
  | {
      readonly kind: "FAILED";
      readonly code: DeliverableValidationDefectCode | DeliverableSettlementDefectCode | null;
    };

export interface DeliverableValidationRunReport {
  readonly claimed: number;
  readonly outcomes: readonly {
    readonly deliverableVersionId: string;
    readonly outcome: DeliverableValidationRunOutcome;
  }[];
}

export interface DeliverableValidationConfig {
  /** Default {@link DEFAULT_DELIVERABLE_VALIDATION_LEASE_MS}. */
  readonly leaseMs?: number;
  /** Default {@link DEFAULT_DELIVERABLE_VALIDATION_RETRY_DELAY_MS}. */
  readonly retryDelayMs?: number;
}

export interface DeliverableValidationDeps {
  readonly repository: DeliverableValidationRepository;
  readonly validator: DeliverableMediaValidationPort;
  readonly clock: () => number;
  readonly leaseTokens: DeliverableValidationLeaseTokenFactory;
  /** Records a defect `runOnce` caught (ADR-0244); without one, nothing is recorded. */
  readonly recorder?: WorkDefectRecorder;
}

/**
 * Outcome kinds not counted as claimed: nothing was claimed and nothing was
 * attempted, or something threw, which is counted by its own kind as
 * composition's sweep counts it.
 */
const UNCLAIMED_KINDS: readonly DeliverableValidationRunOutcome["kind"][] = [
  "NOT_CLAIMABLE",
  "ALREADY_TERMINAL",
  "NOT_ELIGIBLE",
  "NOT_FOUND",
  "FAILED",
];

export class DeliverableValidationRunner {
  readonly #repository: DeliverableValidationRepository;
  readonly #validator: DeliverableMediaValidationPort;
  readonly #clock: () => number;
  readonly #leaseTokens: DeliverableValidationLeaseTokenFactory;
  readonly #recorder: WorkDefectRecorder | undefined;
  readonly #leaseMs: number;
  readonly #retryDelayMs: number;

  constructor(config: DeliverableValidationConfig, deps: DeliverableValidationDeps) {
    this.#leaseMs = validateDeliverableValidationLeaseMs(
      config.leaseMs ?? DEFAULT_DELIVERABLE_VALIDATION_LEASE_MS,
    );
    this.#retryDelayMs = validateDeliverableValidationRetryDelayMs(
      config.retryDelayMs ?? DEFAULT_DELIVERABLE_VALIDATION_RETRY_DELAY_MS,
    );
    this.#repository = deps.repository;
    this.#validator = deps.validator;
    this.#clock = deps.clock;
    this.#leaseTokens = deps.leaseTokens;
    this.#recorder = deps.recorder;
  }

  /**
   * One bounded pass.
   *
   * Each deliverable version is attempted at most once, because the candidate
   * listing is unique by version and nothing re-queues within a pass: a row
   * released to `PENDING` here becomes eligible on a later pass, after its retry
   * delay, not immediately in this loop.
   */
  async runOnce(limit: number, context: TransitionContext): Promise<DeliverableValidationRunReport> {
    const bounded = validateDeliverableValidationBatchLimit(limit);
    const candidates = await this.#repository.findValidationCandidates({
      now: this.#clock(),
      limit: bounded,
    });

    const outcomes: {
      deliverableVersionId: string;
      outcome: DeliverableValidationRunOutcome;
    }[] = [];
    let claimed = 0;
    for (const candidate of candidates) {
      let outcome: DeliverableValidationRunOutcome;
      try {
        outcome = await this.#runOne(
          candidate.organizationId,
          candidate.deliverableVersionId,
          context,
        );
      } catch (error: unknown) {
        // Isolated on purpose, as composition's sweep is (ADR-0050). A VALID row
        // Transaction G refuses is offered first on every pass, so without this
        // one defect would stop every other deliverable in the batch from ever
        // being published (ADR-0080).
        outcome = {
          kind: "FAILED",
          code:
            error instanceof DeliverableValidationDefect ||
            error instanceof DeliverableSettlementDefect
              ? error.code
              : null,
        };
        // Any transaction of the failed step has ended; the record is its own write (ADR-0244).
        await offerWorkDefect(
          this.#recorder,
          {
            organizationId: candidate.organizationId,
            step: "DELIVERABLE_VALIDATION",
            subjectId: candidate.deliverableVersionId,
          },
          validationDefectOf(error),
        );
      }
      if (!UNCLAIMED_KINDS.includes(outcome.kind)) claimed += 1;
      outcomes.push({ deliverableVersionId: candidate.deliverableVersionId, outcome });
    }
    return { claimed, outcomes };
  }

  async runOne(
    organizationId: string,
    deliverableVersionId: string,
    context: TransitionContext,
  ): Promise<DeliverableValidationRunOutcome> {
    return this.#runOne(organizationId, deliverableVersionId, context);
  }

  async #runOne(
    organizationId: string,
    deliverableVersionId: string,
    context: TransitionContext,
  ): Promise<DeliverableValidationRunOutcome> {
    // ---- 1. Claim. One short transaction, no external I/O inside it. -------
    const now = this.#clock();
    const claimed = await this.#repository.claimDeliverableValidation({
      organizationId,
      deliverableVersionId,
      now,
      leaseToken: this.#leaseTokens.next(),
      leaseExpiresAt: now + this.#leaseMs,
    });

    switch (claimed.kind) {
      case "NOT_CLAIMABLE":
      case "ALREADY_TERMINAL":
      case "NOT_ELIGIBLE":
      case "NOT_FOUND":
        return { kind: claimed.kind };
      case "ALREADY_VALID":
        // The verdict survived a crash and the publication did not happen. No
        // lease is taken and nothing is re-validated: the bytes were already
        // proved usable, the receipt is frozen, and Transaction G is idempotent.
        return this.#publish(claimed.publication, context);
      case "CLAIMED":
        break;
    }
    const claim = claimed.claim;

    // ---- 2. Validate. No transaction is open here, by construction. --------
    let raw: unknown;
    try {
      raw = await this.#validator.validateDeliverable({
        deliverableKey: claim.outputStorageKey,
        expectedReceipt: claim.expectedReceipt,
      });
    } catch {
      // A thrown validator is not evidence about the media. The lease is handed
      // back so the row is retried rather than stranded in `RUNNING` until
      // expiry, and only a fixed application-owned defect leaves this method —
      // never the adapter's own error, its message, or its `cause`.
      await this.#releaseQuietly(claim);
      throw new DeliverableValidationDefect("VALIDATOR_FAILED");
    }

    // Read the adapter's value exactly once, through the single existing
    // authority. No second parser is introduced, and the raw value is never
    // consulted again — a stateful getter that answers once and then changes
    // cannot make the dispatch below disagree with the validation above.
    const outcome: ManagedOutputMediaValidationOutcome | null =
      parseManagedOutputMediaValidationOutcome(raw);
    if (outcome === null) {
      await this.#releaseQuietly(claim);
      throw new DeliverableValidationDefect("VALIDATOR_RESULT_MALFORMED");
    }

    // ---- 3. Finalize. Another short transaction. ---------------------------
    const validatedAt = this.#clock();
    switch (outcome.kind) {
      case "VALID": {
        // Usable media, but is it the video that was planned? A wrong size or
        // length is the composer's mistake, and a verdict, not a retry.
        const offPlan = deliverableOffPlanReason(outcome.facts, claim.plannedMedia);
        if (offPlan !== null) {
          // The facts, not the reason: the repository derives the reason from
          // its own locked read of the plan before it condemns anything.
          const refused = await this.#repository.finalizeOffPlan({
            claim,
            facts: outcome.facts,
            validatedAt,
            context,
          });
          return refused.kind === "LEASE_LOST" ? { kind: "LOST" } : { kind: "INVALID_MEDIA" };
        }
        const written = await this.#repository.finalizeValid({
          claim,
          facts: outcome.facts,
          validatedAt,
          context,
        });
        if (written.kind === "LEASE_LOST") return { kind: "LOST" };
        // ---- 4. Transaction G. A third short transaction. -----------------
        return this.#publish(written.publication, context);
      }
      case "INVALID_MEDIA": {
        const written = await this.#repository.finalizeInvalidMedia({
          claim,
          reason: outcome.reason,
          validatedAt,
          context,
        });
        return written.kind === "LEASE_LOST" ? { kind: "LOST" } : { kind: "INVALID_MEDIA" };
      }
      case "INTEGRITY_MISMATCH": {
        const written = await this.#repository.finalizeIntegrityMismatch({
          claim,
          validatedAt,
          context,
        });
        return written.kind === "LEASE_LOST" ? { kind: "LOST" } : { kind: "INTEGRITY_MISMATCH" };
      }
      case "RETRYABLE_FAILURE": {
        // Not a verdict — the absence of one. No durable terminal state, no job,
        // reservation or pointer change: a storage hiccup must never become a
        // permanent record that a customer's deliverable is unusable.
        const released = await this.#repository.deferValidation({
          claim,
          nextAttemptAt: validatedAt + this.#retryDelayMs,
        });
        return released.kind === "LEASE_LOST" ? { kind: "LOST" } : { kind: "RELEASED" };
      }
    }
  }

  /** Transaction G, with its outcome carried through unchanged. */
  async #publish(
    publication: DeliverableValidationPublicationTarget,
    context: TransitionContext,
  ): Promise<DeliverableValidationRunOutcome> {
    const published = await this.#repository.publishDeliverable({
      publication,
      publishedAt: this.#clock(),
      context,
    });
    return { kind: published.kind };
  }

  /**
   * Hand the lease back, best effort.
   *
   * Used on the defect paths, where a release failure must not replace the
   * defect the caller needs to see. Losing the release is harmless: the lease
   * expires and the row is reclaimed.
   */
  async #releaseQuietly(claim: DeliverableValidationClaim): Promise<void> {
    try {
      await this.#repository.deferValidation({
        claim,
        nextAttemptAt: this.#clock() + this.#retryDelayMs,
      });
    } catch {
      // Best effort; nothing in scope to leak.
    }
  }
}

/** The family and code of an error the final validation records: its own defect or the settlement's; else none. */
function validationDefectOf(error: unknown): WorkDefect | null {
  if (error instanceof DeliverableValidationDefect) return { family: "DELIVERABLE_VALIDATION", code: error.code };
  if (error instanceof DeliverableSettlementDefect) return { family: "DELIVERABLE_SETTLEMENT", code: error.code };
  return null;
}
