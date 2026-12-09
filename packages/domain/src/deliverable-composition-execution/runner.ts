/**
 * The bounded composition-execution coordinator.
 *
 * One pass: discover a bounded batch, and for each candidate claim → the Clean
 * Master → the customer's video → finalize, or defer or block with a closed
 * code. It does not loop, sleep, schedule itself, own a timer or construct
 * anything. The development pipeline command and the production worker's one
 * pass (ADR-0245) call it; no production start reaches that pass until a route
 * exists (ADR-0237), and nothing schedules it.
 *
 * ## The master before the video (ADR-0078)
 *
 * Under profile v2 the scenes become the overlay-free Clean Master, stored
 * first-wins at its internal key, and the customer's video is made from a copy
 * of the **stored** master, with the disclosure the version's mode requires laid
 * over it. So every video is made from the master a later recomposition will
 * read, even when another attempt stored that master first, and the transaction
 * that records the video's receipt records the master's in the same commit.
 *
 * A stored master is reused, never encoded again: the scenes are fetched only
 * when nothing is at the master's key, and released as soon as it is stored.
 *
 * ## Why the ordering is what it is
 *
 * The claim is a short transaction that ends *before* any external work starts,
 * and the finalize is another short transaction that starts *after* all of it
 * finishes. Between them the worker holds a lease and no database resources.
 * Holding a transaction across a multi-gigabyte download and a twenty-minute
 * encode would pin a pooled connection for the whole encode and make one slow
 * deliverable a database-wide outage.
 *
 * ## Duplicate execution is designed for, not prevented
 *
 * A lease can expire under a healthy worker, so two workers may compose the same
 * deliverable. That is safe by construction rather than by luck: the plan and
 * the profile are immutable, so both produce the same intended video; canonical
 * publication is first-wins, so the second never overwrites the first; and
 * finalize is guarded by lease token and row version, so only one writes the
 * receipt. The loser's work is wasted, never wrong.
 *
 * ## Convergence after a publication, without a heartbeat
 *
 * Wasted work is acceptable; *unbounded* wasted work is not. A worker whose
 * lease expired mid-encode can still publish, because publication does not
 * consult the lease — and the composer timeout is configured independently of
 * the lease, so each replacement can outlive its own lease in turn and be
 * superseded before it finalizes. Left alone, that row stays `RUNNING` forever
 * while the deliverable already exists.
 *
 * So every claim reads the canonical key before fetching a single source. If
 * bytes are there, this pass reads the master's receipt, finalizes against both
 * and composes nothing. It does not make duplicate execution impossible — work
 * before the first publication can still be thrown away — it makes recovery
 * after publication cost two reads instead of two encodes, which is what a
 * heartbeat would otherwise have been introduced to achieve.
 *
 * ## One bad candidate never poisons the batch
 *
 * Each candidate is isolated. A defect thrown while executing one is recorded in
 * the report and the sweep continues, because a single inconsistent plan must
 * not stop every other deliverable in the batch from being composed.
 *
 * ## Deterministic refusals are proved before any adapter runs
 *
 * Two facts about a claim are decidable from frozen numbers alone: whether the
 * plan's source bytes fit the worker's budget, and whether the frozen scene
 * durations sum to the length the job was admitted for. Both are checked
 * immediately after the claim and **before the materializer, composer or
 * publisher is touched**, and both end in `BLOCKED`.
 *
 * Checking them first is not an optimization. Downloading gigabytes to discover
 * arithmetic that was already knowable wastes a worker; deferring the answer
 * instead of blocking on it produces an automatic infinite retry that fails
 * identically every five minutes and tells nobody.
 *
 * ## A block settles the job (ADR-0082)
 *
 * `BLOCKED` means this cycle will produce no video, so the repository settles
 * the job in the block's own commit: an initial generation fails and its Unit is
 * released, and a replacement returns to the video the customer already holds.
 * This coordinator only reports the block; it never settles anything itself.
 */

import { randomId } from "@app/shared";
import {
  DEFAULT_COMPOSITION_LEASE_MS,
  DEFAULT_COMPOSITION_RETRY_DELAY_MS,
  DeliverableCompositionExecutionDefect,
  MAX_COMPOSITION_BATCH_SIZE,
  MAX_DELIVERABLE_COMPOSITION_SOURCE_BYTES,
  validateCompositionBatchLimit,
  validateCompositionLeaseMs,
  validateCompositionRetryDelayMs,
  type DeliverableCompositionBlockCode,
  type DeliverableCompositionRetryCode,
} from "./durable";
import { cleanMasterMatchesProfile } from "./profile";
import type {
  CleanMasterInspector,
  CleanMasterReceipt,
  CleanMasterStore,
  DeliverableCompositionClaim,
  DeliverableCompositionRepository,
  DeliverableCompositionSourceMaterializer,
  DeliverableMediaComposer,
  DeliverableOutputPublisher,
  LocalCleanMasterCopy,
} from "./ports";
import type { TransitionContext } from "../orchestration/ports";
import { DeliverableSettlementDefect } from "../deliverable-settlement/settlement";
import { offerWorkDefect, type WorkDefect, type WorkDefectRecorder } from "../work-defect/work-defect";
import type { SafePositiveByteCount, Sha256Digest } from "../completion/output";

export interface DeliverableCompositionDeps {
  readonly repository: DeliverableCompositionRepository;
  readonly materializer: DeliverableCompositionSourceMaterializer;
  readonly composer: DeliverableMediaComposer;
  readonly publisher: DeliverableOutputPublisher;
  /** Stores the Clean Master first-wins and copies back what is stored (ADR-0076). */
  readonly cleanMasterStore: CleanMasterStore;
  /** Reads a master's copy's frame size and rate before the disclosure is laid over it. */
  readonly cleanMasterInspector: CleanMasterInspector;
  /** Injected, never `Date.now()` inside the logic. */
  readonly clock: () => number;
  readonly context: (organizationId: string) => TransitionContext;
  readonly leaseMs?: number;
  readonly retryDelayMs?: number;
  /** Records a defect this step caught (ADR-0244); without one, nothing is recorded. */
  readonly recorder?: WorkDefectRecorder;
}

/** What one bounded pass did. Counts only — no ids, no keys, no receipts. */
export interface DeliverableCompositionReport {
  readonly considered: number;
  readonly claimed: number;
  readonly finalized: number;
  readonly alreadyFinalized: number;
  readonly deferred: number;
  /** Deterministic refusals. Counted apart from `deferred` on purpose. */
  readonly blocked: number;
  readonly leaseLost: number;
  readonly notClaimable: number;
  /** Claims refused because the job's target is outside the profile's rasters. */
  readonly unsupportedTarget: number;
  readonly failed: number;
}

type ExecutionOutcome =
  | "FINALIZED"
  | "ALREADY"
  | "DEFERRED"
  | "BLOCKED"
  | "LEASE_LOST"
  | "NOT_CLAIMABLE"
  | "UNSUPPORTED_TARGET";

/** What a claimed attempt can end in. */
type AttemptOutcome = "FINALIZED" | "ALREADY" | "DEFERRED" | "BLOCKED" | "LEASE_LOST";

/** A private copy of the stored master, and when the store established its receipt. */
type MasterInHand =
  | { readonly kind: "COPY"; readonly copy: LocalCleanMasterCopy; readonly verifiedAt: number }
  | { readonly kind: "ENDED"; readonly outcome: AttemptOutcome };

export class DeliverableCompositionRunner {
  readonly #deps: DeliverableCompositionDeps;
  readonly #leaseMs: number;
  readonly #retryDelayMs: number;

  constructor(deps: DeliverableCompositionDeps) {
    this.#deps = deps;
    this.#leaseMs = validateCompositionLeaseMs(deps.leaseMs ?? DEFAULT_COMPOSITION_LEASE_MS);
    this.#retryDelayMs = validateCompositionRetryDelayMs(
      deps.retryDelayMs ?? DEFAULT_COMPOSITION_RETRY_DELAY_MS,
    );
  }

  async runOnce(limit: number = MAX_COMPOSITION_BATCH_SIZE): Promise<DeliverableCompositionReport> {
    const bounded = validateCompositionBatchLimit(limit);
    const now = this.#deps.clock();
    const candidates = await this.#deps.repository.findCompositionCandidates({
      limit: bounded,
      now,
    });

    let claimed = 0;
    let finalized = 0;
    let alreadyFinalized = 0;
    let deferred = 0;
    let blocked = 0;
    let leaseLost = 0;
    let notClaimable = 0;
    let unsupportedTarget = 0;
    let failed = 0;

    for (const candidate of candidates) {
      let outcome: ExecutionOutcome | "FAILED";
      try {
        outcome = await this.#execute(candidate.organizationId, candidate.deliverableVersionId);
      } catch (error: unknown) {
        // Isolated on purpose. A defect on one deliverable is recorded and the
        // sweep continues; the alternative is that one inconsistent plan stops
        // every other deliverable in the batch from ever being composed. Any
        // transaction of the failed step has ended; the record is its own write
        // (ADR-0244).
        outcome = "FAILED";
        await offerWorkDefect(
          this.#deps.recorder,
          { organizationId: candidate.organizationId, step: "COMPOSITION", subjectId: candidate.deliverableVersionId },
          compositionDefectOf(error),
        );
      }
      switch (outcome) {
        case "FINALIZED":
          claimed += 1;
          finalized += 1;
          break;
        case "ALREADY":
          claimed += 1;
          alreadyFinalized += 1;
          break;
        case "DEFERRED":
          claimed += 1;
          deferred += 1;
          break;
        case "BLOCKED":
          claimed += 1;
          blocked += 1;
          break;
        case "LEASE_LOST":
          claimed += 1;
          leaseLost += 1;
          break;
        case "NOT_CLAIMABLE":
          notClaimable += 1;
          break;
        case "UNSUPPORTED_TARGET":
          unsupportedTarget += 1;
          break;
        default:
          failed += 1;
      }
    }

    return {
      considered: candidates.length,
      claimed,
      finalized,
      alreadyFinalized,
      deferred,
      blocked,
      leaseLost,
      notClaimable,
      unsupportedTarget,
      failed,
    };
  }

  async #execute(
    organizationId: string,
    deliverableVersionId: string,
  ): Promise<ExecutionOutcome> {
    const claimedAt = this.#deps.clock();
    const claim = await this.#deps.repository.claimCompositionWork({
      organizationId,
      deliverableVersionId,
      now: claimedAt,
      // Opaque and random. It carries no organization, job, deliverable or
      // storage identity, so it discloses nothing if it is ever logged.
      leaseToken: randomId("clease"),
      leaseExpiresAt: claimedAt + this.#leaseMs,
      context: this.#deps.context(organizationId),
    });
    if (claim.kind === "UNSUPPORTED_TARGET") return "UNSUPPORTED_TARGET";
    if (claim.kind !== "CLAIMED") return "NOT_CLAIMABLE";

    // Everything decidable from the claim alone, decided before a byte moves.
    const deterministic = deterministicRefusal(claim.claim);
    if (deterministic !== null) return this.#block(claim.claim, deterministic);

    // Then one read of the canonical key, still before any source is fetched.
    //
    // A worker whose lease expired mid-encode can still publish, because
    // publication is first-wins and does not consult the lease. Without this
    // probe the reclaiming worker would download every source and run the
    // encoder again before finding out, and since the composer timeout and the
    // lease are configured independently, each replacement can outlive its own
    // lease and be superseded before it finalizes — a row left RUNNING forever
    // while the deliverable already exists.
    const existing = await this.#deps.publisher.probeExistingOutput({
      key: claim.claim.outputStorageKey,
    });
    switch (existing.kind) {
      case "PUBLISHED":
        // Canonical bytes exist. Finalize against *their* receipt; composing
        // again could only produce a file nobody would publish.
        return this.#finalizeStored(claim.claim, existing.sha256, existing.sizeBytes);
      case "OUTPUT_TOO_LARGE":
        // Already over the ceiling, and first-wins means it cannot be replaced.
        // Re-encoding would be work in service of a write that is refused.
        return this.#block(claim.claim, "OUTPUT_SIZE_LIMIT_EXCEEDED");
      case "RETRYABLE_FAILURE":
        // Never read as "absent". An unreadable key is not permission to spend
        // a full download and encode on a deliverable that may already exist.
        return this.#defer(claim.claim, "OUTPUT_PUBLISH_RETRYABLE");
      case "ABSENT":
        break;
      default: {
        const exhaustive: never = existing;
        void exhaustive;
        break;
      }
    }

    return this.#compose(claim.claim);
  }

  /**
   * The customer's video is stored, and so is the master it was made from:
   * composition stores the master first. Finalize against both receipts, each
   * read from what is stored.
   */
  async #finalizeStored(
    claim: DeliverableCompositionClaim,
    outputSha256: Sha256Digest,
    outputSizeBytes: SafePositiveByteCount,
  ): Promise<AttemptOutcome> {
    const master = await this.#deps.cleanMasterStore.probe({ key: claim.cleanMasterStorageKey });
    switch (master.kind) {
      case "STORED":
        return this.#finalize(claim, outputSha256, outputSizeBytes, {
          sha256: master.sha256,
          sizeBytes: master.sizeBytes,
          verifiedAt: this.#deps.clock(),
        });
      case "TOO_LARGE":
        // First-wins: the stored master cannot be replaced, so every attempt
        // reads the same oversized object.
        return this.#block(claim, "CLEAN_MASTER_SIZE_LIMIT_EXCEEDED");
      case "RETRYABLE_FAILURE":
        return this.#defer(claim, "OUTPUT_PUBLISH_RETRYABLE");
      case "ABSENT":
        // A video stored without its master is a state composition cannot
        // produce. Encoding a master now would record one the video was not
        // made from.
        throw new DeliverableCompositionExecutionDefect("CLEAN_MASTER_MISSING");
      default: {
        const exhaustive: never = master;
        void exhaustive;
        return this.#defer(claim, "OUTPUT_PUBLISH_RETRYABLE");
      }
    }
  }

  async #compose(claim: DeliverableCompositionClaim): Promise<AttemptOutcome> {
    const master = await this.#masterInHand(claim);
    if (master.kind === "ENDED") return master.outcome;
    try {
      return await this.#deliverFrom(claim, master.copy, master.verifiedAt);
    } finally {
      // Unconditional, as for the scenes: the copy and the customer's video
      // share one directory, and losing the outcome to a cleanup failure would
      // be a defect.
      await releaseQuietly(master.copy);
    }
  }

  /**
   * A private copy of the master stored at the version's key: the one already
   * there, or, when nothing is, one made from the scenes and stored first-wins.
   * Either way the copy is of the stored bytes, which may be another attempt's.
   */
  async #masterInHand(claim: DeliverableCompositionClaim): Promise<MasterInHand> {
    const fetched = await this.#deps.cleanMasterStore.fetch({ key: claim.cleanMasterStorageKey });
    switch (fetched.kind) {
      case "COPIED":
        return { kind: "COPY", copy: fetched.copy, verifiedAt: this.#deps.clock() };
      case "TOO_LARGE":
        return this.#ended(this.#block(claim, "CLEAN_MASTER_SIZE_LIMIT_EXCEEDED"));
      case "RETRYABLE_FAILURE":
        // Never read as "absent": that would encode a master that may exist.
        return this.#ended(this.#defer(claim, "OUTPUT_PUBLISH_RETRYABLE"));
      case "ABSENT":
        return this.#makeMaster(claim);
      default: {
        const exhaustive: never = fetched;
        void exhaustive;
        return this.#ended(this.#defer(claim, "OUTPUT_PUBLISH_RETRYABLE"));
      }
    }
  }

  async #makeMaster(claim: DeliverableCompositionClaim): Promise<MasterInHand> {
    const materialized = await this.#deps.materializer.materialize({
      organizationId: claim.organizationId,
      scenes: claim.scenes,
    });
    if (materialized.kind === "INTEGRITY_MISMATCH") {
      // The canonical object is first-wins and the plan's receipt is immutable,
      // so the next attempt would compare the same bytes against the same
      // digest. Retrying it is a loop, not recovery.
      return this.#ended(this.#block(claim, "SOURCE_INTEGRITY_MISMATCH"));
    }
    if (materialized.kind !== "MATERIALIZED") {
      return this.#ended(this.#defer(claim, "SOURCE_READ_RETRYABLE"));
    }

    // The materializer owns the directory, so it names where the master is
    // encoded too. Nothing here derives a path: a caller-computed location
    // would sit outside the directory `release()` removes, and the encoded
    // file would survive every attempt.
    const { outputPath } = materialized;

    try {
      const composed = await this.#deps.composer.composeCleanMaster({
        clips: materialized.sources.map((source, index) => ({
          localPath: source.localPath,
          // Index rather than a lookup by position: the materializer returns
          // sources in the claim's own plan order, and the claim's scenes are
          // ordered by position. Re-deriving the pairing here would be a second
          // ordering rule that could disagree with the first.
          durationSeconds: claim.scenes[index]!.durationSeconds,
        })),
        profile: claim.profile,
        outputPath,
      });
      if (composed.kind !== "SUCCESS") return this.#ended(this.#defer(claim, "COMPOSER_RETRYABLE"));

      const stored = await this.#deps.cleanMasterStore.publish({
        key: claim.cleanMasterStorageKey,
        localPath: outputPath,
      });
      switch (stored.kind) {
        case "COPIED":
          return { kind: "COPY", copy: stored.copy, verifiedAt: this.#deps.clock() };
        case "TOO_LARGE":
          // Nothing was stored. The plan and the profile are immutable, so the
          // same scenes encode to the same size on every attempt, and waiting
          // changes nothing.
          return this.#ended(this.#block(claim, "CLEAN_MASTER_SIZE_LIMIT_EXCEEDED"));
        case "RETRYABLE_FAILURE":
          return this.#ended(this.#defer(claim, "OUTPUT_PUBLISH_RETRYABLE"));
        default: {
          const exhaustive: never = stored;
          void exhaustive;
          return this.#ended(this.#defer(claim, "OUTPUT_PUBLISH_RETRYABLE"));
        }
      }
    } finally {
      // The scenes and the encoded master go as soon as the master is stored
      // (or is not), on every path including a thrown defect, so a worker does
      // not hold them while the customer's video is encoded. A cleanup failure
      // is swallowed rather than allowed to replace the real answer.
      await releaseQuietly(materialized);
    }
  }

  /** Check the master's copy, lay the disclosure over it, store the video, finalize. */
  async #deliverFrom(
    claim: DeliverableCompositionClaim,
    copy: LocalCleanMasterCopy,
    masterVerifiedAt: number,
  ): Promise<AttemptOutcome> {
    const inspected = await this.#deps.cleanMasterInspector.inspect({
      localPath: copy.cleanMasterPath,
    });
    if (inspected.kind === "RETRYABLE_FAILURE") return this.#defer(claim, "COMPOSER_RETRYABLE");
    if (inspected.kind === "UNUSABLE" || !cleanMasterMatchesProfile(inspected.raster, claim.profile)) {
      // The stored master is first-wins, so every attempt inspects the same
      // bytes. A disclosure image laid over a master of another size would be
      // cut off, misplaced or missing (ADR-0076 Decision 3).
      return this.#block(claim, "CLEAN_MASTER_UNUSABLE");
    }

    const disclosed = await this.#deps.composer.applyDisclosure({
      cleanMasterPath: copy.cleanMasterPath,
      profile: claim.profile,
      disclosureMode: claim.disclosureMode,
      outputPath: copy.outputPath,
    });
    if (disclosed.kind !== "SUCCESS") return this.#defer(claim, "COMPOSER_RETRYABLE");

    const published = await this.#deps.publisher.publish({
      key: claim.outputStorageKey,
      localPath: copy.outputPath,
    });
    if (published.kind === "OUTPUT_TOO_LARGE") {
      // The plan and the profile are immutable, so the same inputs encode to
      // the same size on every attempt. Only a different limit or a different
      // plan changes the answer, and neither happens by waiting.
      return this.#block(claim, "OUTPUT_SIZE_LIMIT_EXCEEDED");
    }
    if (published.kind !== "PUBLISHED") return this.#defer(claim, "OUTPUT_PUBLISH_RETRYABLE");

    return this.#finalize(claim, published.sha256, published.sizeBytes, {
      sha256: copy.sha256,
      sizeBytes: copy.sizeBytes,
      verifiedAt: masterVerifiedAt,
    });
  }

  async #ended(outcome: Promise<AttemptOutcome>): Promise<MasterInHand> {
    return { kind: "ENDED", outcome: await outcome };
  }

  /**
   * Write the durable receipt, whichever path established it.
   *
   * Shared by the compose path and the canonical-replay path on purpose: both
   * are finalizing against receipts read from the objects at the canonical
   * keys, and the only difference is whether this worker is the one that put
   * them there. A second copy of this mapping could disagree about what
   * `ALREADY_FINALIZED` means.
   */
  async #finalize(
    claim: DeliverableCompositionClaim,
    outputSha256: Sha256Digest,
    outputSizeBytes: SafePositiveByteCount,
    cleanMaster: CleanMasterReceipt,
  ): Promise<"FINALIZED" | "ALREADY" | "LEASE_LOST"> {
    const finalized = await this.#deps.repository.finalizeComposition({
      claim,
      outputSha256,
      outputSizeBytes,
      cleanMaster,
      verifiedAt: this.#deps.clock(),
      context: this.#deps.context(claim.organizationId),
    });
    if (finalized.kind === "FINALIZED") return "FINALIZED";
    if (finalized.kind === "ALREADY_FINALIZED") return "ALREADY";
    return "LEASE_LOST";
  }

  async #defer(
    claim: DeliverableCompositionClaim,
    retryCode: DeliverableCompositionRetryCode,
  ): Promise<"DEFERRED" | "LEASE_LOST"> {
    const outcome = await this.#deps.repository.deferComposition({
      claim,
      retryCode,
      nextAttemptAt: this.#deps.clock() + this.#retryDelayMs,
    });
    return outcome.kind === "DEFERRED" ? "DEFERRED" : "LEASE_LOST";
  }

  async #block(
    claim: DeliverableCompositionClaim,
    blockCode: DeliverableCompositionBlockCode,
  ): Promise<"BLOCKED" | "LEASE_LOST"> {
    const outcome = await this.#deps.repository.blockComposition({
      claim,
      blockCode,
      blockedAt: this.#deps.clock(),
      context: this.#deps.context(claim.organizationId),
    });
    // A replayed block is still a block: the row already carries this exact
    // code, and reporting it as a lost lease would misdescribe a settled row.
    return outcome.kind === "LEASE_LOST" ? "LEASE_LOST" : "BLOCKED";
  }
}

/** The family and code of an error composition records: its own defect or the settlement's; anything else, none. */
function compositionDefectOf(error: unknown): WorkDefect | null {
  if (error instanceof DeliverableCompositionExecutionDefect) {
    return { family: "COMPOSITION_EXECUTION", code: error.code };
  }
  if (error instanceof DeliverableSettlementDefect) return { family: "DELIVERABLE_SETTLEMENT", code: error.code };
  return null;
}

/**
 * Release a directory without letting its cleanup replace the attempt's answer,
 * whether `release` rejects or throws before it returns a promise.
 */
async function releaseQuietly(owner: { release(): Promise<void> }): Promise<void> {
  try {
    await owner.release();
  } catch {
    // Swallowed on purpose: a leaked directory is the lesser defect.
  }
}

/**
 * The refusals decidable from the claim alone, in a fixed order.
 *
 * Fixed rather than incidental: a plan that violates both invariants must block
 * with the same code on every worker and every attempt, or the durable record
 * would depend on which check happened to run first.
 */
function deterministicRefusal(
  claim: DeliverableCompositionClaim,
): DeliverableCompositionBlockCode | null {
  let totalBytes = 0;
  let totalSeconds = 0;
  for (const scene of claim.scenes) {
    totalBytes += scene.sourceSizeBytes;
    totalSeconds += scene.durationSeconds;
  }
  if (totalBytes > MAX_DELIVERABLE_COMPOSITION_SOURCE_BYTES) {
    return "SOURCE_BYTES_LIMIT_EXCEEDED";
  }
  // The composed video must be the length the customer was admitted for. There
  // is deliberately no redistribution rule: stretching or trimming scenes to
  // reach the admitted length would silently change what was agreed, and the
  // honest answer to a mismatch is to stop.
  if (totalSeconds !== claim.requestedDurationSeconds) {
    return "DURATION_INVARIANT_MISMATCH";
  }
  return null;
}
