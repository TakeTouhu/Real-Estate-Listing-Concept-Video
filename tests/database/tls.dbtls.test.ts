import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";

/**
 * What Prisma 5.22.0 verifies of a PostgreSQL server's certificate, measured and pinned (PT-11b1, ADR-0226).
 *
 * The `database` job starts two servers of its own PostgreSQL image that take TLS alone over TCP
 * (`tests/database/dbtls-certificates.sh` makes their certificates at the job's start): on 5433 one whose
 * certificate names `localhost` and 127.0.0.1, on 5434 one whose certificate names no host. The job's own
 * server, `DATABASE_URL`, has TLS off. Each case opens a client with its own address and reads `ssl` from
 * `pg_stat_ssl` for its own backend; a refused one keeps Prisma's error code and OpenSSL's reason alone. An
 * upgrade of Prisma, of the job's image or of the runner's OpenSSL that changes any answer fails here.
 *
 * Nothing is printed: no address, message or certificate, only the outcomes this file compares. Every read goes
 * through `refusal()`, so a server that cannot be reached shows Prisma's code alone.
 */

const DIR = process.env.DBTLS_DIR ?? "";
const JOB_DATABASE = process.env.DATABASE_URL ?? "";
if (DIR === "" || JOB_DATABASE === "") throw new Error("Set DBTLS_DIR and DATABASE_URL (vitest.dbtls.config.ts).");

const CA = join(DIR, "ca.pem");
const OTHER_CA = join(DIR, "other-ca.pem");
const NAMED = "5433";
const NAMELESS = "5434";

/** A TLS server's address: the role and database the job's start made, with no password. */
const tls = (host: string, port: string, query: string): string =>
  `postgresql://dbtls@${host}:${port}/dbtls?${query}`;
const strict = (ca: string): string => `sslmode=require&sslcert=${ca}&sslaccept=strict`;
const acceptAny = (ca: string): string => `sslmode=require&sslcert=${ca}&sslaccept=accept_invalid_certs`;

/** The job's own server's address, with one more query; it is never printed. */
function plain(query: string): string {
  const url = new URL(JOB_DATABASE);
  url.search = url.search === "" ? `?${query}` : `${url.search}&${query}`;
  return url.toString();
}

type Outcome = "encrypted" | "plain" | `refused ${string}`;

/**
 * A refusal's code, and the reason at the end of its message when that is letters, spaces and brackets alone (such
 * as OpenSSL's "(IP address mismatch)"): never a path, an address or a name with a dot or quote in it.
 */
function refusal(error: unknown): Outcome {
  const code = error instanceof Prisma.PrismaClientInitializationError ? (error.errorCode ?? "with no code") : "other";
  const last = error instanceof Error ? (error.message.trim().split("\n").at(-1) ?? "") : "";
  const at = last.lastIndexOf(": ");
  const reason = at < 0 ? "" : last.slice(at + 2);
  return /^[A-Za-z ()]+$/.test(reason) ? `refused ${code} ${reason}` : `refused ${code}`;
}

/** An error thrown as its outcome alone, so Vitest prints no address or message of Prisma's. */
class Refused extends Error {
  constructor(readonly outcome: Outcome) {
    super(outcome);
  }
}

/** Connects first, so a refusal carries its code, then reads. */
async function read<T>(url: string, query: (client: PrismaClient) => Promise<T>): Promise<T> {
  const client = new PrismaClient({ datasources: { db: { url } } });
  try {
    await client.$connect();
    return await query(client);
  } catch (error) {
    throw new Refused(refusal(error));
  } finally {
    await client.$disconnect();
  }
}

/** Reads its own backend's `ssl`; a refusal is the outcome. */
async function connect(url: string): Promise<Outcome> {
  try {
    const rows = await read(url, (client) =>
      client.$queryRaw<{ ssl: boolean }[]>`SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()`,
    );
    return rows[0]?.ssl === true ? "encrypted" : "plain";
  } catch (error) {
    if (error instanceof Refused) return error.outcome;
    throw error;
  }
}

/** The refusals measured: the chain fails, the address or name is not the certificate's, the server's hba says no,
 * the server has TLS off. */
const UNTRUSTED = "refused P1011 (unable to get local issuer certificate)";
const MISMATCH = "refused P1011 (IP address mismatch)";
const NAME_MISMATCH = "refused P1011 (hostname mismatch)";
const DENIED = "refused P1010";
const NO_TLS = "refused P1011 server does not support TLS";

const CASES: readonly (readonly [id: string, address: () => string, expected: Outcome])[] = [
  // F1: a CA named but no `strict`: any certificate passes, the nameless one too.
  ["F1, named server", () => tls("localhost", NAMED, `sslmode=require&sslcert=${OTHER_CA}`), "encrypted"],
  ["F1, nameless server", () => tls("127.0.0.1", NAMELESS, `sslmode=require&sslcert=${OTHER_CA}`), "encrypted"],
  ["F2: strict, unrelated CA", () => tls("localhost", NAMED, strict(OTHER_CA)), UNTRUSTED],
  ["F3: strict, the CA, host in the DNS SAN", () => tls("localhost", NAMED, strict(CA)), "encrypted"],
  ["F4: strict, the CA, a certificate naming no host", () => tls("127.0.0.1", NAMELESS, strict(CA)), MISMATCH],
  ["F4b: F4 dialled by the name localhost", () => tls("localhost", NAMELESS, strict(CA)), NAME_MISMATCH],
  ["F5: strict, the CA, host in the IP SAN", () => tls("127.0.0.1", NAMED, strict(CA)), "encrypted"],
  [
    "F6: F3 with sslcert spelt with %2F",
    () => tls("localhost", NAMED, strict(encodeURIComponent(CA))),
    "encrypted",
  ],
  ["F7: sslmode=disable, refused by the server", () => tls("localhost", NAMED, "sslmode=disable"), DENIED],
];

/** S8's question: which of a repeated key Prisma reads, and whether it reads a key spelt in capitals. */
const KEYS: readonly (readonly [id: string, address: () => string, expected: Outcome])[] = [
  [
    "F9a: sslaccept=strict, then accept_invalid_certs, unrelated CA",
    () => tls("localhost", NAMED, `${strict(OTHER_CA)}&sslaccept=accept_invalid_certs`),
    "encrypted",
  ],
  [
    "F9b: sslaccept=accept_invalid_certs, then strict, unrelated CA",
    () => tls("localhost", NAMED, `${acceptAny(OTHER_CA)}&sslaccept=strict`),
    UNTRUSTED,
  ],
  [
    "F9c: sslmode=require, then disable",
    () => tls("localhost", NAMED, `${strict(CA)}&sslmode=disable`),
    DENIED,
  ],
  [
    "F9d: sslmode=disable, then require",
    () => tls("localhost", NAMED, `sslmode=disable&${strict(CA)}`),
    "encrypted",
  ],
  [
    "F9e: sslcert the unrelated CA, then the CA",
    () => tls("localhost", NAMED, `${strict(OTHER_CA)}&sslcert=${CA}`),
    "encrypted",
  ],
  ["F9f: SSLMODE=disable alone", () => tls("localhost", NAMED, "SSLMODE=disable"), "encrypted"],
  [
    "F9g: SSLACCEPT=strict, unrelated CA",
    () => tls("localhost", NAMED, `sslmode=require&sslcert=${OTHER_CA}&SSLACCEPT=strict`),
    "encrypted",
  ],
  [
    "F9h: sslaccept=STRICT, the value in capitals, unrelated CA",
    () => tls("localhost", NAMED, `sslmode=require&sslcert=${OTHER_CA}&sslaccept=STRICT`),
    UNTRUSTED,
  ],
  [
    "F9i: sslcert the CA, then the unrelated CA",
    () => tls("localhost", NAMED, `${strict(CA)}&sslcert=${OTHER_CA}`),
    UNTRUSTED,
  ],
  ["F10: strict against a server with TLS off", () => plain(strict(CA)), NO_TLS],
  ["F10b: sslmode=require alone against a server with TLS off", () => plain("sslmode=require"), NO_TLS],
  ["F10c: F1's address against a server with TLS off", () => plain(`sslmode=require&sslcert=${OTHER_CA}`), NO_TLS],
  ["F11: sslmode=prefer against a server with TLS off", () => plain("sslmode=prefer"), "plain"],
];

/** `prisma migrate deploy` from the package, as the job's own step runs it: its status and first error code. */
function migrate(url: string): { readonly status: number | null; readonly code: string } {
  const run = spawnSync("pnpm", ["--filter", "@app/database", "exec", "prisma", "migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    encoding: "utf8",
  });
  return { status: run.status, code: /\bP\d{4}\b/.exec(`${run.stdout}${run.stderr}`)?.[0] ?? "none" };
}

describe("Prisma 5.22.0 against PostgreSQL with TLS", () => {
  it("finds the job's own server with TLS off, as F10 and F11 need", async () => {
    const url = new URL(JOB_DATABASE);
    expect([...url.searchParams.keys()].filter((key) => /^ssl/i.test(key))).toEqual([]);
    const ssl = await read(
      plain("sslmode=disable"),
      (client) => client.$queryRaw`SELECT current_setting('ssl') AS ssl`,
    );
    expect(ssl).toEqual([{ ssl: "off" }]);
  });

  it.each(CASES)("%s", async (_, address, expected) => {
    expect(await connect(address())).toBe(expected);
  });

  it.each(KEYS)("%s", async (_, address, expected) => {
    expect(await connect(address())).toBe(expected);
  });

  it("F8: migrate deploy is refused with the unrelated CA, and applies every migration with F3's address", async () => {
    expect(migrate(tls("localhost", NAMED, strict(OTHER_CA)))).toEqual({ status: 1, code: "P1011" });
    expect(migrate(tls("localhost", NAMED, strict(CA)))).toEqual({ status: 0, code: "none" });

    const folders = readdirSync(join(__dirname, "..", "..", "packages", "database", "prisma", "migrations"), {
      withFileTypes: true,
    }).filter((entry) => entry.isDirectory());
    const [row] = await read(
      tls("localhost", NAMED, strict(CA)),
      (client) => client.$queryRaw<{ applied: bigint }[]>`
        SELECT count(*) AS applied FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
    );
    expect(Number(row?.applied)).toBe(folders.length);
  });
});
