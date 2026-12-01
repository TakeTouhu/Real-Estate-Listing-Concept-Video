import { describe, expect, it } from "vitest";
import { effectivePermissions, type AssetAnalysis, type MediaAsset, type Role, type SafetyFlag } from "@app/domain";
import { buildReviewBoard, humanizeRoomType } from "./review-view";

const NOW = new Date("2026-07-31T10:00:00.000Z");

/** A member of `role` with no individual grants. */
function templateOf(role: Role) {
  return effectivePermissions(role, []);
}
const ORG = "org_1";

function asset(id: string, overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id,
    organizationId: ORG,
    propertyId: "prp_1",
    storageKey: `org/${ORG}/${id}.jpg`,
    originalFilename: `${id}.jpg`,
    mimeType: "image/jpeg",
    sizeBytes: 1000,
    declaredSizeBytes: null,
    originalSizeBytes: null,
    thumbnailSizeBytes: null,
    width: 1600,
    height: 1200,
    sha256: null,
    perceptualHash: "ffffffffffffffff",
    status: "READY",
    failureReason: null,
    thumbnailKey: `org/${ORG}/${id}-thumb.jpg`,
    createdBy: "usr_1",
    deletionRequestedAt: null,
    retentionExpiresAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function analysis(assetId: string, overrides: Partial<AssetAnalysis> = {}): AssetAnalysis {
  return {
    id: `ana_${assetId}`,
    organizationId: ORG,
    assetId,
    provider: "deterministic",
    status: "SUCCEEDED",
    roomType: "LIVING_ROOM",
    confidence: 0.9,
    qualityScore: 0.8,
    brightnessScore: 0.5,
    blurScore: 0.1,
    duplicateGroup: null,
    detectedObjects: [],
    safetyFlags: [],
    suggestedOrder: 1,
    failureReason: null,
    roomTypeOverride: null,
    orderOverride: null,
    correctedBy: null,
    correctedAt: null,
    analysisRevision: 1,
    reviewStatus: "UNREVIEWED",
    reviewNote: null,
    reviewedBy: null,
    reviewedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const blocking: SafetyFlag = {
  code: "PERSON_DETECTED",
  severity: "BLOCKING",
  message: "A person appears in this photo.",
};
const warning: SafetyFlag = {
  code: "BLURRY",
  severity: "WARNING",
  message: "This photo looks soft.",
};

describe("bucketing", () => {
  it("puts a succeeded, unreviewed analysis in the awaiting bucket", () => {
    const board = buildReviewBoard([asset("a")], [analysis("a")], templateOf("OWNER"));
    expect(board.awaiting.map((i) => i.assetId)).toEqual(["a"]);
    expect(board.decided).toEqual([]);
    expect(board.notReviewable).toEqual([]);
  });

  it("puts a decided analysis in the decided bucket with an immutable record", () => {
    const reviewed = analysis("a", {
      reviewStatus: "APPROVED",
      reviewNote: "Looks good",
      reviewedBy: "usr_reviewer",
      reviewedAt: NOW,
      analysisRevision: 2,
    });
    const board = buildReviewBoard([asset("a")], [reviewed], templateOf("OWNER"));
    const item = board.decided[0]!;
    expect(item.decision).toEqual({
      status: "APPROVED",
      note: "Looks good",
      reviewedBy: "usr_reviewer",
      reviewedAt: NOW,
      analysisRevision: 2,
    });
    // A decision is final for its revision: no action is offered, and no
    // "unavailable" excuse is needed either.
    expect(item.actions).toEqual({
      canApprove: false,
      canReject: false,
      unavailableReason: null,
    });
  });

  it("reports why an asset is not reviewable", () => {
    const board = buildReviewBoard(
      [asset("a"), asset("b"), asset("c")],
      [
        analysis("a", { status: "PENDING" }),
        analysis("b", { status: "FAILED", failureReason: "Provider timed out" }),
      ],
      templateOf("OWNER"),
    );
    expect(board.notReviewable.map((i) => i.notReviewableReason)).toEqual([
      "Analysis in progress.",
      "Provider timed out",
      "Not analyzed yet.",
    ]);
    expect(board.notReviewable.every((i) => !i.actions.canApprove && !i.actions.canReject)).toBe(
      true,
    );
  });
});

describe("safety flags", () => {
  it("splits blocking from warning flags and bars approval on a blocking finding", () => {
    const board = buildReviewBoard(
      [asset("a")],
      [analysis("a", { safetyFlags: [blocking, warning] })],
      templateOf("OWNER"),
    );
    const item = board.awaiting[0]!;
    expect(item.blockingFlags).toEqual([blocking]);
    expect(item.warningFlags).toEqual([warning]);
    expect(item.actions.canApprove).toBe(false);
    // Rejection stays available: a blocked photo still needs a decision.
    expect(item.actions.canReject).toBe(true);
    expect(item.actions.unavailableReason).toContain("blocking safety finding");
  });

  it("treats low confidence as a caution, not a block", () => {
    const board = buildReviewBoard([asset("a")], [analysis("a", { confidence: 0.4 })], templateOf("OWNER"));
    expect(board.awaiting[0]!.lowConfidence).toBe(true);
    expect(board.awaiting[0]!.actions.canApprove).toBe(true);
  });
});

describe("look-alike photos (ADR-0052 Decision 14)", () => {
  it("shows every member of a duplicate group as its own awaiting row", () => {
    const board = buildReviewBoard(
      [asset("a"), asset("b"), asset("c")],
      [
        analysis("a", { duplicateGroup: "dup_1" }),
        analysis("b", { duplicateGroup: "dup_1" }),
        analysis("c"),
      ],
      templateOf("OWNER"),
    );
    expect(board.awaiting.map((i) => i.assetId)).toEqual(["a", "b", "c"]);
    // No cluster or primary field: the photos to analyze (GS-13b) are the only addition.
    expect(Object.keys(board).sort()).toEqual(["awaiting", "canReview", "decided", "notReviewable", "toAnalyze"]);
  });

  it("keeps offering approval after a look-alike is approved", () => {
    const board = buildReviewBoard(
      [asset("a"), asset("b")],
      [
        analysis("a", {
          duplicateGroup: "dup_1",
          reviewStatus: "APPROVED",
          reviewedBy: "usr_reviewer",
          reviewedAt: NOW,
        }),
        analysis("b", { duplicateGroup: "dup_1" }),
      ],
      templateOf("OWNER"),
    );
    expect(board.decided.map((i) => i.assetId)).toEqual(["a"]);
    const other = board.awaiting[0]!;
    expect(other.assetId).toBe("b");
    expect(other.actions).toEqual({ canApprove: true, canReject: true, unavailableReason: null });
  });
});

describe("presentation-level authorization", () => {
  it("offers no decision to a role without analysis.review", () => {
    const board = buildReviewBoard([asset("a")], [analysis("a")], templateOf("VIEWER"));
    expect(board.canReview).toBe(false);
    const item = board.awaiting[0]!;
    expect(item.actions.canApprove).toBe(false);
    expect(item.actions.canReject).toBe(false);
    expect(item.actions.unavailableReason).toContain("cannot approve or reject");
  });

  it("follows effective permissions, so a VIEWER granted analysis.review is offered decisions", () => {
    const board = buildReviewBoard([asset("a")], [analysis("a")], effectivePermissions("VIEWER", ["analysis.review"]));
    expect(board.canReview).toBe(true);
    expect(board.awaiting[0]!.actions.canApprove).toBe(true);
  });

  it("offers both decisions to every role that holds analysis.review", () => {
    for (const role of ["OWNER", "ADMIN", "MANAGER", "CREATOR"] as const) {
      const board = buildReviewBoard([asset("a")], [analysis("a")], templateOf(role));
      expect(board.canReview).toBe(true);
      expect(board.awaiting[0]!.actions).toEqual({
        canApprove: true,
        canReject: true,
        unavailableReason: null,
      });
    }
  });
});

describe("labels", () => {
  it("shows the revision of every analysed asset and none for an unanalysed one", () => {
    const board = buildReviewBoard(
      [asset("a"), asset("b")],
      [analysis("a", { analysisRevision: 3 })],
      templateOf("OWNER"),
    );
    expect(board.awaiting[0]!.analysisRevision).toBe(3);
    expect(board.notReviewable[0]!.analysisRevision).toBeNull();
  });

  it("humanizes room types and names the unclassified case", () => {
    expect(humanizeRoomType("LIVING_ROOM")).toBe("Living room");
    expect(humanizeRoomType("KITCHEN")).toBe("Kitchen");
    expect(humanizeRoomType(null)).toBe("Unclassified");
  });
});

describe("correction state", () => {
  it("shows the analyzer's room and the effective room from the DTO helper", () => {
    const board = buildReviewBoard(
      [asset("a")],
      [analysis("a", { roomType: "BATHROOM", roomTypeOverride: "LIVING_ROOM" })],
      templateOf("OWNER"),
    );
    const correction = board.awaiting[0]!.correction!;

    // Humanized on the server; the browser never resolves the override itself.
    expect(correction.analyzerRoomType).toBe("Bathroom");
    expect(correction.effectiveRoomType).toBe("Living room");
    expect(correction.roomTypeOverride).toBe("LIVING_ROOM");
    expect(correction.corrected).toBe(true);
  });

  it("falls back to the analyzer's room when nothing was corrected", () => {
    const board = buildReviewBoard([asset("a")], [analysis("a", { roomType: "KITCHEN" })], templateOf("OWNER"));
    const correction = board.awaiting[0]!.correction!;

    expect(correction.analyzerRoomType).toBe("Kitchen");
    expect(correction.effectiveRoomType).toBe("Kitchen");
    expect(correction.roomTypeOverride).toBeNull();
    expect(correction.corrected).toBe(false);
  });

  it("carries the stored order priority through, including when absent", () => {
    const withPriority = buildReviewBoard([asset("a")], [analysis("a", { orderOverride: 4 })], templateOf("OWNER"));
    const without = buildReviewBoard([asset("b")], [analysis("b")], templateOf("OWNER"));

    expect(withPriority.awaiting[0]!.correction!.orderOverride).toBe(4);
    expect(without.awaiting[0]!.correction!.orderOverride).toBeNull();
  });

  it("allows correcting an awaiting analysis for a member who may review", () => {
    const board = buildReviewBoard([asset("a")], [analysis("a")], templateOf("CREATOR"));
    expect(board.awaiting[0]!.correction!.canCorrect).toBe(true);
  });

  it("refuses correction for a member without analysis.review", () => {
    // Presentation only — the API enforces the same rule independently.
    const board = buildReviewBoard([asset("a")], [analysis("a")], templateOf("VIEWER"));
    expect(board.awaiting[0]!.correction!.canCorrect).toBe(false);
  });

  it("refuses correction once the revision has been decided, but keeps the values", () => {
    const decided = analysis("a", {
      reviewStatus: "APPROVED",
      roomTypeOverride: "STUDY",
      orderOverride: 2,
      reviewedBy: "usr_reviewer",
      reviewedAt: NOW,
    });
    const board = buildReviewBoard([asset("a")], [decided], templateOf("OWNER"));
    const correction = board.decided[0]!.correction!;

    // Read-only: visible, not editable. Refresh is the way to a new revision.
    expect(correction.canCorrect).toBe(false);
    expect(correction.effectiveRoomType).toBe("Study");
    expect(correction.orderOverride).toBe(2);
    expect(correction.corrected).toBe(true);
  });

  it("refuses correction for an analysis that has not succeeded", () => {
    const board = buildReviewBoard(
      [asset("a")],
      [analysis("a", { status: "PENDING", reviewStatus: "UNREVIEWED" })],
      templateOf("OWNER"),
    );
    expect(board.notReviewable[0]!.correction!.canCorrect).toBe(false);
  });

  it("reports no correction state for an asset with no analysis at all", () => {
    const board = buildReviewBoard([asset("a")], [], templateOf("OWNER"));
    expect(board.notReviewable[0]!.correction).toBeNull();
  });
});

describe("photos to analyze (GS-13b, ADR-0122)", () => {
  it("offers each ready photo with no analysis, in the order listed, to a member holding asset.upload", () => {
    const assets = [asset("ast_new"), asset("ast_done"), asset("ast_second")];
    const board = buildReviewBoard(assets, [analysis("ast_done")], templateOf("CREATOR"));
    expect(board.toAnalyze).toEqual([
      { assetId: "ast_new", filename: "ast_new.jpg" },
      { assetId: "ast_second", filename: "ast_second.jpg" },
    ]);
  });

  it("does not offer a photo that is not ready, or whose analysis failed or is running", () => {
    const assets = [
      asset("ast_processing", { status: "PROCESSING" }),
      asset("ast_upload_failed", { status: "FAILED" }),
      asset("ast_failed"),
      asset("ast_pending"),
    ];
    const analyses = [
      analysis("ast_failed", { status: "FAILED", failureReason: "Unreadable" }),
      analysis("ast_pending", { status: "PENDING" }),
    ];
    expect(buildReviewBoard(assets, analyses, templateOf("OWNER")).toAnalyze).toEqual([]);
  });

  it("offers nothing to a role without asset.upload, which the analysis route refuses", () => {
    for (const role of ["VIEWER", "BILLING"] as const) {
      expect(buildReviewBoard([asset("ast_new")], [], templateOf(role)).toAnalyze).toEqual([]);
    }
    expect(buildReviewBoard([asset("ast_new")], [], ["analysis.review"]).toAnalyze).toEqual([]);
    expect(buildReviewBoard([asset("ast_new")], [], ["asset.upload"]).toAnalyze).toHaveLength(1);
  });
});
