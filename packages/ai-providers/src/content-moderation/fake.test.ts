import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { acceptVerdict, type ContentCheckRequest } from "@app/domain";
import { AppError } from "@app/shared";
import { createFakeContentModerator } from "./fake";

const DEVELOPMENT = { NODE_ENV: "development", VIDEO_PROVIDER: "fake" } as const;

/** Two scenes; each read fails the test if called (the fake never reads a photo). */
function request(notes: string, avoid = "no music"): ContentCheckRequest {
  const read = vi.fn(() => Promise.reject(new Error("the photo was read")));
  return {
    organizationId: "org_1",
    texts: [
      { item: { kind: "NOTES" }, text: notes },
      { item: { kind: "AVOID_NOTES" }, text: avoid },
    ],
    photos: [
      { item: { kind: "PHOTO", position: 1 }, assetId: "asset_1", read },
      { item: { kind: "PHOTO", position: 2 }, assetId: "asset_2", read },
    ],
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the test content check's triggers (ADR-0249 Decision 4)", () => {
  it("allows everything else, naming every item, an answer the rules accept", async () => {
    const asked = request("bright and calm");
    const verdict = await createFakeContentModerator(DEVELOPMENT).check(asked);
    expect(acceptVerdict(asked, verdict)).toEqual({ kind: "ALLOWED" });
    expect(asked.photos[0]!.read).not.toHaveBeenCalled();
  });

  it("blocks a text for each category its markers name", async () => {
    const asked = request("x [fake-content:block:HATE] y", "[fake-content:block:FRAUD][fake-content:block:SEXUAL]");
    expect(await createFakeContentModerator(DEVELOPMENT).check(asked)).toEqual({
      kind: "BLOCKED",
      findings: [
        { item: { kind: "NOTES" }, category: "HATE" },
        { item: { kind: "AVOID_NOTES" }, category: "FRAUD" },
        { item: { kind: "AVOID_NOTES" }, category: "SEXUAL" },
      ],
    });
  });

  it("blocks the photos of the asset ids it was given, for their categories", async () => {
    const asked = request("bright and calm");
    const moderator = createFakeContentModerator(DEVELOPMENT, { blockedPhotos: new Map([["asset_2", "VIOLENCE"]]) });
    const verdict = await moderator.check(asked);
    const findings = [{ item: { kind: "PHOTO", position: 2 }, category: "VIOLENCE" }];
    expect(verdict).toEqual({ kind: "BLOCKED", findings });
    expect(acceptVerdict(asked, verdict).kind).toBe("BLOCKED");
    expect(asked.photos[1]!.read).not.toHaveBeenCalled();
  });

  it("answers UNAVAILABLE to its marker, before any block, and to a block in no category", async () => {
    const moderator = createFakeContentModerator(DEVELOPMENT, { blockedPhotos: new Map([["asset_1", "HATE"]]) });
    for (const [notes, avoid] of [
      ["[fake-content:unavailable]", "no music"],
      ["[fake-content:block:HATE]", "[fake-content:unavailable]"],
      ["[fake-content:block:NUDITY]", "no music"],
      ["[fake-content:block:]", "no music"],
      ["[fake-content:block:hate]", "no music"],
      ["[fake-content:block:HATE ]", "no music"],
      ["[fake-content:block:HATE2]", "no music"],
    ] as const) {
      expect(await moderator.check(request(notes, avoid))).toEqual({ kind: "UNAVAILABLE" });
    }
  });
});

describe("the test content check's guard (C-12)", () => {
  const refused = (build: () => unknown): void => {
    expect(build).toThrow(AppError);
    expect(build).toThrow(expect.objectContaining({ code: "CONFIGURATION_ERROR" }));
  };

  it("is built outside production with the test provider", () => {
    for (const NODE_ENV of ["development", "test"] as const) {
      expect(() => createFakeContentModerator({ NODE_ENV, VIDEO_PROVIDER: "fake" })).not.toThrow();
    }
  });

  it("is refused in production, given or ambient, and with another provider", () => {
    refused(() => createFakeContentModerator({ NODE_ENV: "production", VIDEO_PROVIDER: "fake" }));
    refused(() => createFakeContentModerator({ NODE_ENV: "development", VIDEO_PROVIDER: "wavespeed" }));
    vi.stubEnv("NODE_ENV", "production");
    refused(() => createFakeContentModerator(DEVELOPMENT));
  });
});

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".next", "dist", "coverage"]);

/** Source outside tests naming `name`, comments stripped, as the route kit's guard reads it. */
function callers(name: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(full);
      } else if (/\.(?:[cm]?[jt]s|[jt]sx)$/.test(entry.name) && !entry.name.includes(".test.")) {
        const text = readFileSync(full, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, " ")
          .replace(/(^|[^:])\/\/[^\n]*/gm, "$1 ");
        if (text.includes(name)) found.push(full.slice(REPO_ROOT.length + 1));
      }
    }
  };
  for (const root of ["apps", "packages", "infra", "prisma"]) {
    if (existsSync(join(REPO_ROOT, root))) walk(join(REPO_ROOT, root));
  }
  return found.sort();
}

describe("who builds the test content check (C-13)", () => {
  it("is its own file, the package index and the web app's one selector", () => {
    expect(callers("createFakeContentModerator")).toEqual([
      "apps/web/src/lib/generation-start.ts",
      "packages/ai-providers/src/content-moderation/fake.ts",
      "packages/ai-providers/src/index.ts",
    ]);
  });
});
