import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { uncaughtRequestFields } from "@/lib/failure-log";
import monitoring from "../../infra/policy/monitoring.json";

/**
 * Where each counter's line is written (PT-10b4, ADR-0223, "Built in PT-10b4"). Each of `monitoring.json`'s six
 * counters names the file of its line: its component is the literal its logger is created with, each message the
 * constant first argument of a `warn` or `error` call of the listed severity, each code a constant of that file in
 * such a call's `code` field, each route the literal its route file answers a failure with; so a renamed line fails
 * CI instead of silencing a counter. M1's and M6's codes are each an outage or content a customer can cause, the lists
 * equal to the app's codes, so a new code fails CI until it is classified (C-7). Files are read as TypeScript parses
 * them, so a comment never counts.
 */
const REPO = join(__dirname, "..", "..");
const read = (file: string): string => readFileSync(join(REPO, file), "utf8");
const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true);
const walk = (node: ts.Node, visit: (node: ts.Node) => void): void => {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
};

type Codes = { messages?: string[]; codes?: string[]; routes?: string[]; uncaught?: string[] };
type Line = Codes & { file: string; componentFile?: string; component: string; severity: string };
type Counter = { id: string; filter: string[]; line: Line; outage?: string[]; content?: string[] };
const COUNTERS = Object.values(monitoring.metrics) as Counter[];
function byId(id: string): Counter {
  const found = COUNTERS.find((counter) => counter.id === id);
  if (found === undefined) throw new Error(`${id} is not on monitoring.json`);
  return found;
}
const METHOD: Record<string, string> = { WARNING: "warn", ERROR: "error" };

/** Each `x.warn(...)` and `x.error(...)` call with a constant message: its method, message and code constant. */
function logged(file: string): { method: string; message: string; code?: string }[] {
  const [objects, constants, found] = [new Map<string, ts.Expression>(), new Map<string, string>(),
    [] as { method: string; message: string; code?: string }[]];
  const source = parse(file);
  walk(source, (node) => {
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || node.initializer === undefined) return;
    objects.set(node.name.text, node.initializer);
    if (ts.isStringLiteral(node.initializer)) constants.set(node.name.text, node.initializer.text);
  });
  walk(source, (node) => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
    const [method, [message, fields]] = [node.expression.name.text, node.arguments];
    if (!["warn", "error"].includes(method) || message === undefined || !ts.isStringLiteral(message)) return;
    const literal = fields !== undefined && ts.isIdentifier(fields) ? objects.get(fields.text) : fields;
    const code = literal !== undefined && ts.isObjectLiteralExpression(literal)
      ? literal.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === "code") : undefined;
    const value = code !== undefined && ts.isPropertyAssignment(code) ? code.initializer : undefined;
    const text = value !== undefined && ts.isIdentifier(value) ? constants.get(value.text) : undefined;
    found.push({ method, message: message.text, ...(text === undefined ? {} : { code: text }) });
  });
  return found;
}

describe("the counters' source lines (PT-10b4)", () => {
  it.each(COUNTERS.map((counter): [string, Counter] => [counter.id, counter]))("%s's line is written", (_, counter) => {
    const { line } = counter;
    const filter = counter.filter.join(" ");
    const logger = `createLogger({ base: { component: "${line.component}" } })`;
    expect(read(line.componentFile ?? line.file)).toContain(logger);
    expect(filter).toContain(`severity = "${line.severity}" AND jsonPayload.component = "${line.component}"`);
    const calls = logged(line.file).filter((call) => call.method === METHOD[line.severity]);
    for (const message of line.messages ?? []) {
      expect(calls.map((call) => call.message)).toContain(message);
      expect(filter).toContain(`jsonPayload.message = "${message}"`);
    }
    for (const code of line.codes ?? []) {
      expect(calls.map((call) => call.code)).toContain(code);
      expect(filter).toContain(`"${code}"`);
    }
    expect((line.messages ?? []).length + (line.codes ?? []).length).toBeGreaterThan(0);
  });

  // A caught failure's route is the literal its route file answers with (`http.ts` logs it); an uncaught one's is the
  // method and Next.js's route pattern, which Next.js 15.5's app-route template gives as the file's path without
  // `/route` (normalizeAppPath; inferred for a running revision, which G1-39 reads).
  it("M2 names the four upload routes, and the three that read the session before their try (C-4)", () => {
    const { routes = [], uncaught = [] } = byId("M2").line;
    expect(read("apps/web/src/lib/http.ts")).toContain('logRequestFailure(error, route ?? "UNNAMED")');
    for (const route of routes) {
      const [method = "", path = ""] = route.split(" ");
      const code = read(`apps/web/src/app${path}/route.ts`);
      expect(code).toContain(`export async function ${method}(`);
      expect(code).toContain(`appErrorToResponse(error, "${route}")`);
      const caught = uncaught.includes(route);
      // The session is read outside the try, so its failure reaches Next.js; the PUT's own body read never counts.
      expect(caught && code.indexOf("await getCurrentUser()") < code.indexOf("try {")).toBe(caught);
      const context = { routePath: path, routeType: "route" };
      if (caught) expect(uncaughtRequestFields(new Error("x"), method, context, "id").route).toBe(route);
    }
    expect(routes).toHaveLength(4);
    expect(uncaught).toEqual(routes.filter((route) => route !== "PUT /api/storage/upload"));
  });
});

/**
 * The plain codes a declaration names as literals: a type's union members, a template such as `E${string}` as `E*`,
 * a set's entries or a function's returns, such as its fallback `UNEXPECTED`.
 */
function codesOf(file: string, name: string): string[] {
  const found: string[] = [];
  walk(parse(file), (node) => {
    if (!(ts.isTypeAliasDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) ||
      node.name === undefined || !ts.isIdentifier(node.name) || node.name.text !== name) return;
    walk(node, (inner) => {
      if (ts.isStringLiteral(inner) && /^[A-Z][A-Z0-9_]+$/.test(inner.text)) found.push(inner.text);
      if (ts.isTemplateLiteralTypeNode(inner)) found.push(`${inner.head.text}*`);
    });
  });
  return found;
}
/** What is wrong with a classification: a code of the app listed nowhere or twice, or a listed code the app lacks. */
function misclassified(app: readonly string[], counter: Counter): string[] {
  const [outage, content] = [counter.outage ?? [], counter.content ?? []];
  const listed = [...outage, ...content];
  return [...new Set([...app, ...listed])].filter((code) => !app.includes(code) ||
    listed.filter((entry) => entry === code).length !== 1).sort();
}

const ADAPTERS = "apps/web/src/lib/adapters.ts";
const SCAN_CODES = [...codesOf("packages/storage/src/clamav-scanner.ts", "ClamAvFailureCode"),
  ...codesOf(ADAPTERS, "scanFailureCode")];
const SMTP = "packages/storage/src/smtp/smtp-email-sender.ts";
const EMAIL_CODES = [...codesOf(SMTP, "LOGGED_CODES"), ...codesOf(SMTP, "smtpFailureCode"),
  ...codesOf(ADAPTERS, "emailFailureCode")];

describe("the counted codes, each an outage or content (PT-10b4, C-7)", () => {
  it.each<[string, string[], string[]]>([
    ["M1", SCAN_CODES, ["CLAMAV_LIMITS_EXCEEDED"]],
    ["M6", EMAIL_CODES, ["EENVELOPE"]],
  ])("%s lists every code the app logs once, and leaves out the content codes alone", (id, app, content) => {
    const counter = byId(id);
    const filter = counter.filter.join(" ");
    expect(app.length).toBeGreaterThan(content.length);
    expect(misclassified(app, counter)).toEqual([]);
    expect(counter.content).toEqual(content);
    for (const code of content) expect(filter).toContain(`AND NOT jsonPayload.code = "${code}"`);
    for (const code of counter.outage ?? []) expect(filter).not.toContain(`"${code}"`);
  });

  it("counts a hung clamd and a transport's code as an outage", () => {
    expect(byId("M1").outage).toEqual(expect.arrayContaining(["CLAMAV_IDLE", "E*", "UNEXPECTED"]));
    expect(byId("M6").outage).toEqual(expect.arrayContaining(["UNEXPECTED", "UNKNOWN"]));
  });

  it("fails a new code until it is classified, and a code the app no longer logs", () => {
    expect(misclassified([...SCAN_CODES, "CLAMAV_NEW"], byId("M1"))).toEqual(["CLAMAV_NEW"]);
    expect(misclassified([...EMAIL_CODES, "ENEW"], byId("M6"))).toEqual(["ENEW"]);
    expect(misclassified(SCAN_CODES.filter((code) => code !== "CLAMAV_IDLE"), byId("M1"))).toEqual(["CLAMAV_IDLE"]);
    expect(misclassified(SCAN_CODES, { ...byId("M1"), content: ["CLAMAV_LIMITS_EXCEEDED", "CLAMAV_IDLE"] }))
      .toEqual(["CLAMAV_IDLE"]);
  });
});
