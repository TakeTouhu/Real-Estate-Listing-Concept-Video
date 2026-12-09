import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Who builds reconciliation maintenance and the two services it sweeps through (ADR-0240): the two assemblies alone,
 * which run nothing. A third builder, in production code, gets the review this guard asks for.
 */
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const BUILDERS = ["createReconciliationMaintenance", "createReconciliationService", "createSubmissionOutcomeService"];
/** A builder named at all, so an import under another name is caught where it is imported. */
const NAMES_A_BUILDER = new RegExp(`\\b(?:${BUILDERS.join("|")})\\b`);
const ASSEMBLIES = ["apps/worker/src/development-pipeline/assembly.ts", "apps/worker/src/production/assembly.ts"];
/** Where each is defined. */
const DEFINITIONS = [
  "packages/domain/src/reconciliation/maintenance.ts",
  "packages/domain/src/reconciliation/service.ts",
  "packages/domain/src/submission/service.ts",
];

/** Comments removed, quoted text kept whole, so a `//` inside quotes is not taken for a comment. */
const COMMENT_OR_QUOTED = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

/** Every production source of the apps and packages, comments stripped, so prose naming a builder is not counted. */
function productionSources(): { name: string; text: string }[] {
  const found: { name: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["testing", "node_modules", ".next", "dist"].includes(entry.name)) walk(full);
      } else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.includes(".test.")) {
        const text = readFileSync(full, "utf8").replace(COMMENT_OR_QUOTED, (m) => (/^["'`]/.test(m) ? m : " "));
        found.push({ name: full.slice(REPO_ROOT.length + 1), text });
      }
    }
  };
  for (const dir of ["apps", "packages"]) {
    if (existsSync(join(REPO_ROOT, dir))) walk(join(REPO_ROOT, dir));
  }
  return found;
}

describe("reconciliation maintenance is built by the two assemblies alone", () => {
  const sources = productionSources();

  it("is built, with its two services, nowhere else in production", () => {
    const builders = sources.filter(({ text }) => NAMES_A_BUILDER.test(text));
    expect(builders.map(({ name }) => name).sort()).toEqual([...ASSEMBLIES, ...DEFINITIONS].sort());
  });

  it("is built by each assembly, which runs none of it", () => {
    const assemblies = sources.filter(({ name }) => ASSEMBLIES.includes(name));
    expect(assemblies.map(({ name }) => name).sort()).toEqual([...ASSEMBLIES].sort());
    for (const { name, text } of assemblies) {
      for (const builder of BUILDERS) {
        expect(`${name}: ${builder}( ${text.includes(`${builder}(`)}`).toBe(`${name}: ${builder}( true`);
      }
      expect(`${name}: runOnce ${/\brunOnce\b/.test(text)}`).toBe(`${name}: runOnce false`);
    }
  });
});
