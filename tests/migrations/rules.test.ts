import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  RULES,
  byteOrder,
  checkMigrations,
  judgedNames,
  notesFindings,
  sectionsOf,
  sqlCode,
  sqlFindings,
  statementsOf,
  type Migration,
} from "./rules";

/**
 * ADR-0193's rules for migrations after `00000000000035`, as `rules.ts` holds them. The synthetic cases are what
 * bite today: the real set has nothing after 35, so its own test passes on no judged migration until one is added.
 */
const REPO = join(__dirname, "..", "..");
const MIGRATIONS = join(REPO, "packages", "database", "prisma", "migrations");
const NOTES = readFileSync(join(REPO, "docs", "migration-notes.md"), "utf8");

const realNames = (): string[] =>
  readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
const real = (name: string): Migration => ({
  name,
  sql: readFileSync(join(MIGRATIONS, name, "migration.sql"), "utf8"),
});
const realByLevel = (level: string): Migration => {
  const name = realNames().find((candidate) => candidate.startsWith(`${level}_`));
  if (name === undefined) throw new Error(`no migration at level ${level}`);
  return real(name);
};

const NEXT = "00000000000036_lab_next";
const notesFor = (name: string, line: string): string =>
  ["# Notes", "", `### 37 — \`${name}\``, "", "Adds a table.", "", line, "", "## Another section", ""].join("\n");
const SAFE_NOTES = notesFor(NEXT, "Safe with the previous build: yes.");

describe("which migrations the rules judge", () => {
  it("judges only names whose level sorts after 00000000000035, in byte order", () => {
    const names = ["00000000000036_b", "00000000000035_rate_limit_counters", "00000000000036_A", "00000000000019_x"];
    expect(judgedNames(names)).toEqual(["00000000000036_A", "00000000000036_b"]);
    expect(["b", "A", "a_z", "ab"].sort(byteOrder)).toEqual(["A", "a_z", "ab", "b"]);
  });

  it("leaves every merged migration up to 35 unjudged, migration 19 included", () => {
    const merged = realNames().map(real);
    expect(merged.some(({ name }) => name.startsWith("00000000000035_"))).toBe(true);
    expect(checkMigrations(merged.filter(({ name }) => name <= "00000000000035_~"), "")).toEqual([]);
  });
});

describe("no explicit transaction", () => {
  it("finds migration 19's own BEGIN and COMMIT, given as a later migration", () => {
    const nineteen = realByLevel("00000000000019");
    expect(sqlFindings({ name: NEXT, sql: nineteen.sql })).toEqual([{ name: NEXT, rule: RULES.transaction }]);
  });

  it("finds each transaction statement, in any case, and none inside comments, strings or dollar quotes", () => {
    for (const statement of ["BEGIN;", "begin transaction;", "START TRANSACTION;", "COMMIT;", "ROLLBACK;"]) {
      const sql = `CREATE TABLE "t" ("id" INT);\n${statement}\nCREATE TABLE "u" ("id" INT);\n`;
      const found = sqlFindings({ name: NEXT, sql });
      expect([statement, found]).toEqual([statement, [{ name: NEXT, rule: RULES.transaction }]]);
    }
    const quiet = [
      "-- COMMIT;",
      "/* BEGIN; /* nested */ COMMIT; */",
      "SELECT 'COMMIT;';",
      "SELECT E'it''s \\' COMMIT;';",
      'CREATE TABLE "COMMIT;" ("id" INT);',
      "COMMENT ON TABLE \"t\" IS $note$BEGIN; COMMIT;$note$;",
    ].join("\n");
    expect(sqlFindings({ name: NEXT, sql: quiet })).toEqual([]);
  });

  it("finds none in a DO $$ … $$ block whose body holds BEGIN, END and COMMIT in a string", () => {
    const sql = [
      "DO $$",
      "BEGIN",
      "  IF EXISTS (SELECT 1 FROM \"t\" WHERE \"v\" = 'COMMIT;') THEN",
      "    RAISE EXCEPTION 'refused; nothing is rewritten: COMMIT;';",
      "  END IF;",
      "END",
      "$$;",
      'ALTER TABLE "t" ADD CONSTRAINT "t_v_check" CHECK ("v" <> \'\');',
    ].join("\n");
    expect(sqlFindings({ name: NEXT, sql })).toEqual([]);
    expect(sqlFindings({ name: NEXT, sql: realByLevel("00000000000009").sql })).toEqual([]);
  });

  it("reads a function's BEGIN ATOMIC body as part of its statement", () => {
    const sql = 'CREATE FUNCTION "f"() RETURNS INT LANGUAGE SQL\nBEGIN ATOMIC\n  SELECT 1;\nEND;\n';
    expect(sqlFindings({ name: NEXT, sql }).map(({ rule }) => rule)).not.toContain(RULES.transaction);
  });
});

describe("CONCURRENTLY alone in its file", () => {
  it("finds CONCURRENTLY beside another statement", () => {
    const sql = 'CREATE TABLE "cx" ("id" INT);\nCREATE INDEX CONCURRENTLY "cx_i" ON "cx" ("id");\n';
    expect(sqlFindings({ name: NEXT, sql })).toEqual([{ name: NEXT, rule: RULES.concurrently }]);
  });

  it("passes CONCURRENTLY alone, with comments, and the word in a comment or string beside others", () => {
    const alone = '-- Alone (ADR-0193).\nCREATE INDEX CONCURRENTLY "rl_i" ON "rate_limit_counters" ("policy");\n';
    expect(sqlFindings({ name: NEXT, sql: alone })).toEqual([]);
    const mentioned = "-- not CONCURRENTLY here\nCREATE TABLE \"t\" (\"id\" INT);\nSELECT 'CONCURRENTLY';\n";
    expect(sqlFindings({ name: NEXT, sql: mentioned })).toEqual([]);
  });

  it("counts statements on the code alone", () => {
    expect(statementsOf("-- a; b;\nSELECT 1;\n\n;SELECT ';';")).toEqual(["SELECT 1", "SELECT"]);
    expect(sqlCode("SELECT $$a\nb$$, 'c'")).toBe(`SELECT${" ".repeat(4)}\n${" ".repeat(3)},${" ".repeat(4)}`);
  });
});

describe('"Safe with the previous build:" beside the migration', () => {
  it("passes a yes or a no line, emphasised or listed, in a section naming the migration", () => {
    for (const line of [
      "Safe with the previous build: yes.",
      "**Safe with the previous build:** no, a contract step.",
      "- *Safe with the previous build: yes*, while no row holds the value.",
    ]) {
      expect([line, notesFindings(NEXT, notesFor(NEXT, line))]).toEqual([line, []]);
    }
  });

  it("finds a missing line, a line with no yes or no, and a line in a section not naming it", () => {
    const missing = [{ name: NEXT, rule: RULES.safe }];
    expect(notesFindings(NEXT, notesFor(NEXT, "Rolling back is a new migration."))).toEqual(missing);
    expect(notesFindings(NEXT, notesFor(NEXT, "Safe with the previous build: probably."))).toEqual(missing);
    expect(notesFindings(NEXT, notesFor("00000000000037_other", "Safe with the previous build: yes."))).toEqual(
      missing,
    );
    const elsewhere = `### \`${NEXT}\`\n\nAdds a table.\n\n## Later\n\nSafe with the previous build: yes.\n`;
    expect(notesFindings(NEXT, elsewhere)).toEqual(missing);
  });

  it("starts no section at a heading inside a code fence", () => {
    const fenced = `### \`${NEXT}\`\n\n\`\`\`sql\n# not a heading\n\`\`\`\n\nSafe with the previous build: no.\n`;
    expect(sectionsOf(fenced)).toHaveLength(2);
    expect(notesFindings(NEXT, fenced)).toEqual([]);
  });
});

describe("a set of migrations", () => {
  it("reports every rule a judged migration breaks, in byte order, and nothing for one that keeps them", () => {
    const bad: Migration = { name: "00000000000037_lab_bad", sql: realByLevel("00000000000019").sql };
    const good: Migration = { name: NEXT, sql: 'CREATE TABLE "t" ("id" INT);\n' };
    expect(checkMigrations([bad, good, realByLevel("00000000000035")], SAFE_NOTES)).toEqual([
      { name: bad.name, rule: RULES.transaction },
      { name: bad.name, rule: RULES.safe },
    ]);
  });

  it("passes the repository's own migrations and notes (nothing is after 35 today, so this judges none yet)", () => {
    expect(checkMigrations(realNames().map(real), NOTES)).toEqual([]);
  });
});
