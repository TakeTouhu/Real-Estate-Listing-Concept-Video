import { posix } from "node:path";

/**
 * The five TLS keys of a database address the rule watches (S8, C-10). Prisma reads the first three
 * (ADR-0226); the last two are refused only when repeated or spelt another way.
 */
export const DATABASE_TLS_KEYS = ["sslmode", "sslaccept", "sslcert", "sslidentity", "sslpassword"] as const;

type DatabaseTlsKey = (typeof DATABASE_TLS_KEYS)[number];

/** What each required key must hold, and why, from what ADR-0226 measured (C-10). */
const REQUIRED: Partial<Record<DatabaseTlsKey, { readonly holds: (value: string) => boolean; readonly why: string }>> =
  {
    sslmode: {
      holds: (value) => value === "require",
      why: "DATABASE_URL must hold sslmode=require in production: another mode may connect in plain text",
    },
    sslaccept: {
      holds: (value) => value === "strict",
      why: "DATABASE_URL must hold sslaccept=strict in production: without it the server's certificate is not checked",
    },
    sslcert: {
      holds: (value) => posix.isAbsolute(value),
      why:
        "DATABASE_URL must hold sslcert naming an absolute path in production: the authority the server's " +
        "certificate is checked against",
    },
  };

/**
 * Why a database address does not verify its server, one line each, or none (C-10, ADR-0226). It must hold
 * `sslmode=require`, `sslaccept=strict` and `sslcert` naming an absolute path, and each of the five TLS keys at most
 * once, spelt in lower case and unencoded: Prisma reads the last of a repeated `sslmode`, `sslaccept` or `sslcert`
 * (F9a to F9e, F9i) and ignores `SSLMODE` and `SSLACCEPT` (F9f, F9g), so any other reading could check a value
 * Prisma does not use; the other keys and spellings are not measured. A value is read decoded, as Prisma reads `%2F`
 * in `sslcert` (F6). A line names a key of the list above, never the address or a part of it.
 */
export function databaseTlsProblems(address: string): string[] {
  let query: string;
  try {
    query = new URL(address).search.slice(1);
  } catch {
    return ["DATABASE_URL must be an address"];
  }
  const values = new Map<DatabaseTlsKey, string[]>();
  const variants = new Set<DatabaseTlsKey>();
  for (const piece of query.split("&")) {
    for (const [name, value] of new URLSearchParams(piece)) {
      const key = DATABASE_TLS_KEYS.find((known) => known === name.toLowerCase());
      if (key === undefined) continue;
      const end = piece.indexOf("=");
      if ((end === -1 ? piece : piece.slice(0, end)) !== key) variants.add(key);
      else values.set(key, [...(values.get(key) ?? []), value]);
    }
  }
  const problems: string[] = [];
  for (const key of DATABASE_TLS_KEYS) {
    const given = values.get(key) ?? [];
    const required = REQUIRED[key];
    if (variants.has(key)) {
      problems.push(`DATABASE_URL must spell ${key} in lower case and unencoded`);
    }
    if (given.length > 1) {
      problems.push(`DATABASE_URL must hold ${key} once: a repeated key may not be read as this rule reads it`);
    } else if (required !== undefined && !required.holds(given[0] ?? "")) {
      problems.push(required.why);
    }
  }
  return problems;
}
