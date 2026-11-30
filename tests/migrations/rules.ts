/**
 * The rules ADR-0193 sets for every migration after `00000000000035_rate_limit_counters`, as pure functions of the
 * migration's name, its SQL and `docs/migration-notes.md`. Nothing here reads a file or a database.
 *
 * - No explicit transaction: no statement, outside comments, strings and dollar-quoted bodies, that is `BEGIN`,
 *   `START TRANSACTION`, `COMMIT`, `END` (unless it closes a function's `BEGIN ATOMIC` body), `ROLLBACK`, `ABORT` or
 *   `PREPARE TRANSACTION`. Prisma runs a file as one implicit transaction; a `COMMIT` or `END` inside it keeps what
 *   came before after a later failure. Migration 19 is the historical exception.
 * - `CONCURRENTLY` only in a file that holds one statement: beside another it fails with `25001`.
 * - The notes hold, in a section naming the migration, a line `Safe with the previous build: yes` or `… no`, the
 *   answer ending the line or followed by `.`, `,`, `;` or `:`.
 */

/** The last migration these rules do not judge; every later name, in byte order, is judged. */
export const LAST_UNJUDGED = "00000000000035_rate_limit_counters";

export const RULES = {
  transaction:
    "holds a transaction statement (BEGIN, START TRANSACTION, COMMIT, END, ROLLBACK, ABORT, PREPARE TRANSACTION)",
  concurrently: "uses CONCURRENTLY beside another statement",
  safe: 'has no decided "Safe with the previous build: yes" or "no" line in a section of migration-notes.md naming it',
} as const;

export interface Finding {
  readonly name: string;
  readonly rule: string;
}

export interface Migration {
  readonly name: string;
  readonly sql: string;
}

/** Byte order, as `LC_ALL=C sort` gives: these names are ASCII, so UTF-16 code units compare as bytes do. */
export const byteOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The names these rules judge, in byte order: those whose whole name sorts after `LAST_UNJUDGED`. */
export const judgedNames = (names: readonly string[]): string[] =>
  names.filter((name) => byteOrder(name, LAST_UNJUDGED) > 0).sort(byteOrder);

/** A dollar-quote tag follows identifier rules, so a letter may be any Unicode letter. */
const DOLLAR_TAG = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy;
const isWord = (char: string | undefined): boolean => char !== undefined && /[\p{L}\p{N}_$]/u.test(char);

/** Where the comment, quoted text or dollar-quoted body starting at `at` ends (exclusive), or -1 for none. */
function quotedEnd(sql: string, at: number): number {
  if (sql.startsWith("--", at)) {
    const newline = sql.indexOf("\n", at);
    return newline === -1 ? sql.length : newline;
  }
  if (sql.startsWith("/*", at)) {
    let depth = 0;
    for (let i = at; i < sql.length; i += 1) {
      if (sql.startsWith("/*", i)) {
        depth += 1;
        i += 1;
      } else if (sql.startsWith("*/", i)) {
        depth -= 1;
        i += 1;
        if (depth === 0) return i + 1;
      }
    }
    return sql.length;
  }
  const quote = sql[at];
  if (quote === "'" || quote === '"') {
    // E'…' takes backslash escapes; a longer word ending in E before the quote is not that prefix.
    const escapes = quote === "'" && /[Ee]/.test(sql[at - 1] ?? "") && !isWord(sql[at - 2]);
    for (let i = at + 1; i < sql.length; i += 1) {
      if (escapes && sql[i] === "\\") i += 1;
      else if (sql[i] === quote && sql[i + 1] === quote) i += 1;
      else if (sql[i] === quote) return i + 1;
    }
    return sql.length;
  }
  if (quote === "$" && !isWord(sql[at - 1])) {
    DOLLAR_TAG.lastIndex = at;
    const tag = DOLLAR_TAG.exec(sql)?.[0];
    if (tag !== undefined) {
      const close = sql.indexOf(tag, at + tag.length);
      return close === -1 ? sql.length : close + tag.length;
    }
  }
  return -1;
}

/**
 * The SQL with every comment, string literal, quoted identifier's content and dollar-quoted body replaced by
 * spaces, line breaks kept, so only the statements' own words remain. An unterminated one blanks the rest.
 */
export function sqlCode(sql: string): string {
  const out: string[] = [];
  let at = 0;
  while (at < sql.length) {
    const end = quotedEnd(sql, at);
    if (end === -1) {
      out.push(sql[at] ?? "");
      at += 1;
    } else {
      out.push(sql.slice(at, end).replace(/[^\n]/g, " "));
      at = end;
    }
  }
  return out.join("");
}

/** The statements of a file, judged on `sqlCode`: the text between semicolons, trimmed, empty ones left out. */
export const statementsOf = (sql: string): string[] =>
  sqlCode(sql)
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");

const TRANSACTION = /^(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT|PREPARE\s+TRANSACTION)\b(?!\s+ATOMIC\b)/i;

/**
 * Whether the statements hold a transaction statement. `END` is `COMMIT` under another name, except the bare `END` that
 * closes a function's `BEGIN ATOMIC` body: splitting at semicolons leaves that `END` as a statement of its own.
 */
function transactionStatements(statements: readonly string[]): boolean {
  let atomicOpen = false;
  for (const statement of statements) {
    if (atomicOpen && /^END$/i.test(statement)) {
      atomicOpen = false;
    } else if (TRANSACTION.test(statement)) {
      return true;
    } else if (/\bBEGIN\s+ATOMIC\b/i.test(statement) && !/\bBEGIN\s+ATOMIC\s+END$/i.test(statement)) {
      atomicOpen = true;
    }
  }
  return false;
}

/** What a migration's own SQL breaks. */
export function sqlFindings({ name, sql }: Migration): Finding[] {
  const statements = statementsOf(sql);
  const findings: Finding[] = [];
  if (transactionStatements(statements)) findings.push({ name, rule: RULES.transaction });
  if (statements.length > 1 && statements.some((statement) => /\bCONCURRENTLY\b/i.test(statement))) {
    findings.push({ name, rule: RULES.concurrently });
  }
  return findings;
}

/** The notes' sections: each heading outside a code fence (``` or ~~~, closed by the same kind) starts one. */
export function sectionsOf(notes: string): string[] {
  const sections: string[][] = [[]];
  let fence: string | undefined;
  for (const line of notes.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined && fence === undefined) fence = marker;
    else if (marker !== undefined && fence !== undefined && marker[0] === fence[0] && marker.length >= fence.length) {
      fence = undefined;
      sections[sections.length - 1]?.push(line);
      continue;
    }
    if (fence === undefined && /^#{1,6} /.test(line)) sections.push([]);
    sections[sections.length - 1]?.push(line);
  }
  return sections.map((lines) => lines.join("\n"));
}

/**
 * A line, its list marker and emphasis aside, that reads `Safe with the previous build: yes` or `… no`: one answer,
 * ending the line or followed by `.`, `,`, `;` or `:`, and no `or` after it. "yes or no", "no idea" and "yes?" are
 * not decided.
 */
const SAFE = /^Safe with the previous build: (?:yes|no)(?:$|[.,;:](?!\s*(?:[Oo]r|[Yy]es|[Nn]o)\b))/;
const holdsSafeLine = (section: string): boolean =>
  section.split("\n").some((line) => SAFE.test(line.replace(/[*_`]/g, "").replace(/^\s*[-+]\s+/, "").trim()));

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The name as a whole token: no name character right before or after it. */
const namesIt = (name: string, section: string): boolean =>
  new RegExp(`(?<![A-Za-z0-9_])${escaped(name)}(?![A-Za-z0-9_])`).test(section);

/** Whether the notes say, beside the migration's name, whether the previous build survives it. */
export function notesFindings(name: string, notes: string): Finding[] {
  const named = sectionsOf(notes).filter((section) => namesIt(name, section));
  return named.some(holdsSafeLine) ? [] : [{ name, rule: RULES.safe }];
}

/** Every finding for the judged migrations of a set, in byte order of their names. */
export function checkMigrations(migrations: readonly Migration[], notes: string): Finding[] {
  const judged = new Set(judgedNames(migrations.map(({ name }) => name)));
  return [...migrations]
    .filter(({ name }) => judged.has(name))
    .sort((a, b) => byteOrder(a.name, b.name))
    .flatMap((migration) => [...sqlFindings(migration), ...notesFindings(migration.name, notes)]);
}
