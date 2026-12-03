/**
 * The infrastructure job's preflight (PT-10a1, ADR-0212 Decision 4). It reads the repository as text, with no
 * network, before `tofu init` fetches anything, so a pull request cannot make the job fetch or run code other than
 * the pinned provider: exactly one provider at its pinned version, in the code and in the lock file; no module,
 * backend, cloud, provisioner or import block; no override file; and no OpenTofu file outside `infra/tofu`. Since
 * PT-10a2 it also holds P13's written half (ADR-0214 Decision 5): each `location` or `region` is the text `var.region`,
 * since PT-10a3 also when the key is spelled with an escape or parentheses, on one line or across an open `(`. No root
 * file (its `.tf` files, lock file and fixture) holds a template interpolation, directive or strip marker or a
 * heredoc, comments included, so no quoted string spans lines and quote parity is exact; a code line ending inside a
 * string is refused as a second guard. A code line starting with `=>` is refused, so a for expression's key and its
 * arrow share a line, and so is an iterator named `var`, which would shadow `var.region`. A key computed by an
 * expression, such as `(local.k)`, `lower("LOCATION")`, an index or a conditional, is not read. Since PT-10a4 a
 * `dynamic` block is refused (ADR-0215 Decision 7). Since PT-10a11 one `backend` is not OpenTofu's: the line
 * `backend {`, with no label, directly inside a `google_compute_backend_service` resource, which is its NEG.
 *
 * It imports only `node:` built-ins, so the pinned Node.js image runs it by type stripping, as CI does:
 * `node infra/policy/preflight.ts <repository>`. It prints each refusal with its file and exits 1.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The one root, read as a single flat folder: no module, so no subfolder. */
export const ROOT = "infra/tofu";
const LOCK = ".terraform.lock.hcl";
const FIXTURE = "ci-fixture.tfvars";
/** A root file's name: lowercase words and hyphens, so no `_override.tf`; `override.tf` is refused by name. */
const ROOT_FILE = /^[a-z][a-z0-9-]*\.tf$/;
/** Anything OpenTofu reads, writes or would take as a root, refused outside the root's own listed files. */
const TOFU_NAME = /\.(?:tf|tofu)(?:\.json)?$|\.tfvars(?:\.json)?$|\.tfstate(?:\.backup)?$|\.tfplan$|^\.terraform/;
/** Folders the walk does not enter: dependencies and Git's own. */
const SKIPPED = new Set(["node_modules", ".git"]);

/** The one `terraform` block, line for line once comments and spacing are gone (`versions.tf`). */
const VERSIONS = [
  "terraform {",
  'required_version = "1.13.11"',
  "required_providers {",
  "google = {",
  'source = "registry.opentofu.org/hashicorp/google"',
  'version = "8.12.0"',
  "}",
  "}",
  "}",
];
/** The lock file's one provider, then its hashes, each `h1:` or `zh:`. */
const LOCKED = ['provider "registry.opentofu.org/hashicorp/google" {', 'version = "8.12.0"', 'constraints = "8.12.0"'];
const HASH = /^"(?:h1:[A-Za-z0-9+/]{43}=|zh:[0-9a-f]{64})",$/;
/**
 * A header: the keyword starts the line and a space, a quote, `{` or the line's end follows it, as HCL allows, so
 * `module"x"{` is one. `module = {` is an argument, not a block. HCL puts no line break inside a header.
 */
const header = (keywords: string): RegExp => new RegExp(`^(${keywords})(?=[\\s"{]|$)(?!\\s*=)`);
/**
 * A block that fetches or runs other code, or holds state elsewhere; or a `dynamic` block, which the plan's JSON
 * leaves out of its configuration, so P7 could not see what it writes (PT-10a4, ADR-0215 Decision 7).
 */
const BANNED_BLOCK = header("module|backend|cloud|provisioner|connection|import|dynamic");
/**
 * The one `backend` header read as no state backend (PT-10a11, ADR-0219 "Built in PT-10a11"): a load balancer's
 * backend, label-less as OpenTofu's never is, one level inside a resource of this header; all else stays refused.
 */
const LB_BACKEND = ["backend {", 'resource "google_compute_backend_service"'] as const;
/** A block whose type names its provider, or that names one, with its first label as written. */
const TYPED_BLOCK = new RegExp(`${header("resource|data|ephemeral|provider").source} ?"?([^\\s"{]*)`);
/**
 * The one form a typed block's header may take: plain quoted labels, then `{` ending the line. So no escape in a
 * label, which HCL decodes, and no body on the header's line, where a provider meta-argument could sit.
 */
const PLAIN_HEADER = /^(?:(?:resource|data|ephemeral) "google_[a-z0-9_]+" "[A-Za-z_][\w-]*"|provider "google") \{$/;
/**
 * A `location` or `region` argument or object key and what follows it: bare in a line's code outside its strings, or
 * quoted in the line itself. The plan's JSON keeps an expression's references, not its text, so `upper(var.region)`
 * looks like `var.region` there; here it does not (P13, ADR-0214 Decision 5).
 */
const LOCATION = /(?<![\w.-])(?:location|region)\s*[=:](?!=)(.*)$/;
const QUOTED_LOCATION = /"(?:location|region)"\s*[=:](?!=)(.*)$/;
/**
 * A line with each literal key spelled out (PT-10a3): a `\u` or `\U` escape decoded and a parenthesised literal,
 * `("location")`, read as the plain literal HCL makes of them. HCL reads a decoded `\u0024{` as text, not a template.
 */
function spelled(line: string): string {
  let text = line.replace(/\\u([0-9A-Fa-f]{4})|\\U([0-9A-Fa-f]{8})/g, (escape, four?: string, eight?: string) => {
    const point = Number.parseInt(four ?? eight ?? "", 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
  });
  for (let last = ""; last !== text; ) {
    last = text;
    text = text.replace(/\(\s*("[^"\\]*")\s*\)/g, "$1");
  }
  return text;
}
/** All a location may hold: `var.region` alone, then only the ends of blocks on its line. */
const VAR_REGION = /^\s*var\.region\s*(?:\}\s*)*$/;
/**
 * An iterator named `var`, in a for expression (`for var`, `for k, var` whatever the key's name, Unicode too) or a
 * dynamic block (`iterator = var`): inside it `var.region` is the iterator's, not the input (PT-10a3). Read on the
 * file's whole code, since HCL reads a line break inside a for expression as a space.
 */
const VAR_ITERATOR = /(?<![\w-])(?:for\s+(?:[^\s,]+\s*,\s*)?var|iterator\s*=\s*var)(?![\w-])/;
/** A provider meta-argument anywhere in a line's code outside its strings. */
const META_ARGUMENT = /(?<![\w-])providers?\s*=(?!=)/;

/**
 * A file's code, line by line: each line trimmed, spacing collapsed, and a `#` or `//` comment cut where it starts
 * outside a string. A cut can only shorten a line, never hide one, so a header at a line's start is always read.
 */
function codeLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.slice(0, scan(line).end).trim().replace(/\s+/g, " "))
    .filter((code) => code !== "");
}

/**
 * Where a line's code ends, at a comment outside a string, its code with every string's content left out, and
 * whether it ends inside a string.
 */
function scan(line: string): { end: number; unquoted: string; quoted: boolean } {
  let quoted = false;
  let unquoted = "";
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === "\\") i += 1;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "#" || (c === "/" && line[i + 1] === "/"))) return { end: i, unquoted, quoted };
    if (!quoted && c !== '"') unquoted += c;
  }
  return { end: line.length, unquoted, quoted };
}

/**
 * The code's lines with each line that leaves a `(` open, or ends inside a string (refused as well), joined to the
 * next (PT-10a3). HCL reads a line break inside `(` as a space, so a key such as `(` / `"location"` / `)` over three
 * lines is read whole. It only adds a reading: each line is still read alone.
 */
function joined(lines: readonly string[]): string[] {
  const whole: string[] = [];
  let open = "";
  for (const line of lines) {
    const text = open === "" ? line : `${open} ${line}`;
    const { unquoted, quoted } = scan(text);
    const depth = unquoted.split("(").length - unquoted.split(")").length;
    if (depth > 0 || quoted) open = text;
    else {
      whole.push(text);
      open = "";
    }
  }
  return open === "" ? whole : [...whole, open];
}

/** What no root file may hold anywhere in its text, comments included, each with its refusal (PT-10a3). */
const TEMPLATING: readonly (readonly [string, string])[] = [
  ["${", "a template interpolation"],
  ["%{", "a template directive"],
  ["~}", "a template strip marker"],
  ["<<", "a heredoc"],
];

/**
 * A call of a function that reads the operator's machine (a file, or a path there), renders a template, or whose
 * value is new at each apply (PT-10a5). A file read would put whatever the operator's machine holds, such as a
 * credential file, into the plan, the state and Google, while CI's plan sees only the fallback. Text wrapped in a
 * new-at-apply call is known only at apply, so P2 never reads its planned value; other values known only at apply,
 * such as a resource's attribute, are still not read (TODO). The root needs none of these calls. Every name starting
 * `file` is refused, so a hash reader added later is too. A name is refused wherever it stands before `(`, even after
 * `-` or `.`: a `-` may be subtraction, and the root calls nothing whose name ends in one of these.
 */
const BANNED_CALLS = [
  "file\\w*", "templatefile", "templatestring", "pathexpand", "abspath", "uuid", "timestamp", "bcrypt",
];
const BANNED_CALL = new RegExp(`(?<!\\w)(${BANNED_CALLS.join("|")})\\s*\\(`);

/**
 * Each root `.tf` file's own refusals: its blocks, its providers and the one `terraform` block. Its raw text holds no
 * template or heredoc (refused for every root file), so a string cannot span lines and the line read sees every quote.
 */
function checkCode(path: string, name: string, text: string): string[] {
  const problems: string[] = [];
  // A block comment could hide a header from a line-by-line read, so none is allowed: comments use `#`.
  if (text.includes("/*")) problems.push(`${path}: a block comment; use #`);
  const lines = codeLines(text);
  // With no `${` a string cannot run past a line's end, so this is a second guard: a `#` or `//` inside an open `${`
  // starts a comment that this read, cutting one outside a string only, would keep in the joined line (PT-10a3).
  if (lines.some((line) => scan(line).quoted)) problems.push(`${path}: a line ending inside a string`);
  // HCL reads a line break inside a for expression as a space, so a key could end one line and `=>` start the next;
  // refusing that keeps them on one line, where QUOTED_LOCATION reads the `=` of `=>` (PT-10a3).
  const arrow = `${path}: a for expression's => not on its key's line`;
  if (lines.some((line) => line.startsWith("=>"))) problems.push(arrow);
  const code = lines.map((line) => scan(line).unquoted).join(" ");
  if (VAR_ITERATOR.test(code)) problems.push(`${path}: an iterator named var`);
  const call = BANNED_CALL.exec(code)?.[1];
  if (call !== undefined) problems.push(`${path}: a call of ${call}(), refused in the root`);
  const located = `${path}: a location not var.region`;
  // The depth of `{` before each line, counted outside strings and comments, and the header that opened depth 1.
  let [depth, top] = [0, ""];
  for (const line of lines) {
    if (depth === 0) top = line;
    const nested = depth === 1 && top.startsWith(`${LB_BACKEND[1]} `) && line === LB_BACKEND[0];
    const unquoted = scan(line).unquoted;
    depth += (unquoted.match(/\{/g) ?? []).length - (unquoted.match(/\}/g) ?? []).length;
    const banned = BANNED_BLOCK.exec(line)?.[1];
    if (banned !== undefined && !nested) problems.push(`${path}: a ${banned} block`);
    const [, kind, type = ""] = TYPED_BLOCK.exec(line) ?? [];
    if (kind === "provider" && type !== "google") problems.push(`${path}: provider ${type}`);
    else if (kind !== undefined && kind !== "provider" && !type.startsWith("google_")) {
      problems.push(`${path}: ${kind} ${type}, of another provider`);
    } else if (kind !== undefined && !PLAIN_HEADER.test(line)) problems.push(`${path}: a ${kind} header, not plain`);
    if (META_ARGUMENT.test(scan(line).unquoted)) problems.push(`${path}: a provider meta-argument`);
    const keyed = (code: string): RegExpExecArray | null => QUOTED_LOCATION.exec(code);
    const written = [LOCATION.exec(scan(line).unquoted), keyed(line), keyed(spelled(line))];
    if (written.some((found) => found !== null && !VAR_REGION.test(found[1] ?? ""))) problems.push(located);
  }
  const across = joined(lines).map((line) => QUOTED_LOCATION.exec(spelled(line)));
  if (across.some((found) => found !== null && !VAR_REGION.test(found[1] ?? "")) && !problems.includes(located)) {
    problems.push(located);
  }
  if (name === "versions.tf") {
    if (JSON.stringify(lines) !== JSON.stringify(VERSIONS)) problems.push(`${path}: not the pinned terraform block`);
  } else if (lines.some((line) => header("terraform").test(line))) {
    problems.push(`${path}: a terraform block outside versions.tf`);
  }
  return problems;
}

/** The lock file: the one provider at its pinned version, then at least one `h1:` hash and nothing else. */
function checkLock(path: string, text: string): string[] {
  const lines = codeLines(text);
  const hashes = lines.slice(LOCKED.length + 1, -2);
  const shape =
    JSON.stringify(lines.slice(0, LOCKED.length + 1)) === JSON.stringify([...LOCKED, "hashes = ["]) &&
    JSON.stringify(lines.slice(-2)) === JSON.stringify(["]", "}"]) &&
    hashes.length > 0 &&
    hashes.every((line) => HASH.test(line)) &&
    hashes.some((line) => line.startsWith('"h1:'));
  return shape ? [] : [`${path}: not the pinned provider alone, with its hashes`];
}

/** Every refusal for the repository at `repo`, each naming its file; empty when the job may fetch. */
export function preflight(repo: string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(repo, dir), { withFileTypes: true })) {
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (dir === ROOT) {
        const listed = entry.isFile() && (ROOT_FILE.test(entry.name) || [LOCK, FIXTURE].includes(entry.name));
        if (!listed || entry.name === "override.tf") problems.push(`${path}: not a root file this check reads`);
        else seen.add(entry.name);
        const text = listed ? readFileSync(join(repo, path), "utf8") : "";
        for (const [mark, kind] of TEMPLATING) if (text.includes(mark)) problems.push(`${path}: ${kind}`);
        if (listed && entry.name.endsWith(".tf")) problems.push(...checkCode(path, entry.name, text));
      } else if (TOFU_NAME.test(entry.name)) {
        problems.push(`${path}: OpenTofu outside ${ROOT}`);
      } else if (entry.isDirectory() && !SKIPPED.has(entry.name)) {
        walk(path);
      }
    }
  };
  walk("");
  for (const name of ["versions.tf", "providers.tf", LOCK, FIXTURE]) {
    if (!seen.has(name)) problems.push(`${ROOT}/${name}: missing`);
  }
  if (seen.has(LOCK)) problems.push(...checkLock(`${ROOT}/${LOCK}`, readFileSync(join(repo, ROOT, LOCK), "utf8")));
  return problems;
}

const invoked = process.argv[1];
if (invoked !== undefined && import.meta.url === pathToFileURL(invoked).href) {
  const problems = preflight(process.argv[2] ?? ".");
  for (const problem of problems) console.error(`Refused: ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`Preflight passed: ${ROOT} pins registry.opentofu.org/hashicorp/google 8.12.0 alone.`);
}
