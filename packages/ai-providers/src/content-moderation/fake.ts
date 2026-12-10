import { AppError, type ServerEnv } from "@app/shared";
import {
  CONTENT_CATEGORIES,
  type ContentCheckRequest,
  type ContentCategory,
  type ContentFinding,
  type ContentModerator,
  type ContentVerdict,
} from "@app/domain";

/**
 * The test content check (PT-20a, ADR-0249 Decision 4): fixed triggers, no word list, no network, and no photo read.
 * A text holding `[fake-content:block:<CATEGORY>]` is blocked for that category, one of the eleven; a marker naming
 * any other category is a block that maps to none, so the answer is `UNAVAILABLE`, as for a vendor (Decision 2). A
 * text holding `[fake-content:unavailable]` makes the answer `UNAVAILABLE`. A photo whose asset id the factory was
 * given is blocked for the category given with it. Everything else is allowed, naming every item it checked.
 */
export interface FakeContentModeratorOptions {
  /** Asset id to the category its photo is blocked for. */
  readonly blockedPhotos?: ReadonlyMap<string, ContentCategory>;
}

const UNAVAILABLE_MARKER = "[fake-content:unavailable]";
const BLOCK_MARKER = /\[fake-content:block:([A-Z_]*)\]/g;

const isCategory = (value: string): value is ContentCategory =>
  (CONTENT_CATEGORIES as readonly string[]).includes(value);

/**
 * Refused, as the test provider's route is, when the given or the ambient `NODE_ENV` is `production`, with no
 * override, and unless `VIDEO_PROVIDER` is `fake` (C-12), so it never stands in front of a paid route.
 */
export function createFakeContentModerator(
  env: Pick<ServerEnv, "NODE_ENV" | "VIDEO_PROVIDER">,
  options: FakeContentModeratorOptions = {},
): ContentModerator {
  if (env.NODE_ENV === "production" || process.env.NODE_ENV === "production") {
    throw new AppError("CONFIGURATION_ERROR", "The test content check is refused in production");
  }
  if (env.VIDEO_PROVIDER !== "fake") {
    throw new AppError("CONFIGURATION_ERROR", "The test content check needs VIDEO_PROVIDER=fake");
  }
  const blockedPhotos = new Map(options.blockedPhotos ?? []);
  return Object.freeze({
    check: (request: ContentCheckRequest): Promise<ContentVerdict> => Promise.resolve(answer(request, blockedPhotos)),
  });
}

function answer(request: ContentCheckRequest, blockedPhotos: ReadonlyMap<string, ContentCategory>): ContentVerdict {
  const findings: ContentFinding[] = [];
  for (const { item, text } of request.texts) {
    if (text.includes(UNAVAILABLE_MARKER)) return { kind: "UNAVAILABLE" };
    for (const [, named = ""] of text.matchAll(BLOCK_MARKER)) {
      if (!isCategory(named)) return { kind: "UNAVAILABLE" };
      findings.push({ item, category: named });
    }
  }
  for (const { item, assetId } of request.photos) {
    const category = blockedPhotos.get(assetId);
    if (category !== undefined) findings.push({ item, category });
  }
  if (findings.length > 0) return { kind: "BLOCKED", findings };
  return { kind: "ALLOWED", checked: [...request.texts, ...request.photos].map(({ item }) => item) };
}
