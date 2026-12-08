import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ARGUMENT_REFUSAL, checkDatabaseAddress } from "./check-database-address";

// Throwaway stand-ins; neither may reach either stream.
const ADDRESS = "postgresql://rd11-marker:rd11-marker-secret@db.rd11-marker.test:5432/rd11";
const VERIFIED = `${ADDRESS}?sslmode=require&sslaccept=strict&sslcert=%2Frun%2Frd11%2Fca.pem`;

describe("checkDatabaseAddress (C-10, S7)", () => {
  it("answers ok for one line that verifies the server, with or without its line break", () => {
    for (const input of [VERIFIED, `${VERIFIED}\n`, `${VERIFIED}\r\n`]) expect(checkDatabaseAddress(input)).toBe("ok");
  });

  it("answers refused for an address the production rule refuses, for nothing, and for more than one line", () => {
    for (const input of [
      ADDRESS,
      `${VERIFIED}&sslaccept=accept_invalid_certs`,
      `${VERIFIED}&SSLMODE=disable`,
      "",
      "\n",
      `${VERIFIED}\n${VERIFIED}\n`,
      `${VERIFIED.slice(0, 20)}\n${VERIFIED.slice(20)}`,
      `${VERIFIED}\n\n`,
      `${VERIFIED}\r`,
      `${VERIFIED.slice(0, 20)}\r${VERIFIED.slice(20)}`,
    ]) {
      expect(checkDatabaseAddress(input)).toBe("refused");
    }
  });
});

describe("the form-check command", () => {
  const OPS = join(__dirname, "..");
  const BIN = join(OPS, "src", "bin", "check-database-address.ts");

  function command(input: string, args: readonly string[] = []) {
    const run = spawnSync(join(OPS, "node_modules", ".bin", "tsx"), [BIN, ...args], {
      cwd: OPS,
      encoding: "utf8",
      input,
      env: { PATH: process.env.PATH ?? "" },
    });
    expect(`${run.stdout}${run.stderr}`).not.toMatch(/marker|5432|sslcert/);
    return { status: run.status, out: run.stdout, err: run.stderr };
  }

  it("reads the address on standard input and prints ok or refused alone, exiting 0 or 1", () => {
    expect(command(`${VERIFIED}\n`)).toEqual({ status: 0, out: "ok\n", err: "" });
    expect(command(`${ADDRESS}\n`)).toEqual({ status: 1, out: "refused\n", err: "" });
  });

  it("exits 2 on any argument, the script reading nothing and echoing nothing", () => {
    expect(command(`${VERIFIED}\n`, [VERIFIED])).toEqual({ status: 2, out: "", err: `${ARGUMENT_REFUSAL}\n` });
  });

  it("opens no connection: it imports only the rule's package, which depends on zod alone", () => {
    for (const file of [BIN, join(OPS, "src", "check-database-address.ts")]) {
      const imports = [...readFileSync(file, "utf8").matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
      expect(imports.every((name) => ["node:stream/consumers", "../check-database-address", "@app/shared"].includes(
        name ?? "",
      ))).toBe(true);
    }
    const shared = JSON.parse(readFileSync(join(OPS, "..", "..", "packages", "shared", "package.json"), "utf8"));
    expect(shared.dependencies).toEqual({ zod: "4.6.7" });
  });
});
