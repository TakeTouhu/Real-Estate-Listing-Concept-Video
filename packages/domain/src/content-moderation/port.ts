import { AppError } from "@app/shared";

/**
 * The content check of ADR-0052 Decision 15 at a video's start (PT-20a, ADR-0249): its own port and vocabulary, apart
 * from ADR-0014's integrity check in `storyboard/moderation.ts`, as Decision 15 keeps the two apart. Nothing calls it
 * yet: the start takes it in PT-20b1. The port carries ids and the customer's own text, never a storage key, a link
 * or vendor text.
 */

/** Decision 15's eleven categories, in its order, one closed code each (C-1). No word list. */
export const CONTENT_CATEGORIES = [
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
] as const;
export type ContentCategory = (typeof CONTENT_CATEGORIES)[number];

/** The customer's notes, their Avoid notes (C-7), each checked once however many scenes carry it. */
export type ContentTextItem = { readonly kind: "NOTES" } | { readonly kind: "AVOID_NOTES" };
/** The photo of the scene at `position`, counted from 1 as the storyboard numbers its scenes. */
export interface ContentPhotoItem {
  readonly kind: "PHOTO";
  readonly position: number;
}
export type ContentItem = ContentTextItem | ContentPhotoItem;

export interface ContentCheckText {
  readonly item: ContentTextItem;
  /** Untrusted customer text. Never logged, echoed or copied into a verdict. */
  readonly text: string;
}

export interface ContentCheckPhoto {
  readonly item: ContentPhotoItem;
  readonly assetId: string;
  /** The photo's bytes, through the read the start bound to the organization and the asset (C-2). */
  read(): Promise<Uint8Array>;
}

/** Everything one start checks, in one call (C-3). */
export interface ContentCheckRequest {
  readonly organizationId: string;
  readonly texts: readonly ContentCheckText[];
  readonly photos: readonly ContentCheckPhoto[];
}

/** An item and a category only: no vendor prose, score or text (C-3). */
export interface ContentFinding {
  readonly item: ContentItem;
  readonly category: ContentCategory;
}

/**
 * A moderator's answer. `ALLOWED` names each item it checked, so an answer that leaves one out is refused (C-4); a
 * vendor block that maps to no category is `UNAVAILABLE`.
 */
export type ContentVerdict =
  | { readonly kind: "ALLOWED"; readonly checked: readonly ContentItem[] }
  | { readonly kind: "BLOCKED"; readonly findings: readonly ContentFinding[] }
  | { readonly kind: "UNAVAILABLE" };

export interface ContentModerator {
  check(request: ContentCheckRequest): Promise<ContentVerdict>;
}

/**
 * Binds a photo's read to an organization and an asset (C-2). The read returns the normalized JPEG's bytes once their
 * stored digest is checked, never a key or a link; nothing is read until it is called.
 */
export interface ModerationPhotoSource {
  readerFor(organizationId: string, assetId: string): () => Promise<Uint8Array>;
}

/**
 * The moderator wherever no check can run (C-13): every request is answered `UNAVAILABLE`, which refuses the start.
 * It reads nothing.
 */
export const UNAVAILABLE_CONTENT_MODERATOR: ContentModerator = Object.freeze({
  check: (): Promise<ContentVerdict> => Promise.resolve(Object.freeze({ kind: "UNAVAILABLE" as const })),
});

/**
 * The photo source until PT-26 builds the real one with its adapter (C-2): every read rejects, so an adapter that
 * reads photos fails closed. The fake never reads.
 */
export const NO_PHOTO_SOURCE: ModerationPhotoSource = Object.freeze({
  readerFor: () => () =>
    Promise.reject(new AppError("CONFIGURATION_ERROR", "No photo source is wired for the content check")),
});
