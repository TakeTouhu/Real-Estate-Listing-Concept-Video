import { describe, expect, it } from "vitest";
import * as serviceRetry from "./index";
import {
  SERVICE_RETRY_OUTCOMES,
  SERVICE_RETRY_REASONS,
  decideServiceRetry,
  isServiceRetryCandidate,
  serviceRetryRequestLimit,
  type ServiceRetryFacts,
  type ServiceRetryRequestLimit,
} from "./decision";

const CANDIDATE: ServiceRetryFacts = {
  requestKind: "INITIAL",
  requestState: "GENERATING",
  requestDelivered: false,
  attemptStates: ["FAILED_RETRYABLE"],
  newestAttemptCertainty: "ACCEPTED",
  sceneState: "GENERATING",
  jobState: "GENERATING",
  reservationState: "RESERVED",
  propertyStatus: "ACTIVE",
  siblingSettleable: false,
  newestAttemptDecided: false,
  periodPlanKey: "STANDARD",
  periodRetried: 0,
  requestRetried: 0,
};

const ONE = serviceRetryRequestLimit(1);

function decide(change: Partial<ServiceRetryFacts>, limit: ServiceRetryRequestLimit = ONE) {
  return decideServiceRetry({ ...CANDIDATE, ...change }, limit);
}

describe("the free-retry decision", () => {
  it("admits a candidate with allowance and limit left", () => {
    expect(decide({})).toEqual({ kind: "ADMIT" });
    const second = { attemptStates: ["FAILED_RETRYABLE", "FAILED_RETRYABLE"] as const, requestRetried: 1 };
    expect(decide(second, serviceRetryRequestLimit(2))).toEqual({ kind: "ADMIT" });
  });

  it.each<[string, Partial<ServiceRetryFacts>]>([
    ["a regeneration (C-19)", { requestKind: "USER_REGENERATION" }],
    ["a request no longer generating", { requestState: "FAILED_TERMINAL" }],
    ["a delivered request", { requestDelivered: true }],
    ["no attempt", { attemptStates: [] }],
    ["a newest attempt still running", { attemptStates: ["FAILED_RETRYABLE", "PROCESSING"] }],
    ["an older attempt still running", { attemptStates: ["PROCESSING", "FAILED_RETRYABLE"] }],
    ["an attempt with no orchestration state", { attemptStates: [null, "FAILED_RETRYABLE"] }],
    ["a terminal provider failure", { attemptStates: ["FAILED_TERMINAL"] }],
    ["an exhausted reconciliation", { attemptStates: ["RECONCILIATION_EXHAUSTED"] }],
    ["a cancelled attempt", { attemptStates: ["CANCELLED_PRE_SUBMISSION"] }],
    ["a verified output", { attemptStates: ["OUTPUT_VERIFIED"] }],
    ["an unknown submission (S9)", { newestAttemptCertainty: "SUBMISSION_UNKNOWN" }],
    ["no certainty", { newestAttemptCertainty: null }],
    ["a scene not generating", { sceneState: "READY" }],
    ["a job not generating", { jobState: "FAILED_TERMINAL" }],
    ["a held reservation", { reservationState: "RECONCILIATION_HOLD" }],
    ["a released reservation", { reservationState: "RELEASED" }],
    ["no reservation", { reservationState: null }],
    ["a deleted Property", { propertyStatus: "DELETED" }],
    ["a sibling K can fail now (F11)", { siblingSettleable: true }],
    ["an attempt already decided", { newestAttemptDecided: true }],
    ["no period (C-17)", { periodPlanKey: null }],
  ])("writes nothing for %s", (_name, change) => {
    expect(isServiceRetryCandidate({ ...CANDIDATE, ...change })).toBe(false);
    expect(decide(change)).toEqual({ kind: "NOT_A_CANDIDATE" });
  });

  it("keeps an archived Property's request a candidate", () => {
    expect(decide({ propertyStatus: "ARCHIVED" })).toEqual({ kind: "ADMIT" });
  });

  it("declines at the request's limit, before the allowance", () => {
    const limit = serviceRetryRequestLimit(2);
    expect(decide({ requestRetried: 1 }, limit)).toEqual({ kind: "ADMIT" });
    expect(decide({ requestRetried: 2 }, limit)).toEqual({ kind: "DECLINE", reason: "REQUEST_LIMIT_REACHED" });
    expect(decide({ requestRetried: 1, periodRetried: 3 })).toEqual({
      kind: "DECLINE",
      reason: "REQUEST_LIMIT_REACHED",
    });
  });

  it.each([
    ["STANDARD", 3],
    ["PREMIUM", 10],
    ["ENTERPRISE", 30],
  ] as const)("admits the %s period's last free retry and declines the next", (plan, allowance) => {
    expect(decide({ periodPlanKey: plan, periodRetried: allowance - 1 })).toEqual({ kind: "ADMIT" });
    expect(decide({ periodPlanKey: plan, periodRetried: allowance })).toEqual({
      kind: "DECLINE",
      reason: "BUDGET_EXHAUSTED",
    });
    expect(decide({ periodPlanKey: plan, periodRetried: allowance + 4 })).toEqual({
      kind: "DECLINE",
      reason: "BUDGET_EXHAUSTED",
    });
  });

  it.each([-1, 0.5, Number.NaN])("throws on a malformed count, %s", (count) => {
    expect(() => decide({ periodRetried: count })).toThrow(/count/);
    expect(() => decide({ requestRetried: count })).toThrow(/count/);
  });
});

describe("the per-request limit (owner Q3, unanswered)", () => {
  it("accepts a whole number of at least 1", () => {
    expect(serviceRetryRequestLimit(1)).toBe(1);
    expect(serviceRetryRequestLimit(2)).toBe(2);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s", (value) => {
    expect(() => serviceRetryRequestLimit(value)).toThrow(expect.objectContaining({ code: "VALIDATION_FAILED" }));
    for (const facts of [{}, { requestKind: "USER_REGENERATION" as const }]) {
      expect(() => decide(facts, value as ServiceRetryRequestLimit)).toThrow(
        expect.objectContaining({ code: "VALIDATION_FAILED" }),
      );
    }
  });

  it("has no default anywhere in the module", () => {
    expect(Object.keys(serviceRetry).filter((name) => /limit|default/i.test(name))).toEqual([
      "serviceRetryRequestLimit",
    ]);
    expect(decideServiceRetry.length).toBe(2);
  });
});

describe("the closed codes (C-22)", () => {
  it("are the two outcomes and the four reasons", () => {
    expect(SERVICE_RETRY_OUTCOMES).toEqual(["RETRIED", "NOT_RETRIED"]);
    expect(SERVICE_RETRY_REASONS).toEqual(["BUDGET_EXHAUSTED", "REQUEST_LIMIT_REACHED", "NOT_ADMITTED", "STEP_FAILED"]);
  });
});
