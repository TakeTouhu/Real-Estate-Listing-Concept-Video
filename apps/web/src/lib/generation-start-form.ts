import {
  MAX_IDEMPOTENCY_KEY_LENGTH,
  type GenerationQualityTier,
  type StartGenerationInput,
  type StartGenerationOutcome,
} from "@app/domain";
import { AppError } from "@app/shared";

/**
 * The start form (GS-10c, ADR-0111 Decision 3): what the start page showed,
 * carried back as fields, where the route sends the customer after a start,
 * and the words for every way a start can be refused. Shape only; the start
 * service decides the rest.
 */

const QUALITIES: readonly GenerationQualityTier[] = ["NORMAL", "HIGH_QUALITY"];
/** The ids the app makes: a prefix and URL-safe base64, up to 64 characters. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Visible ASCII, which is what the start page makes a key of. */
const KEY = new RegExp(`^[!-~]{1,${MAX_IDEMPOTENCY_KEY_LENGTH}}$`);

/** Whether a value can be one of the app's ids. */
export function isId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

function id(value: unknown): string | null {
  return isId(value) ? value : null;
}

/** The Property the start page belongs to, which only says where to send the customer. */
export function readPropertyId(form: FormData): string | null {
  return id(form.get("propertyId"));
}

/** The start the form carries, or `null` when it cannot be one. */
export function readGenerationStartForm(videoProjectId: string, form: FormData): StartGenerationInput | null {
  const organizationId = id(form.get("organizationId"));
  const qualityTier = QUALITIES.find((candidate) => candidate === form.get("qualityTier"));
  const key = form.get("idempotencyKey");
  const sent = form.getAll("sceneId");
  // In the order the page listed them, which is the storyboard's.
  const sceneIds = sent.map(id).filter((sceneId): sceneId is string => sceneId !== null);
  if (
    organizationId === null ||
    qualityTier === undefined ||
    typeof key !== "string" ||
    !KEY.test(key) ||
    sceneIds.length === 0 ||
    sceneIds.length !== sent.length
  ) {
    return null;
  }
  return {
    organizationId,
    videoProjectId,
    idempotencyKey: key,
    confirmed: { qualityTier, storyboardSceneIds: sceneIds },
  };
}

/** The pages a start lands on: the project's own, and its start page (GS-10d). */
export function startPages(propertyId: string, videoProjectId: string): { project: string; start: string } {
  const project = `/properties/${encodeURIComponent(propertyId)}/video-projects/${encodeURIComponent(videoProjectId)}`;
  return { project, start: `${project}/start` };
}

/**
 * What the project page shows of the start (GS-10d, ADR-0112 Decision 4): a
 * link to the start page for a member holding `video.generate` and
 * `unit.consume`, and the notice after a start (`?started=1`), both only where
 * the start is built.
 */
export function startOnProjectPage(
  built: boolean,
  permissions: readonly string[],
  propertyId: string,
  videoProjectId: string,
  startedParam: string | readonly string[] | undefined,
): { readonly startHref: string | null; readonly started: boolean } {
  const mayStart = permissions.includes("video.generate") && permissions.includes("unit.consume");
  return {
    startHref: built && mayStart ? startPages(propertyId, videoProjectId).start : null,
    started: built && startedParam === "1",
  };
}

export const NOT_USABLE = "The start request could not be read. Nothing was started. Review the video again.";

/**
 * Where a start's answer sends the customer: the project page when the video
 * started, now or by this same confirmation before; else the start page, saying
 * why nothing was started there.
 */
export type StartLanding = { readonly to: "PROJECT" } | { readonly to: "START"; readonly message: string };

const REFUSALS: Record<Exclude<StartGenerationOutcome["kind"], "STARTED" | "ALREADY_STARTED">, string> = {
  VIDEO_EXISTS: "This project already has a video, in progress or delivered. Nothing new was started.",
  STORYBOARD_CHANGED: "The storyboard changed after you reviewed it. Nothing was started. Review it again.",
  QUALITY_CHANGED: "The project's quality changed after you reviewed it. Nothing was started. Review it again.",
  QUALITY_NOT_OFFERED: "Videos of this project's quality cannot be made yet. Nothing was started.",
  SCENE_LENGTHS_NOT_SUPPORTED: "Some scenes are a length this video cannot be made at. Nothing was started.",
  SETTINGS_NOT_SUPPORTED: "This video cannot be made with this project's settings. Nothing was started.",
  LENGTH_NOT_SUPPORTED: "The storyboard is longer than a video VTaVision makes. Nothing was started.",
  NO_PLAN: "This organization has no plan yet, or its plan has not started. Nothing was started.",
  STORAGE_FULL: "This organization's storage is full. Nothing was started.",
  INSUFFICIENT_UNITS: "There are not enough Units for this video. Nothing was started.",
};

export function landingFor(outcome: StartGenerationOutcome): StartLanding {
  if (outcome.kind === "STARTED" || outcome.kind === "ALREADY_STARTED") return { to: "PROJECT" };
  return { to: "START", message: REFUSALS[outcome.kind] };
}

/** The start page's own failure: the start may or may not have happened, and a retry is safe. */
export const START_NOT_CONFIRMED =
  "The start could not be confirmed. Review it and try again: a video already started is not started twice.";

/**
 * The words for a start that failed.
 *
 * A refused permission and a project not found are judged before the start
 * reads its key, so a retry of a start that did happen, by a member who has
 * since lost a permission or the project, gets them too: they say nothing
 * *new* was started. A storyboard that cannot be started is judged after the
 * key, so nothing was. Any other failure may have come after the write; a
 * retry is safe, since a project's video is never started twice (ADR-0110).
 */
export function failureMessage(error: AppError): string {
  switch (error.code) {
    case "FORBIDDEN":
      return "You cannot start videos for this project. Nothing new was started.";
    case "NOT_FOUND":
      return "The video project was not found. Nothing new was started.";
    case "VALIDATION_FAILED":
      return "This storyboard cannot be started as it is. Nothing was started. Review it again.";
    default:
      return START_NOT_CONFIRMED;
  }
}
