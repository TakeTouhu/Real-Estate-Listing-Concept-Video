import { describe, expect, it, vi } from "vitest";
import { AppError } from "@app/shared";
import {
  CONTENT_CATEGORIES,
  NO_PHOTO_SOURCE,
  UNAVAILABLE_CONTENT_MODERATOR,
  acceptVerdict,
  type ContentCheckRequest,
} from "../index";

/** The notes, the Avoid notes and the photos of scenes 1 and 2, whose reads fail the test if called. */
function request(): ContentCheckRequest {
  const read = vi.fn(() => Promise.reject(new Error("the photo was read")));
  return {
    organizationId: "org_1",
    texts: [
      { item: { kind: "NOTES" }, text: "bright and calm" },
      { item: { kind: "AVOID_NOTES" }, text: "no music" },
    ],
    photos: [
      { item: { kind: "PHOTO", position: 1 }, assetId: "asset_1", read },
      { item: { kind: "PHOTO", position: 2 }, assetId: "asset_2", read },
    ],
  };
}

const EVERY_ITEM = [
  { kind: "NOTES" },
  { kind: "AVOID_NOTES" },
  { kind: "PHOTO", position: 1 },
  { kind: "PHOTO", position: 2 },
];
const MALFORMED = { kind: "UNAVAILABLE", cause: "MALFORMED" };

describe("the categories", () => {
  it("are ADR-0052 Decision 15's eleven, one code each", () => {
    expect(CONTENT_CATEGORIES).toEqual([
      "SEXUAL",
      "MINOR_SEXUALIZATION",
      "VIOLENCE",
      "SELF_HARM",
      "HATE",
      "EXTREMISM",
      "ILLEGAL_ACTIVITY",
      "PRIVACY_ABUSE",
      "IMPERSONATION",
      "FRAUD",
      "PROVIDER_POLICY",
    ]);
  });
});

describe("acceptVerdict (ADR-0249 Decision 2)", () => {
  it("accepts ALLOWED only when it names every item of the request, in any order", () => {
    expect(acceptVerdict(request(), { kind: "ALLOWED", checked: [...EVERY_ITEM].reverse() })).toEqual({
      kind: "ALLOWED",
    });
  });

  it("refuses an ALLOWED that leaves an item out, names one not asked, or names none", () => {
    for (const checked of [
      EVERY_ITEM.slice(1),
      [...EVERY_ITEM, { kind: "PHOTO", position: 3 }],
      [...EVERY_ITEM.slice(0, 3), { kind: "PHOTO", position: 3 }],
      [...EVERY_ITEM.slice(0, 3), { kind: "PHOTO", position: 1.5 }],
      [...EVERY_ITEM, { kind: "TITLE" }],
      [...EVERY_ITEM.slice(0, 3), { kind: "PHOTO", position: 0 }],
      undefined,
    ]) {
      expect(acceptVerdict(request(), { kind: "ALLOWED", checked })).toEqual(MALFORMED);
    }
  });

  it("passes UNAVAILABLE on with its own cause", () => {
    expect(acceptVerdict(request(), { kind: "UNAVAILABLE" })).toEqual({ kind: "UNAVAILABLE", cause: "UNAVAILABLE" });
  });

  it("accepts a block on items of the request, rebuilt from the item and category alone", () => {
    const verdict = acceptVerdict(request(), {
      kind: "BLOCKED",
      findings: [
        { item: { kind: "PHOTO", position: 2, url: "https://vendor.example/p" }, category: "VIOLENCE", score: 0.9 },
        { item: { kind: "AVOID_NOTES" }, category: "PROVIDER_POLICY", reason: "vendor prose" },
      ],
    });
    expect(verdict).toEqual({
      kind: "BLOCKED",
      findings: [
        { item: { kind: "PHOTO", position: 2 }, category: "VIOLENCE" },
        { item: { kind: "AVOID_NOTES" }, category: "PROVIDER_POLICY" },
      ],
    });
    expect(JSON.stringify(verdict)).not.toMatch(/vendor|score|0\.9/);
  });

  it("refuses a block with no findings, on an item not asked, or with an unknown category", () => {
    for (const findings of [
      [],
      undefined,
      [{ item: { kind: "PHOTO", position: 3 }, category: "HATE" }],
      [{ item: { kind: "NOTES" }, category: "NUDITY" }],
      [{ item: { kind: "NOTES" } }],
      ["HATE"],
    ]) {
      expect(acceptVerdict(request(), { kind: "BLOCKED", findings })).toEqual(MALFORMED);
    }
  });

  it("refuses what is not a verdict", () => {
    for (const raw of [undefined, null, "ALLOWED", [], {}, { kind: "OK" }]) {
      expect(acceptVerdict(request(), raw)).toEqual(MALFORMED);
    }
  });

  it("acts on no answer to a request with no item, an item that is not one, or one item twice", () => {
    const asked = request();
    const photo = asked.photos[0]!;
    const notes = [{ kind: "NOTES" }, { kind: "AVOID_NOTES" }];
    for (const [photos, checked] of [
      [[{ ...photo, item: { kind: "PHOTO" as const, position: 0 } }], notes],
      [[{ ...photo, item: { kind: "PHOTO" as const, position: 1.5 } }], [...notes, { kind: "PHOTO", position: 1.5 }]],
      [[photo, { ...photo, assetId: "asset_2" }], [...notes, { kind: "PHOTO", position: 1 }]],
    ] as const) {
      const bad = { ...asked, photos };
      for (const raw of [
        { kind: "ALLOWED", checked },
        { kind: "UNAVAILABLE" },
        { kind: "BLOCKED", findings: [{ item: { kind: "NOTES" }, category: "HATE" }] },
      ]) {
        expect(acceptVerdict(bad, raw)).toEqual(MALFORMED);
      }
    }
    expect(acceptVerdict({ ...asked, texts: [], photos: [] }, { kind: "ALLOWED", checked: [] })).toEqual(MALFORMED);
  });

  it("refuses an answer that throws while it is read", () => {
    const raw = {
      get kind(): string {
        throw new Error("boom https://vendor.example");
      },
    };
    expect(acceptVerdict(request(), raw)).toEqual(MALFORMED);
  });
});

describe("where no check can run", () => {
  it("answers every request UNAVAILABLE and reads no photo", async () => {
    const asked = request();
    await expect(UNAVAILABLE_CONTENT_MODERATOR.check(asked)).resolves.toEqual({ kind: "UNAVAILABLE" });
    expect(asked.photos[0]!.read).not.toHaveBeenCalled();
  });

  it("has a photo source whose every read rejects", async () => {
    const read = NO_PHOTO_SOURCE.readerFor("org_1", "asset_1");
    await expect(read()).rejects.toBeInstanceOf(AppError);
    await expect(read()).rejects.toMatchObject({ code: "CONFIGURATION_ERROR" });
  });
});
