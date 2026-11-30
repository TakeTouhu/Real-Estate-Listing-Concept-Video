import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * `append-only.sh` (ADR-0191), run by bash on trees each test builds: a parent and a head, each a folder holding
 * `migrations/` as `packages/database/prisma` does.
 */
const REPO = join(__dirname, "..", "..");
const SCRIPT = join(__dirname, "append-only.sh");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

interface Trees {
  readonly parent: string;
  readonly head: string;
}

/** A parent holding `names`, each with one migration.sql, and the lock file; the head a copy of it. */
function trees(names: readonly string[]): Trees {
  const root = mkdtempSync(join(tmpdir(), "append-only-"));
  roots.push(root);
  const parent = join(root, "parent");
  const head = join(root, "head");
  for (const name of names) {
    mkdirSync(join(parent, "migrations", name), { recursive: true });
    writeFileSync(join(parent, "migrations", name, "migration.sql"), `-- ${name}\nSELECT 1;\n`);
  }
  mkdirSync(join(parent, "migrations"), { recursive: true });
  writeFileSync(join(parent, "migrations", "migration_lock.toml"), 'provider = "postgresql"\n');
  cpSync(parent, head, { recursive: true });
  return { parent, head };
}

function add(prisma: string, name: string): void {
  mkdirSync(join(prisma, "migrations", name));
  writeFileSync(join(prisma, "migrations", name, "migration.sql"), "SELECT 2;\n");
}

interface Run {
  readonly status: number | null;
  readonly stdout: string;
}

/** The script on a parent and a head, and, when given, the parent's and the head's ADR folders. */
function run(t: Trees, env: NodeJS.ProcessEnv = {}, adrs: readonly string[] = []): Run {
  const args = [SCRIPT, t.parent, t.head, ...adrs];
  const result = spawnSync("bash", args, { encoding: "utf8", env: { ...process.env, ...env } });
  return { status: result.status, stdout: result.stdout };
}

const OLD = ["00000000000000_init", "00000000000001_properties", "00000000000002_media"];

describe("append-only.sh", () => {
  it("passes an unchanged copy", () => {
    const t = trees(OLD);
    expect(run(t)).toEqual({ status: 0, stdout: "Append-only: the parent's 3 migration(s) are unchanged.\n" });
  });

  it("passes the repository's own migrations against themselves, old names with banned words included", () => {
    const prisma = join(REPO, "packages", "database", "prisma");
    const result = spawnSync("bash", [SCRIPT, prisma, prisma], { encoding: "utf8" });
    expect(result.status).toBe(0);
  });

  it("refuses a comment appended to an old migration", () => {
    const t = trees(OLD);
    appendFileSync(join(t.head, "migrations", OLD[1] ?? "", "migration.sql"), "-- a note\n");
    const result = run(t);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${OLD[1]}: changed migration.sql after the parent held it`);
  });

  it("refuses a deleted migration", () => {
    const t = trees(OLD);
    rmSync(join(t.head, "migrations", OLD[2] ?? ""), { recursive: true });
    const result = run(t);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${OLD[2]}: is in the parent but not in the head`);
  });

  it("refuses a renamed migration, even to a valid later name", () => {
    const t = trees(OLD);
    renameSync(join(t.head, "migrations", OLD[1] ?? ""), join(t.head, "migrations", "00000000000003_properties"));
    const result = run(t);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${OLD[1]}: is in the parent but not in the head`);
  });

  it("refuses an extra file inside an old migration", () => {
    const t = trees(OLD);
    writeFileSync(join(t.head, "migrations", OLD[0] ?? "", "notes.txt"), "x\n");
    const result = run(t);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${OLD[0]}: holds different files in the head than in the parent`);
  });

  it("refuses a changed lock file", () => {
    const t = trees(OLD);
    writeFileSync(join(t.head, "migrations", "migration_lock.toml"), 'provider = "mysql"\n');
    const result = run(t);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("migration_lock.toml: differs from the parent's");
  });

  it("passes a valid new migration after the parent's last", () => {
    const t = trees(OLD);
    add(t.head, "00000000000003_rate_limit_counters");
    expect(run(t).status).toBe(0);
  });

  it("refuses a new migration that sorts before the parent's last", () => {
    const t = trees(OLD);
    add(t.head, "00000000000001a_x");
    add(t.head, "00000000000001_properties_more");
    const result = run(t);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`00000000000001_properties_more: is new but sorts before the parent's last`);
    expect(result.stdout).toContain("00000000000001a_x: is new but sorts before the parent's last");
    expect(result.stdout).toContain("00000000000001a_x: is new and does not match");
  });

  it("refuses a new name outside ^[0-9]{14}_[a-z0-9_]+$", () => {
    for (const name of ["00000000000003_Upper", "0000000000003_short", "00000000000003_dash-ed", "00000000000003_"]) {
      const t = trees(OLD);
      add(t.head, name);
      const result = run(t);
      expect([name, result.status]).toEqual([name, 1]);
      expect(result.stdout).toContain(`${name}: is new and does not match`);
    }
  });

  it.each(["mfa", "queue", "delivery", "recovery", "phase"])("refuses a new name holding %s", (word) => {
    const t = trees(OLD);
    const name = `00000000000003_add_${word}_table`;
    add(t.head, name);
    const result = run(t);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${name}: is new and holds the word ${word}`);
  });

  it("judges only new names: a parent already holding phase and mfa names passes with a valid new one", () => {
    const t = trees(["00000000000000_init", "00000000000001_phase2_properties", "00000000000002_mfa_foundation"]);
    add(t.head, "00000000000003_rate_limit_counters");
    expect(run(t).status).toBe(0);
  });

  // In byte order "_" (0x5f) comes before "b" (0x62); a collation that ignores "_" would swap these two.
  const locale = { LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" };
  // Where en_US.UTF-8 is not installed, bash falls back to byte order, and the locale cases would pass even without
  // the script's `export LC_ALL=C`. So they run only where the locale really orders "_ab" first; workflow.test.ts
  // requires that line in the script everywhere.
  const input = "20260101000000_a_z\n20260101000000_ab\n";
  const probe = spawnSync("sort", { input, encoding: "utf8", env: { ...process.env, ...locale } });
  const collates = probe.status === 0 && probe.stdout.startsWith("20260101000000_ab\n");

  function byteOrder(env: NodeJS.ProcessEnv): void {
    it("passes a new name that is later only in byte order", () => {
      const t = trees(["00000000000000_init", "20260101000000_a_z"]);
      add(t.head, "20260101000000_ab");
      expect(run(t, env).status).toBe(0);
    });

    it("refuses a new name that is earlier only in byte order", () => {
      const t = trees(["00000000000000_init", "20260101000000_ab"]);
      add(t.head, "20260101000000_a_z");
      const result = run(t, env);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("20260101000000_a_z: is new but sorts before the parent's last");
    });
  }

  describe("orders names by byte, in the caller's own locale", () => {
    byteOrder({});
  });

  describe.skipIf(!collates)("orders names by byte under en_US.UTF-8 (skipped where it is not installed)", () => {
    byteOrder(locale);
  });

  describe("the allow-list (ADR-0193 Decision 6)", () => {
    const NAME = OLD[1] ?? "";
    const ADR = "0200-replace-properties.md";
    const ENTRY = `${NAME} ${ADR}`;

    /** OLD's trees, the ADR folders beside them: the parent's empty, the head's holding `ADR`. */
    function permit(): { t: Trees; adrs: string[] } {
      const t = trees(OLD);
      const adrs = [join(t.parent, "..", "parent-adrs"), join(t.head, "..", "head-adrs")];
      for (const dir of adrs) mkdirSync(dir);
      writeFileSync(join(adrs[1] ?? "", ADR), "# ADR-0200\n");
      return { t, adrs };
    }
    const list = (prisma: string, ...lines: string[]): void =>
      writeFileSync(join(prisma, "migration-replacements.txt"), `# a header\n\n${lines.join("\n")}\n`);
    const replace = (prisma: string, name = NAME): void =>
      writeFileSync(join(prisma, "migrations", name, "migration.sql"), "SELECT 3;\n");

    it("honours a new entry whose ADR is new: only that migration.sql differs, and it is named", () => {
      const { t, adrs } = permit();
      list(t.head, ENTRY);
      replace(t.head);
      expect(run(t, {}, adrs)).toEqual({
        status: 0,
        stdout:
          `${NAME}: migration.sql replaced, as the allow-list's new entry and the new ADR ${ADR} permit\n` +
          "Append-only: the parent's 3 migration(s) are unchanged but for 1 the allow-list replaces.\n",
      });
    });

    it("reads a last entry with no line break after it", () => {
      const { t, adrs } = permit();
      writeFileSync(join(t.head, "migration-replacements.txt"), ENTRY);
      replace(t.head);
      expect(run(t, {}, adrs).status).toBe(0);
    });

    it("refuses the same edit with no entry, or with no ADR folders given", () => {
      const { t, adrs } = permit();
      replace(t.head);
      expect(run(t, {}, adrs).stdout).toContain(`${NAME}: changed migration.sql after the parent held it`);
      list(t.head, ENTRY);
      const bare = run(t);
      expect(bare.status).toBe(1);
      expect(bare.stdout).toContain(`${NAME}: is on the allow-list, but no ADR folders were given to check ${ADR}`);
      expect(bare.stdout).toContain(`${NAME}: changed migration.sql after the parent held it`);
    });

    it("honours nothing for an entry the parent's list already held", () => {
      const { t, adrs } = permit();
      list(t.parent, ENTRY);
      list(t.head, ENTRY);
      replace(t.head);
      const result = run(t, {}, adrs);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`${NAME}: changed migration.sql after the parent held it`);
      expect(result.stdout).not.toContain("replaced");
    });

    it("refuses an entry whose ADR the head lacks, or the parent already held", () => {
      const { t, adrs } = permit();
      list(t.head, `${NAME} 0201-missing.md`);
      replace(t.head);
      const missing = run(t, {}, adrs);
      expect(missing.status).toBe(1);
      expect(missing.stdout).toContain(`${NAME}: is on the allow-list, but the head's ADR folder does not hold 0201`);
      list(t.head, ENTRY);
      writeFileSync(join(adrs[0] ?? "", ADR), "# ADR-0200\n");
      const old = run(t, {}, adrs);
      expect(old.status).toBe(1);
      expect(old.stdout).toContain(`${NAME}: is on the allow-list, but ${ADR} is not new: the parent already held it`);
    });

    it("refuses a new ADR name that is a link to an old ADR, or empty", () => {
      for (const make of ["link", "empty"] as const) {
        const { t, adrs } = permit();
        const head = adrs[1] ?? "";
        writeFileSync(join(head, "0199-old.md"), "# ADR-0199\n");
        rmSync(join(head, ADR));
        if (make === "link") symlinkSync("0199-old.md", join(head, ADR));
        if (make === "empty") writeFileSync(join(head, ADR), "");
        list(t.head, ENTRY);
        replace(t.head);
        const result = run(t, {}, adrs);
        expect([make, result.status]).toEqual([make, 1]);
        expect(result.stdout).toContain(`${NAME}: is on the allow-list, but ${ADR} is a link or empty`);
        expect(result.stdout).not.toContain("replaced");
      }
    });

    it("still refuses deleting, renaming or adding a file to an honoured migration", () => {
      for (const change of ["delete", "rename", "add"] as const) {
        const { t, adrs } = permit();
        list(t.head, ENTRY);
        const folder = join(t.head, "migrations", NAME);
        if (change === "delete") rmSync(folder, { recursive: true });
        if (change === "rename") renameSync(folder, join(t.head, "migrations", "00000000000003_properties"));
        if (change === "add") writeFileSync(join(folder, "notes.txt"), "x\n");
        const result = run(t, {}, adrs);
        expect([change, result.status]).toEqual([change, 1]);
        const rule = change === "add" ? "holds different files in the head" : "is in the parent but not in the head";
        expect(result.stdout).toContain(`${NAME}: ${rule}`);
      }
    });

    it("refuses an entry whose migration.sql is unchanged, a duplicate entry and an unknown folder", () => {
      const { t, adrs } = permit();
      list(t.head, ENTRY);
      expect(run(t, {}, adrs).stdout).toContain(`${NAME}: is on the allow-list, but its migration.sql is unchanged`);
      replace(t.head);
      list(t.head, ENTRY, ENTRY, `00000000000009_nothing ${ADR}`);
      const result = run(t, {}, adrs);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`${NAME}: is on the allow-list twice`);
      expect(result.stdout).toContain("00000000000009_nothing: is on the allow-list, but the parent holds no such");
      expect(result.stdout).toContain(`${NAME}: changed migration.sql after the parent held it`);
      expect(result.stdout).not.toContain("replaced");
    });

    it("honours neither of two entries naming one folder, whatever their ADRs", () => {
      const { t, adrs } = permit();
      writeFileSync(join(adrs[1] ?? "", "0201-also.md"), "# ADR-0201\n");
      list(t.head, `${NAME} 0201-missing-first.md`, ENTRY, `${NAME} 0201-also.md`);
      replace(t.head);
      const result = run(t, {}, adrs);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`${NAME}: is on the allow-list twice`);
      expect(result.stdout).toContain(`${NAME}: changed migration.sql after the parent held it`);
      expect(result.stdout).not.toContain("replaced");
    });

    it("honours one new entry beside a standing entry for one folder: a second replacement, with its own ADR", () => {
      const { t, adrs } = permit();
      writeFileSync(join(adrs[0] ?? "", "0199-first.md"), "# ADR-0199\n");
      writeFileSync(join(adrs[1] ?? "", "0199-first.md"), "# ADR-0199\n");
      list(t.parent, `${NAME} 0199-first.md`);
      list(t.head, `${NAME} 0199-first.md`, ENTRY);
      replace(t.head);
      const result = run(t, {}, adrs);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`${NAME}: migration.sql replaced, as the allow-list's new entry and the new ADR`);
      expect(result.stdout).toContain(ADR);
    });

    it("matches a folder name as text, never as a pattern", () => {
      const { t, adrs } = permit();
      const dotted = "00000000000001_propertie.";
      for (const prisma of [t.parent, t.head]) add(prisma, dotted);
      list(t.head, ENTRY);
      replace(t.head);
      replace(t.head, dotted);
      const result = run(t, {}, adrs);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`${dotted}: changed migration.sql after the parent held it`);
      expect(result.stdout).toContain(`${NAME}: migration.sql replaced`);
      expect(result.stdout).not.toContain(`${dotted}: migration.sql replaced`);
    });

    it.each([
      NAME,
      `${ENTRY} extra`,
      ` ${ENTRY}`,
      `${NAME}  ${ADR}`,
      `${NAME}\t${ADR}`,
      `${ENTRY}\r`,
      `${NAME} ../${ADR}`,
      `${NAME} docs/decisions/${ADR}`,
      `${NAME} 200-replace.md`,
      `00000000000001_Properties ${ADR}`,
    ])("refuses the malformed line %j", (line) => {
      const { t, adrs } = permit();
      list(t.head, line);
      replace(t.head);
      const result = run(t, {}, adrs);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('migration-replacements.txt: line 3 is not "<migration folder> <ADR file name>"');
      expect(result.stdout).toContain(`${NAME}: changed migration.sql after the parent held it`);
    });

    it("judges every other name as before", () => {
      const { t, adrs } = permit();
      list(t.head, ENTRY);
      replace(t.head);
      replace(t.head, OLD[2]);
      add(t.head, "00000000000001b_x");
      const result = run(t, {}, adrs);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`${OLD[2]}: changed migration.sql after the parent held it`);
      expect(result.stdout).toContain("00000000000001b_x: is new but sorts before the parent's last");
      expect(result.stdout).not.toContain(`${NAME}: changed`);
    });

    it("ships the repository's list with comments only", () => {
      const text = readFileSync(join(REPO, "packages", "database", "prisma", "migration-replacements.txt"), "utf8");
      expect(text.split("\n").filter((line) => line !== "" && !line.startsWith("#"))).toEqual([]);
    });
  });
});
