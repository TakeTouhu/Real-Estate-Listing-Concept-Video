import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What Phase 4C-3B-2H-3B-5 may and may not have changed.
 *
 * The dormancy claim moved with this phase and the assertions have to move with
 * it honestly. Production source is now *allowed* to contain a durable
 * lifecycle model, a repository, and a lifecycle runner — that is the whole
 * point of the phase. The checks below read the non-test sources
 * `productionSources()` lists (`apps/web/src`, `apps/worker/src` and the
 * database, video-provider, storage and domain packages), the lifecycle's own
 * files and the environment schema; they do not read `apps/ops/src`, the rest
 * of `packages/shared` or any other package. What they still forbid, now that
 * two worker assemblies and the production worker's one pass (ADR-0245)
 * exist: outside the runner's own files and the package indexes, any file
 * they read but the two assemblies (`DEVELOPMENT_ASSEMBLY` and
 * `PRODUCTION_ASSEMBLY` below) constructing the runner; outside the runner's
 * own file, any but the development pipeline command and the production pass
 * calling a step's `runOnce`, and any at all calling `runOne`; outside the
 * storage barrels, any but the two assemblies building the concrete media
 * validator or its `ffprobe` probe, and any but the development assembly, the
 * production pass and the probe's own module building the default process
 * runner; a scheduler, subprocess, network call, S3 client or environment read
 * in the lifecycle's own files; and a credential in the environment schema. No
 * production start reaches the pass until a route exists (ADR-0237). The test
 * titles below are older than the assemblies and the pass; each test admits
 * this much.
 *
 * The second group of assertions is the state freeze: this phase makes a media
 * verdict durable and says nothing about what it *means*. A `VALID` record must
 * not make a Scene ready, and an `INVALID_MEDIA` or `INTEGRITY_MISMATCH` record
 * must not create a recovery attempt, fail a Scene, or move quota. Those are
 * decisions for the next reviewed package, and the cheapest way to keep them
 * there is to prove the lifecycle code cannot reach them.
 */

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const LIFECYCLE_DIR = __dirname;
/**
 * The development pipeline's assembly (GS-9b, ADR-0106, ADR-0107): it builds the
 * steps for the test provider, is refused in production, and runs nothing
 * itself. It builds this runner and the validator it reads clips with.
 */
const DEVELOPMENT_ASSEMBLY = "apps/worker/src/development-pipeline/assembly.ts";
/**
 * The development pipeline command (GS-9c, ADR-0108): one of the two production
 * callers of a step's pass; the production worker's one pass, below, is the
 * other. It runs only when a person or a test starts it, only on the test
 * provider, and never in production.
 */
const DEVELOPMENT_COMMAND = "apps/worker/src/development-pipeline/command.ts";
/**
 * The production worker's assembly (ADR-0239): it builds this runner, the
 * validator and its probe by name, and runs nothing; never a process runner.
 */
const PRODUCTION_ASSEMBLY = "apps/worker/src/production/assembly.ts";
/**
 * The production worker's one pass (ADR-0245): it runs this runner's pass and builds, once, the process runner the
 * validator's probe launches through. It is reached only after a start the check accepts, which none is until a route
 * exists.
 */
const PRODUCTION_PASS = "apps/worker/src/production/pass.ts";
const PRODUCTION_BUILDS = [
  "new MediaValidationLifecycleRunner",
  "MediaValidationLifecycleRunner(",
  "new S3ManagedOutputMediaValidator",
  "new FfprobeMediaProbe",
];

/** Comments stripped, so prose naming a symbol is not mistaken for using it. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

function sourceFiles(dir: string): { name: string; text: string }[] {
  const found: { name: string; text: string }[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "testing") continue;
        walk(full);
      } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
        if (entry.name.includes(".test.")) continue;
        found.push({
          name: full.slice(REPO_ROOT.length + 1),
          text: code(readFileSync(full, "utf8")),
        });
      }
    }
  };
  walk(dir);
  return found;
}

function productionSources(): { name: string; text: string }[] {
  return [
    join(REPO_ROOT, "apps", "web", "src"),
    join(REPO_ROOT, "apps", "worker", "src"),
    join(REPO_ROOT, "packages", "database", "src"),
    join(REPO_ROOT, "packages", "video-providers", "src"),
    join(REPO_ROOT, "packages", "storage", "src"),
    join(REPO_ROOT, "packages", "domain", "src"),
  ]
    .filter((dir) => existsSync(dir))
    .flatMap(sourceFiles);
}

/** The lifecycle's own production files, comments stripped. */
function lifecycleSources(): { name: string; text: string }[] {
  return sourceFiles(LIFECYCLE_DIR);
}

// ---------------------------------------------------------------------------

describe("the lifecycle exists but nothing runs it", () => {
  it("constructs the lifecycle runner nowhere in production", () => {
    const OWN = "media-validation-lifecycle/runner.ts";
    const INDEX = "media-validation-lifecycle/index.ts";
    for (const { name, text } of productionSources()) {
      if (name.endsWith(OWN) || name.endsWith(INDEX)) continue;
      if (name.endsWith("packages/domain/src/index.ts")) continue;
      if (name === DEVELOPMENT_ASSEMBLY) continue;
      for (const banned of [
        "new MediaValidationLifecycleRunner",
        "MediaValidationLifecycleRunner(",
      ]) {
        if (name === PRODUCTION_ASSEMBLY && PRODUCTION_BUILDS.includes(banned)) continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("calls runOnce or runOne nowhere in production", () => {
    const OWN = "media-validation-lifecycle/runner.ts";
    for (const { name, text } of productionSources()) {
      if (name.endsWith(OWN)) continue;
      for (const banned of [".runOnce(", ".runOne("]) {
        // Other runners exist; this asserts no production *caller* of any of
        // them appeared but the two admitted below. The pipeline command and
        // the production pass run each step's pass; neither runs a single item.
        if (name === DEVELOPMENT_COMMAND && banned === ".runOnce(") continue;
        if (name === PRODUCTION_PASS && banned === ".runOnce(") continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("constructs the concrete media validator nowhere in production", () => {
    for (const { name, text } of productionSources()) {
      for (const banned of [
        "new S3ManagedOutputMediaValidator",
        "new FfprobeMediaProbe",
        "createDefaultProcessRunner(",
      ]) {
        if (name.endsWith("managed-output/ffprobe.ts") && banned === "createDefaultProcessRunner(") {
          // Its own definition.
          continue;
        }
        if (name.endsWith("managed-output/index.ts")) continue;
        if (name.endsWith("packages/storage/src/index.ts")) continue;
        // For the test provider's clip maker and the pipeline's validation.
        if (name === DEVELOPMENT_ASSEMBLY) continue;
        if (name === PRODUCTION_ASSEMBLY && PRODUCTION_BUILDS.includes(banned)) continue;
        if (name === PRODUCTION_PASS && banned === "createDefaultProcessRunner(") continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("has no scheduler, cron, interval or queue consumer for the lifecycle", () => {
    for (const { name, text } of lifecycleSources()) {
      for (const banned of [
        "setInterval",
        "setTimeout",
        "cron",
        "schedule(",
        "node:child_process",
        "execFile",
        "fetch(",
        "S3Client",
        "process.env",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("introduces no credential into the environment schema", () => {
    const env = code(readFileSync(join(REPO_ROOT, "packages", "shared", "src", "env.ts"), "utf8"));
    for (const banned of [
      "FAL_KEY",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "AWS_SESSION_TOKEN",
      "S3_BUCKET",
      "FFPROBE_PATH",
    ]) {
      expect(`${banned}: ${env.includes(banned)}`).toBe(`${banned}: false`);
    }
  });
});

// ---------------------------------------------------------------------------

describe("the lifecycle cannot reach Scene, Job, reservation or quota state", () => {
  it("names no other aggregate's state vocabulary", () => {
    for (const { name, text } of lifecycleSources()) {
      for (const banned of [
        // Scene / Job readiness and delivery.
        "SCENES_READY",
        "READY_FOR_COMPOSITION",
        "GenerationSceneState",
        "GenerationJobState",
        "currentDeliveredRequestId",
        // Recovery, quota and money. `RESERVATION_` rather than a bare
        // `RELEASE`, because this module has its own `RELEASED` run outcome —
        // the ban must catch the reservation vocabulary, not a substring of it.
        "SYSTEM_RECOVERY",
        "CONSUMED",
        "RESERVATION_",
        "GenerationReservation",
        "reservation",
        "quota",
        "entitlement",
        // Composition and delivery, which this phase does not touch.
        "upscale",
        "compose",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("changes no existing orchestration vocabulary", () => {
    // OUTPUT_VERIFIED keeps its exact meaning; no state was appended after it.
    const types = code(
      readFileSync(join(REPO_ROOT, "packages", "domain", "src", "orchestration", "types.ts"), "utf8"),
    );
    for (const invented of ["MEDIA_VERIFIED", "MEDIA_INVALID", "OUTPUT_INVALID", "MEDIA_PENDING"]) {
      expect(`${invented}: ${types.includes(invented)}`).toBe(`${invented}: false`);
    }
    expect(types.includes("OUTPUT_VERIFIED")).toBe(true);
  });

  it("keeps the durable status vocabulary closed and free of a retryable verdict", () => {
    const durable = code(readFileSync(join(LIFECYCLE_DIR, "durable.ts"), "utf8"));
    // RETRYABLE_FAILURE is the validator's transient outcome and must never
    // become a durable terminal state.
    expect(durable.includes('"RETRYABLE_FAILURE",\n')).toBe(false);
    for (const required of [
      '"PENDING"',
      '"RUNNING"',
      '"VALID"',
      '"INVALID_MEDIA"',
      '"INTEGRITY_MISMATCH"',
    ]) {
      expect(`${required}: ${durable.includes(required)}`).toBe(`${required}: true`);
    }
  });

  it("offers no repository method that takes a callback", () => {
    // Structural: a repository transaction cannot wrap S3, temp-file I/O or
    // ffprobe if no method accepts something to run inside one.
    const ports = code(readFileSync(join(LIFECYCLE_DIR, "ports.ts"), "utf8"));
    for (const banned of ["=> Promise<", "callback", "withClaim", "runInTransaction", "$transaction"]) {
      expect(`${banned}: ${ports.includes(banned)}`).toBe(`${banned}: false`);
    }
  });
});

// ---------------------------------------------------------------------------

describe("dependency direction is preserved", () => {
  it("keeps the domain free of storage and database imports", () => {
    for (const { name, text } of lifecycleSources()) {
      for (const banned of ["@app/storage", "@app/database", "@prisma/client"]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("keeps the database repository free of storage imports", () => {
    const repo = code(
      readFileSync(
        join(REPO_ROOT, "packages", "database", "src", "media-validation-lifecycle-repository.ts"),
        "utf8",
      ),
    );
    expect(repo.includes("@app/storage")).toBe(false);
    // It coordinates nothing external: no S3, no subprocess, no network.
    for (const banned of ["S3Client", "execFile", "node:child_process", "fetch("]) {
      expect(`${banned}: ${repo.includes(banned)}`).toBe(`${banned}: false`);
    }
  });
});
