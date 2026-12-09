import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The production worker's folder (ADR-0240): its files listed exactly, nothing of a provider's route, the development
 * pipeline or the test provider's kit in it, and nothing outside it importing it but the worker's start file. Its one
 * pass runs each step once and starts nothing again (ADR-0245).
 */
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const FOLDER = "apps/worker/src/production";
const FILES = [
  "assembly.test.ts",
  "assembly.ts",
  "context.ts",
  "dormancy.test.ts",
  "pass.test.ts",
  "pass.ts",
  "start-check.test.ts",
  "start-check.ts",
  "store.test.ts",
  "store.ts",
];
const START_FILE = "apps/worker/src/main.ts";

/** Comments removed, quoted text kept whole, so a `//` inside quotes is not taken for a comment. */
const COMMENT_OR_QUOTED = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

/**
 * Every module a file names after `from`, `import`, `import(` or `require(`, in any quotes. A `typeof import(…)`
 * right after a `<`, as a type argument `<typeof import(…)>` is written, is not counted, even after a comparison.
 */
function imports(text: string): string[] {
  const code = text.replace(COMMENT_OR_QUOTED, (match) => (/^["'`]/.test(match) ? match : " "));
  const loads =
    /(?:\bfrom\s*|(?<!<\s*typeof\s+)\bimport\s*\(\s*|\brequire\s*\(\s*|(?<![\w$.])import\s*)(["'`])([^"'`]+)\1/g;
  return [...code.matchAll(loads)].map((m) => m[2] ?? "");
}

/** Every TypeScript or JavaScript file under `dir`, by its path from the repository's root; `deep` false: its own. */
function files(dir: string, deep = true): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      return deep && !["node_modules", ".next", "dist"].includes(entry.name) ? files(full) : [];
    }
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [relative(REPO_ROOT, full)] : [];
  });
}

/**
 * Whether `source`, imported by `file`, is in the folder: a bare path resolves from the root, where `baseUrl` is, and
 * any path naming `worker/src/production` once normalized counts, so an alias such as the web app's `@/` is caught.
 */
function namesTheFolder(file: string, source: string): boolean {
  const from = source.startsWith(".") ? dirname(file) : "";
  const resolved = relative(REPO_ROOT, resolve(REPO_ROOT, from, source));
  return (
    resolved.startsWith(FOLDER) ||
    /^@app\/worker\/.*production/.test(source) ||
    /(^|\/)worker\/src\/production(\/|$)/.test(posix.normalize(source))
  );
}

/** The repository's own files and its code folders. */
const SCANNED = ["apps", "packages", "tests", "infra", "prisma", ".github"];

describe("the production worker's folder", () => {
  it("holds exactly its files", () => {
    expect(readdirSync(join(REPO_ROOT, FOLDER)).sort()).toEqual(FILES);
  });

  it("loads no provider, development pipeline or test kit", () => {
    for (const file of FILES.filter((name) => name !== "dormancy.test.ts")) {
      const text = readFileSync(join(REPO_ROOT, FOLDER, file), "utf8");
      for (const source of imports(text)) {
        expect(`${file}: ${source}`).not.toMatch(/video-providers|development-pipeline|\/testing\b|@app\/worker/);
      }
      for (const banned of ["createFakeRouteKit", "FakeVideoProvider", "createFakeClipStudio"]) {
        expect(`${file}: ${banned} ${text.includes(banned)}`).toBe(`${file}: ${banned} false`);
      }
    }
  });

  it("loads storage through its narrow subpaths alone, never the package's root (ADR-0246)", () => {
    const bundled = [
      START_FILE,
      "apps/worker/src/tally.ts",
      ...FILES.filter((name) => !name.includes(".test.")).map((name) => `${FOLDER}/${name}`),
    ];
    const storage = bundled.flatMap((file) =>
      imports(readFileSync(join(REPO_ROOT, file), "utf8"))
        .filter((source) => source.startsWith("@app/storage"))
        .map((source) => `${file}: ${source}`),
    );
    expect(storage).toEqual([
      `${FOLDER}/assembly.ts: @app/storage/managed-output-steps`,
      `${FOLDER}/pass.ts: @app/storage/managed-output-steps`,
      `${FOLDER}/start-check.ts: @app/storage/disclosure-check`,
      `${FOLDER}/store.ts: @app/storage/production-refusal`,
      `${FOLDER}/store.ts: @app/storage/google-cloud-storage`,
    ]);
  });

  it("is imported by the worker's start file alone", () => {
    const importers = [...files(REPO_ROOT, false), ...SCANNED.flatMap((dir) => files(join(REPO_ROOT, dir)))]
      .filter((file) => !file.startsWith(`${FOLDER}/`))
      .filter((file) =>
        imports(readFileSync(join(REPO_ROOT, file), "utf8")).some((source) => namesTheFolder(file, source)),
      );
    expect(importers).toEqual([START_FILE]);
  });
});

/** The count tables the pass imports from outside the folder (ADR-0245 Decision 6), held to the pass's bans too. */
const SHARED_TALLY = "apps/worker/src/tally.ts";

/** A file's code, by its path from the repository's root, comments removed and quoted text kept whole. */
function code(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf8").replace(COMMENT_OR_QUOTED, (match) =>
    /^["'`]/.test(match) ? match : " ",
  );
}

/** The folder's code, test files left out. */
function folderCode(): { file: string; text: string }[] {
  return FILES.filter((file) => !file.includes(".test.")).map((file) => ({ file, text: code(`${FOLDER}/${file}`) }));
}

/** How often `pattern` is found in each of `scanned`'s files that has it, as `file: count`. */
function found(pattern: RegExp, scanned = folderCode()): string[] {
  return scanned.flatMap(({ file, text }) => {
    const count = text.match(new RegExp(pattern.source, "g"))?.length ?? 0;
    return count === 0 ? [] : [`${file}: ${count}`];
  });
}

describe("the production worker's one pass (ADR-0245)", () => {
  it("has no loop, deferred work, exit hook, child process, thread or Cloud Run run or execution address", () => {
    const scanned = [...folderCode(), { file: SHARED_TALLY, text: code(SHARED_TALLY) }];
    const banned = [
      /\bwhile\b/,
      /\bdo\s*\{/,
      /\bfor\s*\(\s*;\s*;/,
      /\bsetImmediate\b/,
      /\bnextTick\b/,
      /\bqueueMicrotask\b/,
      /\bbeforeExit\b/,
      /child_process/,
      /worker_threads/,
      /\bcluster\b/,
      /run\.googleapis\.com|\/executions\b|:run\b|\/jobs\//,
    ];
    for (const pattern of banned) {
      expect(`${pattern.source}: ${found(pattern, scanned).join(", ")}`).toBe(`${pattern.source}: `);
    }
  });

  it("calls each step's runOnce in the pass alone, once each, from one walk over the fixed list of steps", () => {
    expect(found(/\.runOnce\(/)).toEqual(["pass.ts: 8"]);
    expect(found(/\bfor\s*\(/).filter((entry) => entry.startsWith("pass.ts"))).toEqual(["pass.ts: 1"]);
    expect(found(/\bfor \(const step of WORKER_STEPS\) \{/)).toEqual(["pass.ts: 1"]);
  });

  it("builds the process runner in the pass alone, once, wrapped to the two programs", () => {
    expect(found(/\bcreateDefaultProcessRunner\(/)).toEqual(["pass.ts: 1"]);
    expect(found(/processes: twoProgramRunner\(createDefaultProcessRunner\(\)\)/)).toEqual(["pass.ts: 1"]);
  });

  it("never calls the pass from within itself", () => {
    // Each named once where it is defined, and the steps' walk once by the production pass; main.ts calls that.
    expect(found(/\brunProductionPass\(/)).toEqual(["pass.ts: 1"]);
    expect(found(/\brunWorkerPass\(/)).toEqual(["pass.ts: 2"]);
    const pass = folderCode().find(({ file }) => file === "pass.ts")?.text ?? "";
    const walk = pass.slice(pass.indexOf("function runWorkerPass("), pass.indexOf("function runProductionPass("));
    expect(walk.match(/\brunWorkerPass\(|\brunProductionPass\(/g)).toEqual(["runWorkerPass("]);
  });
});
