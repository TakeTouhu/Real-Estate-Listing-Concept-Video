import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What Phase 5B may and may not have changed.
 *
 * This phase runs an encoder over paid generated media and publishes the file a
 * customer will be shown, so the scope claim is the safety argument. Six claims:
 *
 * 1. **Dormancy, as far as the checks hold it.** The checks read the non-test
 *    sources `productionSources()` lists: `apps/web/src`, `apps/worker/src`
 *    and the database, video-provider, storage, domain and shared packages.
 *    They do not read `apps/ops/src` or any other package. In what they read,
 *    outside the factories' own modules and the package barrels, only the two
 *    worker assemblies (`DEVELOPMENT_ASSEMBLY` and `PRODUCTION_ASSEMBLY`
 *    below) may construct the execution repository, the runner, the source
 *    materializer, the output publisher, the composer, the clean-master store
 *    or the inspector, and they build each by name and run no batch. Outside
 *    this module and its repository, only the development pipeline command, on
 *    the test provider only, and the production worker's one pass (ADR-0245)
 *    may call a step's `runOnce`, and no file they read may call a composition
 *    transaction or its discovery; no production start reaches the pass until
 *    a route exists (ADR-0237). The module has no scheduler, timer or loop of
 *    its own. The test titles below are older than the assemblies and the
 *    pass; each test admits this much.
 * 2. **No transaction spans external work.** The database boundary and the
 *    object-store, subprocess and filesystem boundaries are separate modules,
 *    and the repository can reach none of the others.
 * 3. **No billing of its own, no publication.** The repository consumes no
 *    unit, writes no reservation and never moves the job's current deliverable
 *    pointer. Since ADR-0082 a block settles its job through
 *    `deliverable-failure-settlement.ts`, whose writes
 *    `deliverable-settlement/settlement-shape.test.ts` holds.
 * 4. **No invented lifecycle state.** Blocking appends no transition event of
 *    its own (the settlement's are the job's and the reservation's), and
 *    neither state vocabulary grew a `COMPOSITION_BLOCKED` member.
 * 5. **Retry and block vocabularies stay disjoint.**
 * 6. **One migration, this phase's, and nothing rewritten.**
 *
 * Checks are architectural where that is stronger than a filename: what a module
 * *imports* and what symbols it *names* survive a rename and a copy-paste.
 */

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
/**
 * The development pipeline's assembly (GS-9b, ADR-0107): it builds the steps
 * for the test provider, is refused in production, and runs nothing itself.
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
 * The production worker's assembly (ADR-0239): it builds each constructor
 * below, by name, and runs no batch.
 */
const PRODUCTION_ASSEMBLY = "apps/worker/src/production/assembly.ts";
/**
 * The production worker's one pass (ADR-0245): it runs the runner's pass and calls no transaction itself. It is
 * reached only after a start the check accepts, which none is until a route exists.
 */
const PRODUCTION_PASS = "apps/worker/src/production/pass.ts";
const PRODUCTION_BUILDS = [
  "createDeliverableCompositionExecutionRepository(",
  "new DeliverableCompositionRunner(",
  "createDeliverableCompositionSourceMaterializer(",
  "createDeliverableOutputPublisher(",
  "createFfmpegDeliverableComposer(",
  "createCleanMasterStore(",
  "new FfprobeCleanMasterInspector",
  "FfprobeCleanMasterInspector(",
];
const MODULE_DIR = __dirname;
const EXECUTION_REPOSITORY = join(
  REPO_ROOT,
  "packages",
  "database",
  "src",
  "deliverable-composition-execution-repository.ts",
);
const MIGRATION_DIR = "00000000000015_phase5b_deliverable_composition_execution";
const MIGRATION = join(
  REPO_ROOT,
  "packages",
  "database",
  "prisma",
  "migrations",
  MIGRATION_DIR,
  "migration.sql",
);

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
        if (entry.name === "testing" || entry.name === "node_modules") continue;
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
    join(REPO_ROOT, "packages", "shared", "src"),
  ]
    .filter((dir) => existsSync(dir))
    .flatMap(sourceFiles);
}

function repositorySource(): string {
  return code(readFileSync(EXECUTION_REPOSITORY, "utf8"));
}

function migrationSql(): string {
  return readFileSync(MIGRATION, "utf8");
}

function imports(text: string): string[] {
  return [...text.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1] ?? "");
}

/**
 * Every `data: { ... }` object literal in a source, brace-matched.
 *
 * A Prisma write is exactly one of these, so scanning them is how a test can
 * say "this column is read but never written" without mistaking a SELECT alias,
 * a `select:` projection or an interface field for an assignment.
 */
function prismaWritePayloads(text: string): string[] {
  const payloads: string[] = [];
  for (const match of text.matchAll(/\bdata:\s*\{/g)) {
    let depth = 0;
    let index = match.index! + match[0].length - 1;
    const start = index;
    for (; index < text.length; index += 1) {
      const character = text[index];
      if (character === "{") depth += 1;
      else if (character === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    payloads.push(text.slice(start, index + 1));
  }
  return payloads;
}

// ---------------------------------------------------------------------------

describe("the capability exists but nothing runs it", () => {
  const CONSTRUCTORS = [
    "createDeliverableCompositionExecutionRepository(",
    "new DeliverableCompositionRunner(",
    "createDeliverableCompositionSourceMaterializer(",
    "createDeliverableOutputPublisher(",
    "createFfmpegDeliverableComposer(",
    "createCleanMasterStore(",
    "new FfprobeCleanMasterInspector",
    "FfprobeCleanMasterInspector(",
  ];

  it("constructs nothing this phase built, anywhere in production", () => {
    for (const { name, text } of productionSources()) {
      // The factory's own module and the two package barrels are where each
      // name legitimately appears.
      if (name.endsWith("deliverable-composition-execution-repository.ts")) continue;
      if (name.endsWith("deliverable-composition-io.ts")) continue;
      if (name.endsWith("ffmpeg-composer.ts")) continue;
      if (name.endsWith("clean-master-store.ts")) continue;
      if (name.endsWith("packages/database/src/index.ts")) continue;
      if (name.endsWith("packages/storage/src/index.ts")) continue;
      if (name.endsWith("managed-output/index.ts")) continue;
      // Each assembly builds the composition and runs no batch.
      if (name === DEVELOPMENT_ASSEMBLY) continue;
      for (const banned of CONSTRUCTORS) {
        if (name === PRODUCTION_ASSEMBLY && PRODUCTION_BUILDS.includes(banned)) continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("calls no execution entry point in production", () => {
    for (const { name, text } of productionSources()) {
      if (name.startsWith("packages/domain/src/deliverable-composition-execution/")) continue;
      if (name.endsWith("deliverable-composition-execution-repository.ts")) continue;
      for (const banned of [
        ".runOnce(",
        "claimCompositionWork(",
        "finalizeComposition(",
        "blockComposition(",
        "deferComposition(",
        "findCompositionCandidates(",
      ]) {
        // The pipeline command and the production pass run the runner's pass and call no transaction themselves.
        if (name === DEVELOPMENT_COMMAND && banned === ".runOnce(") continue;
        if (name === PRODUCTION_PASS && banned === ".runOnce(") continue;
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("adds no scheduler, timer, queue or loop of its own", () => {
    for (const { name, text } of sourceFiles(MODULE_DIR)) {
      for (const banned of [
        "setInterval",
        "setTimeout",
        "cron",
        "while (true",
        "for (;;)",
        "Date.now()",
      ]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });

  it("adds no environment variable and no credential", () => {
    for (const { name, text } of sourceFiles(MODULE_DIR)) {
      for (const banned of ["process.env", "API_KEY", "SECRET", "AWS_", "FAL_", "WAVESPEED"]) {
        expect(`${name}:${banned}: ${text.includes(banned)}`).toBe(`${name}:${banned}: false`);
      }
    }
  });
});

describe("the database boundary can reach nothing external", () => {
  it("imports no object store, subprocess, filesystem or HTTP module", () => {
    const text = repositorySource();
    for (const banned of [
      "node:child_process",
      "node:fs",
      "node:https",
      "node:http",
      "@aws-sdk",
      "fetch(",
      "ffmpeg",
      "ffprobe",
      "execFile",
      "@app/storage",
    ]) {
      expect(`${banned}: ${text.includes(banned)}`).toBe(`${banned}: false`);
    }
  });

  it("keeps the domain module free of storage, database and Prisma", () => {
    for (const { name, text } of sourceFiles(MODULE_DIR)) {
      for (const specifier of imports(text)) {
        expect(`${name} imports ${specifier}`).not.toMatch(
          /@app\/(storage|database)|@prisma|@aws-sdk|node:(fs|child_process|http)/,
        );
      }
    }
  });

  it("gives the runner no way to name a local path of its own", () => {
    // The materializer owns the temporary directory, so it owns the output path
    // too. A cross-layer callback handing the runner a path would let the
    // composed file land outside the directory `release()` removes -- hundreds
    // of megabytes per attempt, with nothing responsible for them.
    const runner = code(readFileSync(join(MODULE_DIR, "runner.ts"), "utf8"));
    for (const banned of ["outputPathFor", "mkdtemp", "tmpdir(", "node:path", "node:os", '"/tmp']) {
      expect(`${banned}: ${runner.includes(banned)}`).toBe(`${banned}: false`);
    }
    // The path it does use comes straight off the materialization outcome.
    expect(runner.includes("{ outputPath } = materialized")).toBe(true);
  });

  it("keeps the composed output path out of every other production file", () => {
    // Exactly one production file may construct it: the module that created the
    // directory it lives in.
    const OWNER = "packages/storage/src/managed-output/deliverable-composition-io.ts";
    for (const { name, text } of productionSources()) {
      if (name.endsWith(OWNER)) continue;
      expect(`${name}: ${text.includes("output.mp4")}`).toBe(`${name}: false`);
    }
  });

  it("splits the four boundaries across four ports, so none can span another", () => {
    const ports = code(readFileSync(join(MODULE_DIR, "ports.ts"), "utf8"));
    for (const port of [
      "DeliverableCompositionRepository",
      "DeliverableCompositionSourceMaterializer",
      "DeliverableMediaComposer",
      "DeliverableOutputPublisher",
    ]) {
      expect(ports.includes(`interface ${port}`)).toBe(true);
    }
  });
});

describe("execution moves money only through the failure settlement, and publishes nothing", () => {
  it("names no reservation, unit, credit or pointer write in the repository itself", () => {
    const text = repositorySource();
    for (const banned of [
      "generationReservation",
      "generation_reservations",
      "consumedAt",
      "releasedAt",
      "requiredVideoUnits",
      "CONSUMED",
      "RELEASED",
    ]) {
      expect(`${banned}: ${text.includes(banned)}`).toBe(`${banned}: false`);
    }
  });

  it("never assigns the job's current deliverable pointer", () => {
    const text = repositorySource();
    // It is read to prove it did not move, and never written. Checked against
    // the actual write payloads rather than against the whole file, so a SELECT
    // alias and a `select:` projection are not mistaken for an assignment.
    expect(text.includes("currentDeliverableVersionId")).toBe(true);
    const payloads = prismaWritePayloads(text);
    expect(payloads.length).toBeGreaterThan(0);
    for (const payload of payloads) {
      expect(`writes the pointer: ${payload.includes("currentDeliverableVersionId")}`).toBe(
        "writes the pointer: false",
      );
    }
  });

  it("writes no reservation or unit column in any payload", () => {
    for (const payload of prismaWritePayloads(repositorySource())) {
      for (const banned of ["reserved", "consumed", "released", "Units"]) {
        expect(`${banned}: ${payload.includes(banned)}`).toBe(`${banned}: false`);
      }
    }
  });

  it("names no terminal job state itself: the settlement's decision chooses it", () => {
    const text = repositorySource();
    for (const banned of ["FAILED_TERMINAL", "FAILED", "DELIVERABLE_READY", "APPROVED"]) {
      expect(`${banned}: ${text.includes(banned)}`).toBe(`${banned}: false`);
    }
  });

  it("reaches the failure settlement from the block alone (ADR-0082)", () => {
    const text = repositorySource();
    const block = text.slice(text.indexOf("async blockComposition"));
    const body = block.slice(0, block.indexOf("async findCompositionByVersionId"));
    for (const call of ["lockReservationForDeliverable(", "settleDeliverableFailure("]) {
      expect(text.split(call)).toHaveLength(2);
      expect(`${call} in the block: ${body.includes(call)}`).toBe(`${call} in the block: true`);
    }
  });
});

describe("blocking invents no lifecycle state", () => {
  it("defines no COMPOSITION_BLOCKED state anywhere this phase touches", () => {
    for (const { name, text } of [
      ...sourceFiles(MODULE_DIR),
      { name: "execution repository", text: repositorySource() },
    ]) {
      expect(`${name}: ${text.includes("COMPOSITION_BLOCKED")}`).toBe(`${name}: false`);
    }
  });

  it("appends no event of its own from the block transaction, only the settlement's", () => {
    const text = repositorySource();
    const block = text.slice(text.indexOf("async blockComposition"));
    const end = block.indexOf("async findCompositionByVersionId");
    const body = end === -1 ? block : block.slice(0, end);
    expect(body.length).toBeGreaterThan(0);
    expect(body.includes("appendGenerationEvent")).toBe(false);
    expect(body.includes("settleDeliverableFailure(")).toBe(true);
  });

  it("adds no job state to the schema", () => {
    const schema = readFileSync(
      join(REPO_ROOT, "packages", "database", "prisma", "schema.prisma"),
      "utf8",
    );
    expect(schema.includes("COMPOSITION_BLOCKED")).toBe(false);
  });
});

describe("the two code vocabularies stay apart in the database too", () => {
  it("declares the retry enum with exactly the three transient codes", () => {
    expect(migrationSql()).toContain(
      `CREATE TYPE "DeliverableCompositionRetryCode" AS ENUM ('SOURCE_READ_RETRYABLE', 'COMPOSER_RETRYABLE', 'OUTPUT_PUBLISH_RETRYABLE');`,
    );
  });

  it("declares the block enum with exactly the four deterministic codes", () => {
    expect(migrationSql()).toContain(
      `CREATE TYPE "DeliverableCompositionBlockCode" AS ENUM ('SOURCE_BYTES_LIMIT_EXCEEDED', 'DURATION_INVARIANT_MISMATCH', 'SOURCE_INTEGRITY_MISMATCH', 'OUTPUT_SIZE_LIMIT_EXCEEDED');`,
    );
  });

  it("declares the four durable statuses and no terminal failure", () => {
    const sql = migrationSql();
    expect(sql).toContain(
      `CREATE TYPE "DeliverableCompositionStatus" AS ENUM ('PENDING', 'RUNNING', 'BLOCKED', 'OUTPUT_VERIFIED');`,
    );
    expect(sql.includes("'FAILED'")).toBe(false);
  });

  it("constrains every status arm's lease, retry, block and receipt columns", () => {
    const sql = migrationSql();
    expect(sql).toContain("deliverable_composition_status_shape_check");
    // Four arms, each naming both block columns.
    expect(sql.match(/"status" = 'PENDING'/g)).toHaveLength(1);
    expect(sql.match(/"status" = 'RUNNING'/g)).toHaveLength(1);
    expect(sql.match(/"status" = 'BLOCKED'/g)).toHaveLength(1);
    expect(sql.match(/"status" = 'OUTPUT_VERIFIED'/g)).toHaveLength(1);
    expect(sql.match(/"blockCode" IS NULL/g)).toHaveLength(3);
    expect(sql.match(/"blockCode" IS NOT NULL/g)).toHaveLength(1);
    expect(sql.match(/"blockedAt" IS NULL/g)).toHaveLength(3);
    expect(sql.match(/"blockedAt" IS NOT NULL/g)).toHaveLength(1);
    // `lastRetryCode` is NULL in every arm but PENDING, which is what makes the
    // column mean one thing.
    expect(sql.match(/"lastRetryCode" IS NULL/g)).toHaveLength(3);
    expect(sql.includes(`"lastRetryCode" IS NOT NULL`)).toBe(false);
  });
});

describe("durable shape", () => {
  it("adds exactly one migration, and it is this phase's", () => {
    const migrations = join(REPO_ROOT, "packages", "database", "prisma", "migrations");
    const dirs = readdirSync(migrations, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    // No longer the *last* migration: Phase 5C added one after it. The claim
    // this tripwire actually makes is narrower and still exact — Phase 5B
    // contributed exactly one migration, it is still present, and nothing
    // renamed or split it.
    expect(dirs.filter((dir) => dir.includes("phase5b"))).toEqual([MIGRATION_DIR]);
    // Phase 6A's migration 17, Phase 6B's migration 18, Phase 6C's migration 19,
    // Phase 6D's migration 20, Phase 6F's migration 21, Phase 6G's migration 22,
    // Phase 6H's migration 23, the near-duplicate rule removal's migration 24,
    // MFA-1's migration 25, MFA-4's migration 26, UP-2's migration 27, UP-5's
    // migration 28, DS-3's migration 29, DS-4's migration 30, DS-5b-2a's
    // migration 31, GS-4b's migration 32, AT-3a's migration 33 and AT-6a's
    // migration 34 and RD-7b's migration 35 follow Phase 5C's, and PT-2a's
    // migration 36, PT-3a2's migration 37, PT-9d1's migration 38 and PT-16a's
    // migration 39 follow them, so it is now twenty-fifth from last.
    expect(dirs.indexOf(MIGRATION_DIR)).toBe(dirs.length - 25);
  });

  it("creates one table and rewrites no existing row", () => {
    const sql = migrationSql();
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(1);
    expect(sql).toContain(`CREATE TABLE "generation_deliverable_compositions"`);
    // Anchored to the start of a statement: `ON UPDATE CASCADE` and
    // `ON DELETE RESTRICT` are foreign-key clauses on this phase's own new
    // table, not rewrites of anything that already exists.
    for (const banned of ["UPDATE", "DELETE", "TRUNCATE", "DROP", "ALTER COLUMN"]) {
      const statement = new RegExp(`^\\s*${banned}\\b`, "mi");
      expect(`${banned}: ${statement.test(sql)}`).toBe(`${banned}: false`);
    }
  });

  it("restricts the deliverable it names, so paid history cannot cascade away", () => {
    expect(migrationSql()).toContain("ON DELETE RESTRICT");
    expect(migrationSql().includes("ON DELETE CASCADE")).toBe(false);
  });
});
