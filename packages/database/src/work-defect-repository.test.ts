import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The work-defects table is insert-once and kept, held in code (PT-16a, ADR-0243, C-19): its one writer inserts and
 * does nothing else, no production file updates, deletes or counts it, and nothing in the web app names it. Its one
 * reader is the operator's listing, through Prisma's `findMany` alone (PT-16c, ADR-0248).
 */
const REPO = join(__dirname, "..", "..", "..");
const REPOSITORY = "packages/database/src/work-defect-repository.ts";
const LISTING = "packages/database/src/work-defect-listing-repository.ts";

/** Every production source under apps and packages, comments left out. */
function productionSources(): { name: string; text: string }[] {
  const found: { name: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["node_modules", "dist", ".next"].includes(entry.name)) walk(full);
      } else if (/\.(ts|tsx|mjs|cjs|js)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
        const text = readFileSync(full, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
        found.push({ name: full.slice(REPO.length + 1), text });
      }
    }
  };
  walk(join(REPO, "apps"));
  walk(join(REPO, "packages"));
  return found;
}

const naming = (pattern: RegExp): string[] =>
  productionSources()
    .filter(({ text }) => pattern.test(text))
    .map(({ name }) => name)
    .sort();

describe("the work-defects table, in code", () => {
  it("is written by its repository alone, by one INSERT ... ON CONFLICT DO NOTHING", () => {
    expect(naming(/work_defects/)).toEqual([REPOSITORY]);
    const text = productionSources().find(({ name }) => name === REPOSITORY)?.text ?? "";
    expect(text.match(/\b(INSERT|UPDATE|DELETE|SELECT|MERGE|TRUNCATE|UPSERT)\b/gi)).toEqual(["INSERT"]);
    expect(text).toContain('ON CONFLICT ("step", "subjectId", "family", "code") DO NOTHING');
    expect(text.match(/\$executeRaw\b|\$queryRaw\b|\$executeRawUnsafe|\$queryRawUnsafe/g)).toEqual(["$executeRaw"]);
  });

  it("is read through Prisma's model by the listing alone, by findMany: nothing updates, deletes or counts it", () => {
    expect(naming(/\bworkDefect\b/)).toEqual([LISTING]);
    const text = productionSources().find(({ name }) => name === LISTING)?.text ?? "";
    expect(text.match(/\bworkDefect\b\.?\w*\(?/g)).toEqual(["workDefect.findMany("]);
    expect(text.match(/\$executeRaw\w*|\$queryRaw\w*|work_defects/g)).toBeNull();
  });

  it("checks every row listed before any audit entry and reads back its id alone (ADR-0248 Decision 2)", () => {
    const text = productionSources().find(({ name }) => name === LISTING)?.text ?? "";
    const checked = text.indexOf("assertWorkDefectRecord(");
    const audited = text.indexOf("auditLog.create(");
    expect(checked).toBeGreaterThan(text.indexOf("workDefect.findMany("));
    expect(audited).toBeGreaterThan(checked);
    expect(text.slice(audited)).toMatch(/^auditLog\.create\(\{[\s\S]*?\},\s*select: \{ id: true \},\s*\}\)/);
  });

  it("is listed by the operator command alone (ADR-0248)", () => {
    expect(naming(/\bcreateWorkDefectListingRepository\b/)).toEqual([
      "apps/ops/src/bin/list-work-defects.ts",
      "packages/database/src/index.ts",
      LISTING,
    ]);
  });

  it("is built by the development assembly and the production pass, which gives it to its assembly (ADR-0245)", () => {
    expect(naming(/\bcreateWorkDefectRepository\b/)).toEqual([
      "apps/worker/src/development-pipeline/assembly.ts",
      "apps/worker/src/production/pass.ts",
      "packages/database/src/index.ts",
      REPOSITORY,
    ]);
  });

  it("is named nowhere in the web app", () => {
    expect(naming(/work_defects|workDefect|WorkDefect|work-defect/i).filter((name) => name.startsWith("apps/web/")))
      .toEqual([]);
  });

  it("has no count, last-seen or free-text column", () => {
    const schema = readFileSync(join(REPO, "packages", "database", "prisma", "schema.prisma"), "utf8");
    const body = /^model WorkDefect \{\n([\s\S]*?)^\}/m.exec(schema)?.[1] ?? "";
    const fields = [...body.matchAll(/^ {2}(\w+)\s/gm)].map(([, field]) => field);
    expect(fields).toEqual(["id", "organizationId", "step", "subjectId", "family", "code", "createdAt"]);
  });
});
