import {
  CONTENT_CATEGORIES,
  type ContentCategory,
  type ContentCheckRequest,
  type ContentFinding,
  type ContentItem,
} from "./port";

/**
 * A moderator's answer, as the start may act on it (C-4). `UNAVAILABLE` says why: the moderator said so, or its
 * answer broke a rule (`MALFORMED`). Either refuses the start; the cause is for the log alone (C-5).
 */
export type AcceptedContentVerdict =
  | { readonly kind: "ALLOWED" }
  | { readonly kind: "BLOCKED"; readonly findings: readonly ContentFinding[] }
  | { readonly kind: "UNAVAILABLE"; readonly cause: "UNAVAILABLE" | "MALFORMED" };

const MALFORMED: AcceptedContentVerdict = Object.freeze({ kind: "UNAVAILABLE", cause: "MALFORMED" });
const UNAVAILABLE: AcceptedContentVerdict = Object.freeze({ kind: "UNAVAILABLE", cause: "UNAVAILABLE" });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One key per item: `NOTES`, `AVOID_NOTES`, or `PHOTO:<position>`; `null` for what is not an item. */
function itemKey(value: unknown): string | null {
  if (!isRecord(value)) return null;
  if (value.kind === "NOTES" || value.kind === "AVOID_NOTES") return value.kind;
  if (value.kind !== "PHOTO") return null;
  const position = value.position;
  return typeof position === "number" && Number.isSafeInteger(position) && position >= 1 ? `PHOTO:${position}` : null;
}

const isCategory = (value: unknown): value is ContentCategory =>
  typeof value === "string" && (CONTENT_CATEGORIES as readonly string[]).includes(value);

/**
 * The verdict rules of ADR-0249 Decision 2, for every moderator, the fake and PT-26's adapters alike. The answer is
 * read as untrusted: whatever breaks a rule, or throws while it is read, is `MALFORMED`, never `ALLOWED`. `ALLOWED`
 * holds only when it names every item of the request and nothing else. `BLOCKED` needs at least one finding, each on
 * an item of the request and in one of the eleven categories. Findings come back rebuilt from their item and category
 * alone, so nothing else a moderator adds is passed on.
 */
export function acceptVerdict(request: ContentCheckRequest, raw: unknown): AcceptedContentVerdict {
  try {
    return accept(request, raw);
  } catch {
    return MALFORMED;
  }
}

function accept(request: ContentCheckRequest, raw: unknown): AcceptedContentVerdict {
  const asked = new Map<string, ContentItem>();
  for (const { item } of [...request.texts, ...request.photos]) {
    // A request with no item, an item that is not one, or one item twice is a defect: no answer to it is acted on.
    const key = itemKey(item);
    if (key === null || asked.has(key)) return MALFORMED;
    asked.set(key, item);
  }
  if (asked.size === 0 || !isRecord(raw)) return MALFORMED;
  switch (raw.kind) {
    case "UNAVAILABLE":
      return UNAVAILABLE;
    case "ALLOWED": {
      if (!Array.isArray(raw.checked)) return MALFORMED;
      const checked = new Set<string>();
      for (const item of raw.checked) {
        const key = itemKey(item);
        if (key === null || !asked.has(key)) return MALFORMED;
        checked.add(key);
      }
      return checked.size === asked.size ? Object.freeze({ kind: "ALLOWED" }) : MALFORMED;
    }
    case "BLOCKED": {
      if (!Array.isArray(raw.findings) || raw.findings.length === 0) return MALFORMED;
      const findings: ContentFinding[] = [];
      for (const finding of raw.findings) {
        if (!isRecord(finding) || !isCategory(finding.category)) return MALFORMED;
        const key = itemKey(finding.item);
        const item = key === null ? undefined : asked.get(key);
        if (item === undefined) return MALFORMED;
        findings.push(Object.freeze({ item, category: finding.category }));
      }
      return Object.freeze({ kind: "BLOCKED", findings: Object.freeze(findings) });
    }
    default:
      return MALFORMED;
  }
}
