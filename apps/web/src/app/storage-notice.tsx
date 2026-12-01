import type { StorageNotice as Level } from "@app/domain";

/** Each level's sentence (PT-5c, ADR-0204 Decision 5; English, CTO call C17). No figure, which few members may see. */
export const STORAGE_NOTICES: Readonly<Record<Level, string>> = {
  WARN_80: "This organization has used 80% of its storage.",
  WARN_90: "This organization has used 90% of its storage. New uploads and new videos stop at 100%.",
  FULL: "This organization's storage is full. New uploads and new videos are refused until space is freed.",
};

/** The organization's storage notice, computed on each render (Q9); nothing below 80% or for a member none reaches. */
export function StorageNotice({ notice }: { readonly notice: Level | null }) {
  return notice === null ? null : (
    <p className="status-bad" role="status" data-storage-notice={notice}>
      {STORAGE_NOTICES[notice]}
    </p>
  );
}
