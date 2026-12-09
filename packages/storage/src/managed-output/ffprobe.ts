import { execFile } from "node:child_process";
import { AppError } from "@app/shared";
import type { ProcessRunInput, ProcessRunOutcome, ProcessRunner } from "./process-runner";
import {
  ISO_BMFF_CONTAINER,
  type CleanMasterInspector,
  type CleanMasterRaster,
  type InspectCleanMasterOutcome,
  type ManagedOutputMediaFacts,
  type ManagedOutputMediaInvalidReason,
} from "@app/domain";
import {
  ManagedOutputMediaValidationDefect,
  type ManagedOutputMediaProbe,
  type ManagedOutputMediaProbeOutcome,
} from "./media-validation";

/**
 * The dormant `ffprobe`-backed media inspector.
 *
 * ## What this proves, and what it does not
 *
 * Container inspection is **not** a full-frame decode verification. `ffprobe`
 * reads container metadata and stream headers; it does not decode every frame,
 * and a file it describes happily can still contain corrupt pictures. Nothing
 * here may be described as proving the output is "fully playable". A later,
 * reviewed phase may add a bounded or complete decode pass if the product needs
 * that guarantee; this phase deliberately stops at container and stream facts.
 *
 * ## No shell, ever
 *
 * The inspector is invoked through `execFile` with `shell: false`. There is no
 * command string anywhere in this module — nothing is interpolated, quoted or
 * escaped, because nothing is parsed by a shell. The only variable argument is a
 * path this process created in its own temporary directory; a bucket, key,
 * provider URL, signed location or customer filename is never passed.
 *
 * ## Bounded
 *
 * The subprocess runs under a validated timeout and a validated stdout ceiling.
 * Output beyond the ceiling terminates the process rather than accumulating, a
 * timeout kills it, and stderr is discarded rather than captured into anything
 * that could be surfaced.
 *
 * ## Availability is not invalidity
 *
 * A program that runs and exits non-zero is evidence about the *file*:
 * `PROBE_REJECTED`. A program that cannot be launched at all is evidence about
 * the *deployment*, and is a fixed configuration defect — never a claim that the
 * customer's video is broken. A timeout is neither, and is retryable.
 */

// The subprocess seam moved to `process-runner.ts` when a second adapter needed
// it; it is re-exported here so every existing importer keeps working and the
// vocabulary has exactly one definition.
export type { ProcessRunInput, ProcessRunOutcome, ProcessRunner } from "./process-runner";

/** 15 seconds: generous for metadata inspection, far below any request budget. */
export const DEFAULT_PROBE_TIMEOUT_MS = 15_000;
/** 1 MiB of JSON is already far more than a stream listing needs. */
export const DEFAULT_PROBE_MAX_STDOUT_BYTES = 1_048_576;
/** Hard bounds, so a configuration cannot remove the bound entirely. */
export const MAX_PROBE_TIMEOUT_MS = 120_000;
export const MAX_PROBE_STDOUT_BYTES = 8 * 1_048_576;
/** The default program name. No environment variable is introduced this phase. */
export const DEFAULT_PROBE_PROGRAM = "ffprobe";
/**
 * The production worker's program (ADR-0239): Debian's, by absolute path, so no `PATH` chooses it. The worker's image
 * installs it with FFmpeg from Debian's package (ADR-0176 Decision 2). The development pipeline keeps the default.
 */
export const PRODUCTION_PROBE_PROGRAM = "/usr/bin/ffprobe";

export interface FfprobeMediaProbeConfig {
  /** Injected for a future composition; defaults to the bare program name. */
  readonly programPath?: string;
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
}

export interface FfprobeMediaProbeDeps {
  readonly runner: ProcessRunner;
}

export function validateProbeTimeoutMs(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_PROBE_TIMEOUT_MS
  ) {
    throw new AppError(
      "CONFIGURATION_ERROR",
      "Media inspector timeout must be a positive safe integer no greater than 120s",
    );
  }
  return value;
}

export function validateProbeMaxStdoutBytes(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_PROBE_STDOUT_BYTES
  ) {
    throw new AppError(
      "CONFIGURATION_ERROR",
      "Media inspector stdout limit must be a positive safe integer no greater than 8 MiB",
    );
  }
  return value;
}

/**
 * The fixed argument vector. The only variable element is the
 * application-created local path, appended last.
 */
export function ffprobeArgsFor(localPath: string): readonly string[] {
  return ["-v", "error", "-of", "json", "-show_format", "-show_streams", localPath];
}

// ---------------------------------------------------------------------------
// JSON → normalized facts. Infrastructure-local; raw JSON never leaves here.
// ---------------------------------------------------------------------------

/** MP4-family (ISO Base Media File Format) `format_name` tokens ffprobe emits. */
const ISO_BMFF_FORMAT_TOKENS: ReadonlySet<string> = new Set([
  "mp4",
  "m4a",
  "m4v",
  "mov",
  "3gp",
  "3g2",
  "mj2",
  "isom",
  "f4v",
  "qt",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A finite, positive number — from JSON, so it may be a numeric string. */
function finitePositiveNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/** A positive safe-integer dimension — from JSON, so possibly a numeric string. */
function positiveSafeInteger(value: unknown): number | null {
  const asNumber = finitePositiveNumber(value);
  if (asNumber === null) return null;
  return Number.isSafeInteger(asNumber) ? asNumber : null;
}

/**
 * Whether a stream is an embedded attached picture (cover art), not video.
 *
 * ffprobe reports cover art inside an MP4-family container as a stream whose
 * `codec_type` is `"video"` with `disposition.attached_pic` set — a single
 * still image, typically with perfectly plausible width and height. An
 * audio-only podcast or M4A with album art therefore *looks* like it has a
 * video stream, which is exactly the confusion this rules out. The numeric
 * string form is accepted alongside the number because the value is JSON from
 * an external tool; excluding artwork more eagerly can never reject a real
 * video stream.
 */
function isAttachedPicture(stream: Record<string, unknown>): boolean {
  if (!isRecord(stream.disposition)) return false;
  const attached: unknown = stream.disposition.attached_pic;
  return attached === 1 || attached === "1";
}

/**
 * Whether a stream is a *usable* video stream: real moving pictures.
 *
 * "Video stream" throughout this policy means this, not merely
 * `codec_type === "video"`. Attached artwork is not the customer's video, so it
 * never counts toward `videoStreamCount`, never becomes the primary video
 * stream, and never supplies the duration fallback. A file that carries artwork
 * *in addition to* a real video stream stays valid — the artwork is skipped,
 * not held against it.
 */
export function isUsableVideoStream(stream: unknown): boolean {
  if (!isRecord(stream)) return false;
  if (stream.codec_type !== "video") return false;
  return !isAttachedPicture(stream);
}

/**
 * Whether the reported `format_name` names an MP4-family container.
 *
 * ffprobe reports a comma-separated candidate list; any ISO-BMFF member is
 * enough. The *filename* is never consulted — the managed key is extensionless
 * by design, and an extension would prove nothing anyway.
 */
export function isIsoBmffFormatName(formatName: unknown): boolean {
  if (typeof formatName !== "string") return false;
  return formatName
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .some((token) => ISO_BMFF_FORMAT_TOKENS.has(token));
}

/** The document's streams that are objects, in ffprobe's order. */
function streamsOf(document: Record<string, unknown>): Record<string, unknown>[] {
  const rawStreams = document.streams;
  return Array.isArray(rawStreams) ? rawStreams.filter(isRecord) : [];
}

/**
 * The document's usable video streams, in ffprobe's order; the first is the
 * primary one, for the media policy and the Clean Master inspector alike.
 *
 * Primary video stream determinism: the first *usable* video stream ffprobe
 * lists — attached artwork is skipped, so an audio-only file with cover art
 * has no video stream at all, and a real video that also carries artwork still
 * selects the real one regardless of listing order.
 */
function usableVideoStreams(document: Record<string, unknown>): Record<string, unknown>[] {
  return streamsOf(document).filter(isUsableVideoStream);
}

/**
 * Interpret one parsed ffprobe document under the closed media policy.
 *
 * Returns normalized facts or a fixed refusal reason. Nothing from the document
 * escapes: no `format_name`, no codec names, no filename, no tags.
 */
export function interpretFfprobeDocument(
  document: unknown,
): { readonly kind: "FACTS"; readonly facts: ManagedOutputMediaFacts } | {
  readonly kind: "INVALID";
  readonly reason: ManagedOutputMediaInvalidReason;
} {
  if (!isRecord(document)) return { kind: "INVALID", reason: "CONTAINER_UNSUPPORTED" };

  const format = isRecord(document.format) ? document.format : null;
  if (format === null || !isIsoBmffFormatName(format.format_name)) {
    return { kind: "INVALID", reason: "CONTAINER_UNSUPPORTED" };
  }

  const streams = streamsOf(document);
  const videoStreams = usableVideoStreams(document);
  const audioStreams = streams.filter((s) => s.codec_type === "audio");
  const primaryVideo = videoStreams[0];
  if (primaryVideo === undefined) {
    return { kind: "INVALID", reason: "VIDEO_STREAM_MISSING" };
  }

  const width = positiveSafeInteger(primaryVideo.width);
  const height = positiveSafeInteger(primaryVideo.height);
  if (width === null || height === null) {
    return { kind: "INVALID", reason: "VIDEO_DIMENSIONS_INVALID" };
  }

  // Duration: the container's own duration is preferred. A primary-video-stream
  // duration is accepted as a documented fallback, because a valid MP4 can carry
  // the duration on the track when the format entry is absent.
  const durationSeconds =
    finitePositiveNumber(format.duration) ?? finitePositiveNumber(primaryVideo.duration);
  if (durationSeconds === null) {
    return { kind: "INVALID", reason: "DURATION_INVALID" };
  }
  const durationMs = Math.round(durationSeconds * 1000);
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
    return { kind: "INVALID", reason: "DURATION_INVALID" };
  }

  return {
    kind: "FACTS",
    facts: {
      container: ISO_BMFF_CONTAINER,
      durationMs,
      videoWidth: width,
      videoHeight: height,
      videoStreamCount: videoStreams.length,
      audioStreamCount: audioStreams.length,
    },
  };
}

// ---------------------------------------------------------------------------
// The probe
// ---------------------------------------------------------------------------

export class FfprobeMediaProbe implements ManagedOutputMediaProbe {
  readonly #run: (localPath: string) => Promise<FfprobeRun>;

  constructor(config: FfprobeMediaProbeConfig, deps: FfprobeMediaProbeDeps) {
    this.#run = ffprobeRunnerFor(config, deps);
  }

  async probe(localPath: string): Promise<ManagedOutputMediaProbeOutcome> {
    const run = await this.#run(localPath);
    if (run.kind === "RETRYABLE") return { kind: "RETRYABLE" };
    // It ran and refused the file: structurally unreadable media. The
    // inspector's own diagnostics are not carried.
    if (run.kind === "REJECTED") return { kind: "INVALID", reason: "PROBE_REJECTED" };

    const interpreted = interpretFfprobeDocument(run.document);
    return interpreted.kind === "FACTS"
      ? { kind: "FACTS", facts: interpreted.facts }
      : { kind: "INVALID", reason: interpreted.reason };
  }
}

/** What one bounded `ffprobe` run concluded, before any policy is applied. */
type FfprobeRun =
  | { readonly kind: "DOCUMENT"; readonly document: unknown }
  /** It ran and exited non-zero: it refused the file. */
  | { readonly kind: "REJECTED" }
  /** It could not run this time. Says nothing about the file or the deployment. */
  | { readonly kind: "RETRYABLE" };

/**
 * The one way this module runs `ffprobe`: the validated program, timeout and
 * stdout ceiling, the fixed argument vector, and the closed reading of what
 * happened. Shared by both inspectors, so the media validator and the Clean
 * Master inspector cannot disagree about what a timeout or a missing binary
 * means.
 */
function ffprobeRunnerFor(
  config: FfprobeMediaProbeConfig,
  deps: FfprobeMediaProbeDeps,
): (localPath: string) => Promise<FfprobeRun> {
  const program = config.programPath ?? DEFAULT_PROBE_PROGRAM;
  if (typeof program !== "string" || program.trim().length === 0) {
    throw new AppError("CONFIGURATION_ERROR", "Media inspector program must be non-blank");
  }
  const timeoutMs = validateProbeTimeoutMs(config.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
  const maxStdoutBytes = validateProbeMaxStdoutBytes(
    config.maxStdoutBytes ?? DEFAULT_PROBE_MAX_STDOUT_BYTES,
  );
  const runner = deps.runner;

  return async (localPath) => {
    const outcome = await runner.run({
      program,
      args: ffprobeArgsFor(localPath),
      timeoutMs,
      maxStdoutBytes,
    });

    switch (outcome.kind) {
      case "TIMED_OUT":
        // Neither a statement about the file nor about the deployment.
        return { kind: "RETRYABLE" };
      case "TRANSIENT_FAILURE":
        // The host could not run the inspector this time. The binary may be
        // fine and the video may be fine; nothing here justifies either verdict.
        return { kind: "RETRYABLE" };
      case "LAUNCH_FAILED":
        // The binary is missing or unusable: a deployment defect, never a claim
        // that the customer's video is invalid.
        throw new ManagedOutputMediaValidationDefect("PROBE_PROGRAM_UNAVAILABLE");
      case "OUTPUT_TOO_LARGE":
        throw new ManagedOutputMediaValidationDefect("PROBE_OUTPUT_TOO_LARGE");
      case "EXITED":
        break;
    }

    if (outcome.exitCode !== 0) return { kind: "REJECTED" };

    try {
      return { kind: "DOCUMENT", document: JSON.parse(outcome.stdout) as unknown };
    } catch {
      // Malformed output from a tool that exited zero is a contract violation,
      // not media evidence. The raw text never enters the defect.
      throw new ManagedOutputMediaValidationDefect("PROBE_OUTPUT_MALFORMED");
    }
  };
}

// ---------------------------------------------------------------------------
// The Clean Master inspector (ADR-0076 Decision 3)
// ---------------------------------------------------------------------------

function greatestCommonDivisor(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

/**
 * An `ffprobe` frame rate (`"30/1"`) as a reduced fraction, or `null`.
 *
 * Exact: two positive integers and nothing else. `"0/0"`, ffprobe's "unknown",
 * a decimal, a sign, spaces and a missing value are all `null`, because a frame
 * rate this cannot read exactly is not one it may compare.
 */
export function exactFrameRate(
  value: unknown,
): { readonly numerator: number; readonly denominator: number } | null {
  if (typeof value !== "string") return null;
  const match = value.match(/^([1-9][0-9]*)\/([1-9][0-9]*)$/);
  if (match === null) return null;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) return null;
  const divisor = greatestCommonDivisor(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}

/**
 * Whether a stream asks to be shown turned or flipped: a display matrix in its
 * side data, a rotation there, or a `rotate` tag.
 *
 * FFmpeg applies a display matrix when it decodes, so a master whose coded
 * frames are 1920x1080 under a quarter turn enters the disclosure's filter
 * graph as 1080x1920, with the image cut off. Measured on FFmpeg 6.1.1. A
 * master the composer encodes carries none, so any is refused rather than
 * interpreted.
 */
function carriesOrientation(stream: Record<string, unknown>): boolean {
  const sideData = stream.side_data_list;
  if (
    Array.isArray(sideData) &&
    sideData.some(
      (entry) => isRecord(entry) && (entry.side_data_type === "Display Matrix" || "rotation" in entry),
    )
  ) {
    return true;
  }
  return isRecord(stream.tags) && "rotate" in stream.tags;
}

/**
 * Read a Clean Master's frame size and frame rate from one parsed ffprobe
 * document, or `null` when it is not a video a disclosure can be laid over.
 *
 * The media policy decides first, the one the customer's video is validated
 * under: MP4-family, a usable video stream with real dimensions, a real
 * duration. The primary video stream must then carry no orientation, and its
 * frame rate is its `r_frame_rate`, only when its `avg_frame_rate` is the same
 * fraction: a stream whose average differs from its base rate does not run at
 * the one rate the profile names. Equal rates do not prove a constant one; the
 * composer's own `fps` filter is what makes it constant.
 */
export function interpretCleanMasterRaster(document: unknown): CleanMasterRaster | null {
  const interpreted = interpretFfprobeDocument(document);
  if (interpreted.kind !== "FACTS" || !isRecord(document)) return null;

  const primary = usableVideoStreams(document)[0];
  if (primary === undefined || carriesOrientation(primary)) return null;
  const base = exactFrameRate(primary.r_frame_rate);
  const average = exactFrameRate(primary.avg_frame_rate);
  if (
    base === null ||
    average === null ||
    base.numerator !== average.numerator ||
    base.denominator !== average.denominator
  ) {
    return null;
  }
  return {
    widthPx: interpreted.facts.videoWidth,
    heightPx: interpreted.facts.videoHeight,
    frameRateNumerator: base.numerator,
    frameRateDenominator: base.denominator,
  };
}

/**
 * The `ffprobe`-backed Clean Master inspector: the master's frame size and
 * frame rate, read before the disclosure is laid over it (ADR-0076 Decision 3).
 *
 * The same program, bounds and argument vector as the media validator's probe,
 * and the same reading of a timeout or a missing binary.
 */
export class FfprobeCleanMasterInspector implements CleanMasterInspector {
  readonly #run: (localPath: string) => Promise<FfprobeRun>;

  constructor(config: FfprobeMediaProbeConfig, deps: FfprobeMediaProbeDeps) {
    this.#run = ffprobeRunnerFor(config, deps);
  }

  async inspect({ localPath }: { readonly localPath: string }): Promise<InspectCleanMasterOutcome> {
    const run = await this.#run(localPath);
    if (run.kind === "RETRYABLE") return { kind: "RETRYABLE_FAILURE" };
    if (run.kind === "REJECTED") return { kind: "UNUSABLE" };
    const raster = interpretCleanMasterRaster(run.document);
    return raster === null ? { kind: "UNUSABLE" } : { kind: "RASTER", raster };
  }
}

/**
 * Classify a failed `execFile` callback into the closed process outcome.
 *
 * Exported so the classification can be proven exhaustively against synthetic
 * error objects — no subprocess, no `ffprobe` binary, no host conditions to
 * reproduce. It is the whole of the runner's judgement; the runner itself only
 * launches and forwards.
 *
 * ## An exit status is never fabricated
 *
 * `error.code` is overloaded: a *number* is the child's real exit status, while
 * a *string* is a Node/libuv system error that means the child never got that
 * far. Defaulting the string case to exit 1 — as this once did — invents a
 * child exit status the operating system never produced, and a fabricated
 * non-zero exit reads downstream as `PROBE_REJECTED`: "this customer's video is
 * structurally unreadable". `EMFILE` and `ENOMEM` say nothing whatsoever about
 * the video, so only a genuine numeric status may become `EXITED`; everything
 * unrecognized is a transient host failure.
 *
 * Every property is read once inside one guard: a hostile or unusual error
 * object must not escape, and none of its text is ever surfaced.
 */
export function classifyProcessError(error: unknown, stdout: unknown): ProcessRunOutcome {
  let code: unknown;
  let killed: unknown;
  let signal: unknown;
  try {
    code = (error as { code?: unknown }).code;
    killed = (error as { killed?: unknown }).killed;
    signal = (error as { signal?: unknown }).signal;
  } catch {
    // A throwing getter tells us nothing. Claiming the binary is unavailable
    // would be a guess about the deployment; retry instead.
    return { kind: "TRANSIENT_FAILURE" };
  }

  // The binary is missing or not executable: a deployment defect.
  if (code === "ENOENT" || code === "EACCES") return { kind: "LAUNCH_FAILED" };
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { kind: "OUTPUT_TOO_LARGE" };
  // Our own configured timeout killed it.
  if (killed === true) return { kind: "TIMED_OUT" };
  // Terminated by a signal we did not send — OOM killer, operator, crash. The
  // signal name itself never crosses this boundary.
  if (typeof signal === "string" && signal.length > 0) return { kind: "TRANSIENT_FAILURE" };
  // A real numeric exit status, and only that, is evidence about the file.
  if (typeof code === "number" && Number.isSafeInteger(code)) {
    return { kind: "EXITED", exitCode: code, stdout: safeStdout(stdout) };
  }
  // EMFILE, ENOMEM, any other system code, or nothing recognizable at all.
  return { kind: "TRANSIENT_FAILURE" };
}

/** Coerce inspector stdout to a string without letting a hostile value throw. */
function safeStdout(stdout: unknown): string {
  try {
    return typeof stdout === "string" ? stdout : String(stdout);
  } catch {
    return "";
  }
}

/**
 * The default process runner, backed by `execFile` with `shell: false`.
 *
 * Provided so a future wiring has a real implementation to inject; constructed
 * nowhere in production this phase. The unit suites drive a fake runner and need
 * no binary; only the media suites (`tests/media/`, ADR-0072), which CI runs
 * where FFmpeg is installed, use this one. `maxBuffer` is what terminates a
 * process whose output exceeds the ceiling, and stderr is discarded rather than
 * captured.
 */
export function createDefaultProcessRunner(): ProcessRunner {
  return {
    async run(input: ProcessRunInput): Promise<ProcessRunOutcome> {
      return await new Promise<ProcessRunOutcome>((resolve) => {
        execFile(
          input.program,
          [...input.args],
          {
            shell: false,
            timeout: input.timeoutMs,
            maxBuffer: input.maxStdoutBytes,
            windowsHide: true,
          },
          (error, stdout) => {
            resolve(
              error === null
                ? { kind: "EXITED", exitCode: 0, stdout: safeStdout(stdout) }
                : classifyProcessError(error, stdout),
            );
          },
        );
      });
    },
  };
}
