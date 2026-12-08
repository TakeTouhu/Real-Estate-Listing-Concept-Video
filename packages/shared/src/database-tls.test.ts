import { describe, expect, it } from "vitest";
import { DATABASE_TLS_KEYS, databaseTlsProblems } from "./database-tls";

// Throwaway stand-ins: no part of them may reach a line, which `refused` checks for every case.
const SECRET = "rd11-marker-secret";
const HOST = "rd11-marker-host.test";
const BASE = `postgresql://rd11-marker-user:${SECRET}@${HOST}:5432/rd11-marker-db`;
const VERIFIED = "sslmode=require&sslaccept=strict&sslcert=/run/rd11-marker/ca.pem";

const MODE = "DATABASE_URL must hold sslmode=require in production: another mode may connect in plain text";
const ACCEPT =
  "DATABASE_URL must hold sslaccept=strict in production: without it the server's certificate is not checked";
const CERT =
  "DATABASE_URL must hold sslcert naming an absolute path in production: the authority the server's " +
  "certificate is checked against";
const once = (key: string) => `DATABASE_URL must hold ${key} once: Prisma reads the last of a repeated key`;
const spelt = (key: string) =>
  `DATABASE_URL must spell ${key} in lower case and unencoded: another spelling is not read alike`;

/** The rule's lines for an address with this query; none may hold any part of the address. */
function refused(query: string): string[] {
  const lines = databaseTlsProblems(`${BASE}?${query}`);
  expect(lines.join("\n")).not.toMatch(/marker|5432|postgresql|accept_invalid|prefer|disable/);
  return lines;
}

describe("databaseTlsProblems (C-10, ADR-0226)", () => {
  it("accepts the three parameters, in any order and beside other keys", () => {
    expect(refused(VERIFIED)).toEqual([]);
    expect(refused("sslcert=/ca.pem&schema=public&sslaccept=strict&connection_limit=5&sslmode=require")).toEqual([]);
    // Each of the last two keys once, which the rule does not otherwise read.
    expect(refused(`${VERIFIED}&sslidentity=/run/id.p12&sslpassword=x`)).toEqual([]);
  });

  it("reads values decoded, as Prisma reads %2F in sslcert (F6), and refuses one decoded to a relative path", () => {
    expect(refused("sslmode=require&sslaccept=strict&sslcert=%2Frun%2Frd11-marker%2Fca.pem")).toEqual([]);
    expect(refused("sslmode=require&sslaccept=strict&sslcert=run%2Fca.pem")).toEqual([CERT]);
    expect(refused("sslmode=requir%65&sslaccept=stric%74&sslcert=/ca.pem")).toEqual([]);
  });

  it("refuses an address with no query, naming each of the three", () => {
    expect(databaseTlsProblems(BASE)).toEqual([MODE, ACCEPT, CERT]);
    expect(databaseTlsProblems(`${BASE}?`)).toEqual([MODE, ACCEPT, CERT]);
    // A fragment is no part of the query, for the URL parser as for Prisma.
    expect(databaseTlsProblems(`${BASE}#${VERIFIED}`)).toEqual([MODE, ACCEPT, CERT]);
    expect(refused("sslmode=require#&sslaccept=strict&sslcert=/ca.pem")).toEqual([ACCEPT, CERT]);
  });

  it("refuses any sslmode but require, written exactly", () => {
    for (const mode of ["prefer", "disable", "REQUIRE", "require ", "", "verify-full"]) {
      expect(refused(`sslmode=${mode}&sslaccept=strict&sslcert=/ca.pem`)).toEqual([MODE]);
    }
    expect(refused("sslmode&sslaccept=strict&sslcert=/ca.pem")).toEqual([MODE]);
    expect(refused("sslaccept=strict&sslcert=/ca.pem")).toEqual([MODE]);
  });

  it("refuses any sslaccept but strict, written exactly, though Prisma reads STRICT (F9h)", () => {
    for (const accept of ["accept_invalid_certs", "STRICT", "Strict", ""]) {
      expect(refused(`sslmode=require&sslaccept=${accept}&sslcert=/ca.pem`)).toEqual([ACCEPT]);
    }
    expect(refused("sslmode=require&sslcert=/ca.pem")).toEqual([ACCEPT]);
  });

  it("refuses a missing, empty or relative sslcert", () => {
    for (const cert of ["ca.pem", "./ca.pem", "../ca.pem", "run/ca.pem", "", "~/ca.pem"]) {
      expect(refused(`sslmode=require&sslaccept=strict&sslcert=${cert}`)).toEqual([CERT]);
    }
    expect(refused("sslmode=require&sslaccept=strict")).toEqual([CERT]);
  });

  it("refuses each of the five keys given twice, whatever the values, as Prisma reads the last (F9)", () => {
    expect(refused(`${VERIFIED}&sslaccept=accept_invalid_certs`)).toEqual([once("sslaccept")]);
    expect(refused(`${VERIFIED}&sslmode=prefer`)).toEqual([once("sslmode")]);
    expect(refused(`${VERIFIED}&sslcert=/other.pem`)).toEqual([once("sslcert")]);
    expect(refused(`${VERIFIED}&sslmode=require`)).toEqual([once("sslmode")]);
    expect(refused(`${VERIFIED}&sslidentity=/a&sslidentity=/b`)).toEqual([once("sslidentity")]);
    expect(refused(`${VERIFIED}&sslpassword=a&sslpassword=a`)).toEqual([once("sslpassword")]);
    expect(refused(`sslaccept=accept_invalid_certs&${VERIFIED}&sslmode=disable`)).toEqual([
      once("sslmode"),
      once("sslaccept"),
    ]);
  });

  it("refuses a key of the five spelt in another case or percent-encoded, beside the right one or alone", () => {
    expect(refused(`${VERIFIED}&SSLMODE=disable`)).toEqual([spelt("sslmode")]);
    expect(refused(`${VERIFIED}&SslAccept=accept_invalid_certs`)).toEqual([spelt("sslaccept")]);
    expect(refused(`${VERIFIED}&SSLCERT=/other.pem`)).toEqual([spelt("sslcert")]);
    expect(refused(`${VERIFIED}&SSLIdentity=/a`)).toEqual([spelt("sslidentity")]);
    expect(refused(`${VERIFIED}&sslPassword=a`)).toEqual([spelt("sslpassword")]);
    expect(refused(`${VERIFIED}&ssl%6Dode=prefer`)).toEqual([spelt("sslmode")]);
    expect(refused("SSLMODE=require&sslaccept=strict&sslcert=/ca.pem")).toEqual([spelt("sslmode"), MODE]);
    expect(refused("sslmode=require&SSLACCEPT=strict&sslcert=/ca.pem")).toEqual([spelt("sslaccept"), ACCEPT]);
  });

  it("leaves other keys alone, even ones that begin ssl", () => {
    expect(refused(`${VERIFIED}&sslrootcert=x&SSLROOTCERT=y&ssl=1&sslmodes=prefer`)).toEqual([]);
  });

  it("refuses what is not an address, naming nothing of it", () => {
    for (const value of ["", `${HOST}/rd11`, `//${SECRET}@${HOST}`]) {
      expect(databaseTlsProblems(value)).toEqual(["DATABASE_URL must be an address"]);
    }
  });

  it("watches the five keys S8 names", () => {
    expect(DATABASE_TLS_KEYS).toEqual(["sslmode", "sslaccept", "sslcert", "sslidentity", "sslpassword"]);
  });
});
