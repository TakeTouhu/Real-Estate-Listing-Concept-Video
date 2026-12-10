import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";
import { DISCLOSURE_LAYER_ASSETS } from "@app/domain";
import { loadWorkerEnv, serverEnvSchema, WORKER_ENV_VARIABLES, WORKER_REQUIRED_NUMBERS } from "@app/shared";
import { PRODUCTION_COMPOSE_PROGRAM, PRODUCTION_PROBE_PROGRAM } from "@app/storage/managed-output-steps";
import { FIRST_DEPLOYMENT_CHECKS } from "../apps/ops/src/first-deployment/checks";
import { OUTCOMES, exitCodeOf, summaryOf } from "../apps/ops/src/first-deployment/report";
import secrets from "../infra/policy/secrets.json";

/**
 * The rules every container image's recipe keeps (RD-10a, ADR-0175), read as
 * text: a pinned base and one digest for all, no build argument, no timer, no
 * proxy, secret or setting baked in, a numeric non-root user, an ignore file
 * that keeps secrets and outputs out of the build context, and a workflow that
 * builds each image, scans it with pinned Syft and Grype, and pushes none. A
 * later image adds its Dockerfile here. Our ClamAV image is not built on the
 * Node.js base, so it has a guard block of its own (PT-10a8, ADR-0218).
 */
const REPO_ROOT = join(__dirname, "..");
const DOCKERFILES = [
  "apps/web/Dockerfile",
  "apps/worker/Dockerfile",
  "packages/database/Dockerfile",
  "apps/ops/Dockerfile",
  "apps/ops/checks.Dockerfile",
];
/** Our ClamAV image (PT-10a8, ADR-0218 Decision 2): the official image at CI's pin, outside `DOCKERFILES` (F8). */
const CLAMAV_DOCKERFILE = "infra/clamav/Dockerfile";
const WORKFLOW = ".github/workflows/ci.yml";
const DIGEST = "sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6";

/** An outside image: repository, tag and index digest. */
const PINNED = /^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/;
/**
 * Proxies, secrets, and the names the repository bans or production refuses; the last,
 * `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK`, would let two migration runs proceed at once (ADR-0192 Decision 3). The list
 * lives in `infra/policy/secrets.json`, which P2 reads for a container's plain values too (PT-10a5, ADR-0215).
 */
const BANNED_ENV = new RegExp(secrets.bannedEnv.join("|"), "i");
/** No setting the app reads is baked in; `NODE_ENV` is the image's own, which `server.js` fixes anyway. */
const SETTINGS = Object.keys(serverEnvSchema.shape).filter((name) => name !== "NODE_ENV");
/** Every line of the ignore file: a later edit may add a line, never drop one. */
const REQUIRED_IGNORES = [
  "**/.git",
  ".github",
  "**/.claude",
  "docs",
  ".pnpm-store",
  "**/dist",
  "**/out",
  "**/.env",
  "**/.env.*",
  "**/node_modules",
  "**/.next",
  "**/coverage",
  "**/.vitest",
  "**/playwright-report",
  "**/test-results",
  "**/.e2e",
  "**/.dev-storage",
  "**/.dev-outbox",
  "**/.dev-provider",
  "**/*.tsbuildinfo",
  "**/next-env.d.ts",
  "**/*.log",
];

/**
 * The first instruction of each image's own stage, as root: the base image's npm, npx and corepack removed, and the
 * build refused if any is still reachable (ADR-0213). Its npm carried GHSA-ghv9-86vm-4v8m; nothing at run time uses
 * them. The build stages and the worker's media stage keep corepack for pnpm.
 */
const NO_NPM = [
  "RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack",
  '&& for c in npm npx corepack; do if command -v "$c"; then echo "refusing to build: $c is still reachable" >&2;',
  "exit 1; fi; done && test ! -e /usr/local/lib/node_modules",
].join(" ");

const raw = (file: string): string => readFileSync(join(REPO_ROOT, file), "utf8");

/**
 * Each instruction on one line, as Docker reads the file: comment and blank
 * lines go first, also inside a continued instruction, and only then are the
 * lines that end in a backslash joined, so a comment never continues.
 */
function instructions(file: string): string[] {
  return raw(file)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
    .join("\n")
    .replace(/\\[ \t]*\n/g, " ")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "));
}

const keyword = (line: string): string => (line.split(" ")[0] ?? "").toUpperCase();
const ofKind = (lines: string[], kind: string): string[] => lines.filter((l) => keyword(l) === kind);

/** The instructions from the last `FROM` on: the stage that becomes the image. */
function finalStage(file: string): string[] {
  const all = instructions(file);
  const last = all.map(keyword).lastIndexOf("FROM");
  return all.slice(last);
}

/** The names an `ENV` instruction sets: the legacy `name value` form if its first word has no `=`. */
function envNames(line: string): string[] {
  const rest = line.slice("ENV ".length);
  const first = rest.split(" ")[0] ?? "";
  if (!first.includes("=")) return [first];
  return [...rest.matchAll(/(?:^|\s)([^\s=]+)=/g)].map((m) => m[1] ?? "");
}

describe.each(DOCKERFILES)("%s", (file) => {
  it("starts with check=error=true and has no syntax or escape directive", () => {
    expect(raw(file).split(/\r?\n/)[0]).toBe("# check=error=true");
    expect(/^\s*#\s*syntax\s*=/im.test(raw(file))).toBe(false);
    expect(/^\s*#\s*escape\s*=/im.test(raw(file))).toBe(false);
  });

  it("pins every outside image, in FROM, COPY --from and a mount's from=, by tag and index digest", () => {
    const stages: string[] = [];
    for (const line of instructions(file)) {
      if (keyword(line) === "FROM") {
        const match = /^FROM (\S+)(?: AS (\S+))?$/i.exec(line);
        const image = match?.[1] ?? "";
        const ok = stages.includes(image) || PINNED.test(image);
        expect(`${line}: ${ok}`).toBe(`${line}: true`);
        if (match?.[2] !== undefined) stages.push(match[2]);
        continue;
      }
      for (const [, image = ""] of line.matchAll(/(?:^|[\s,])(?:--)?from=([^\s,]+)/gi)) {
        const ok = stages.includes(image) || PINNED.test(image);
        expect(`${line}: ${ok}`).toBe(`${line}: true`);
      }
    }
  });

  it("takes no ARG, ADD, ONBUILD, HEALTHCHECK or here-document, and gives no file another owner or mode", () => {
    const all = instructions(file);
    for (const kind of ["ARG", "ADD", "ONBUILD", "HEALTHCHECK"]) expect(ofKind(all, kind)).toEqual([]);
    expect(all.filter((l) => l.includes("<<"))).toEqual([]);
    expect(all.filter((l) => /--ch(?:own|mod)\b/.test(l))).toEqual([]);
    expect(ofKind(all, "RUN").filter((l) => /\bch(?:own|mod)\b/.test(l))).toEqual([]);
  });

  it("names no proxy in any instruction, and sets no secret, banned name or setting in ENV", () => {
    expect(instructions(file).filter((l) => /proxy/i.test(l))).toEqual([]);
    for (const name of ofKind(instructions(file), "ENV").flatMap(envNames)) {
      const banned = BANNED_ENV.test(name) || SETTINGS.includes(name);
      expect(`${name}: ${banned}`).toBe(`${name}: false`);
    }
  });

  it("runs the image's own stage as a numeric, non-root user and group", () => {
    expect(ofKind(finalStage(file), "USER").at(-1)).toMatch(/^USER [1-9]\d*:[1-9]\d*$/);
  });

  it("removes npm, npx and corepack first in the image's own stage, as root, and nothing puts one back", () => {
    const last = finalStage(file);
    expect(last[1]).toBe(NO_NPM);
    expect(instructions(file).filter((l) => l === NO_NPM)).toHaveLength(1);
    // The file's one USER comes after the removal, so no stage below it changed the user.
    expect(ofKind(instructions(file), "USER")).toEqual(["USER 1000:1000"]);
    expect(last.slice(2).filter((l) => /\b(?:npm|npx|corepack)\b|\/usr\/local\/lib\b/i.test(l))).toEqual([]);
  });

  it("has its own ignore file, which leaves secrets, dependencies and outputs out", () => {
    const ignores = raw(`${file}.dockerignore`)
      .split(/\r?\n/)
      .map((line) => line.trim());
    for (const pattern of REQUIRED_IGNORES) {
      expect(`${pattern}: ${ignores.includes(pattern)}`).toBe(`${pattern}: true`);
    }
    expect(ignores.filter((line) => line.startsWith("!"))).toEqual([]);
  });
});

/** A step of an image's job: its scalar fields, its `with:` and its `run:` text. */
interface Step {
  readonly fields: Map<string, string>;
  readonly with: Map<string, string>;
}

interface Job {
  readonly keys: Map<string, string>;
  readonly permissions: Map<string, string>;
  readonly env: Map<string, string>;
  readonly steps: Step[];
  /** Lines the reader does not know: any of them fails the guard. */
  readonly unknown: string[];
  readonly first: number;
  /** The line after the job's last. */
  last: number;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
const STEP_KEYS = ["name", "id", "uses", "with", "run", "if", "timeout-minutes"];
const BLOCK = /^[|>]-?$/;

/**
 * Reads one job of the workflow in the plain block style it is written in, and
 * nothing more: a flow mapping, an anchor, a quoted key, a duplicate key or a
 * key it does not know lands in `unknown`, so an unusual shape fails rather
 * than slipping past.
 */
function readJob(ci: string, name: string): Job {
  const lines = ci.split(/\r?\n/);
  const first = lines.indexOf(`  ${name}:`);
  const job: Job = {
    keys: new Map(),
    permissions: new Map(),
    env: new Map(),
    steps: [],
    unknown: first < 0 ? [`no job ${name}`] : [],
    first,
    last: lines.length,
  };
  let section = "";
  let step: Step | undefined;
  let inWith = false;
  let scalar: { readonly key: string; readonly folded: boolean; readonly text: string[] } | undefined;
  const put = (map: Map<string, string>, key: string, value: string, line: string): void => {
    if (map.has(key)) job.unknown.push(line);
    map.set(key, value);
  };
  const close = (): void => {
    if (scalar === undefined || step === undefined) return;
    const text = scalar.folded ? scalar.text.map((l) => l.trim()).join(" ") : scalar.text.join("\n");
    put(step.fields, scalar.key, text.trim(), scalar.key);
    scalar = undefined;
  };
  for (let i = first + 1; first >= 0 && i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const indent = indentOf(line);
    const text = line.trim();
    if (scalar !== undefined && (text === "" || indent >= 10)) {
      scalar.text.push(line.slice(10));
      continue;
    }
    close();
    if (text === "" || text.startsWith("#")) continue;
    if (indent <= 2) {
      job.last = i;
      break;
    }
    const isItem = indent === 6 && section === "steps" && text.startsWith("- ");
    const body = isItem ? text.slice(2) : text;
    const pair = /^([a-z][\w-]*): ?(.*)$/i.exec(body);
    const key = pair?.[1] ?? "";
    const value = pair?.[2] ?? "";
    if (pair === null) {
      job.unknown.push(line);
    } else if (indent === 4) {
      put(job.keys, key, value, line);
      section = value === "" ? key : "";
      if (section !== "" && !["permissions", "env", "steps"].includes(section)) job.unknown.push(line);
    } else if (indent === 6 && (section === "permissions" || section === "env") && value !== "") {
      put(section === "env" ? job.env : job.permissions, key, value, line);
    } else if (isItem || (indent === 8 && step !== undefined)) {
      if (isItem) {
        step = { fields: new Map(), with: new Map() };
        job.steps.push(step);
      }
      const current = job.steps.at(-1);
      inWith = key === "with" && value === "";
      if (current === undefined || !STEP_KEYS.includes(key)) job.unknown.push(line);
      else if (BLOCK.test(value)) scalar = { key, folded: value.startsWith(">"), text: [] };
      else put(current.fields, key, value, line);
    } else if (indent === 10 && inWith && step !== undefined && value !== "") {
      put(step.with, key, value, line);
    } else {
      job.unknown.push(line);
    }
  }
  close();
  return job;
}

/** A `run:` text's commands, one per line, with continued lines joined and spaces collapsed. */
const commands = (run: string): string[] =>
  run
    .replace(/\\[ \t]*\n/g, " ")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "));

/** The only Docker commands the job may run; the build is held word for word below. */
const DOCKER_COMMANDS = ["run", "exec", "logs", "rm", "image inspect", "buildx build"];
/** A stand-in job's commands besides: its networks, read as two words like `image` and `buildx` (ADR-0178). */
const STAND_IN_COMMANDS = [...DOCKER_COMMANDS, "network create", "network connect", "network rm", "stop", "start"];
/** The image jobs' commands besides: saving the image tested, for the scanners (ADR-0180). Not a stand-in job's. */
const IMAGE_COMMANDS = [...DOCKER_COMMANDS, "image save"];
/** Each scanner by tag and index digest, from Anchore's registry (ADR-0180 Decision 1). */
const SCANNERS = {
  SYFT_PIN: /^ghcr\.io\/anchore\/syft:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
  GRYPE_PIN: /^ghcr\.io\/anchore\/grype:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
};
/** The only settings a scanner run is given, each by `-e`; it writes to its own `/work`, and Syft to `/sbom`. */
const SCANNER_ENV = [
  "SYFT_CHECK_FOR_APP_UPDATE",
  "GRYPE_CHECK_FOR_APP_UPDATE",
  "GRYPE_DB_AUTO_UPDATE",
  "GRYPE_DB_CACHE_DIR",
  "TMPDIR",
  "XDG_CACHE_HOME",
];
/** What would widen a scanner run, reach the host or a registry, or turn a database check off. */
const SCANNER_BANNED = new RegExp(
  [
    "--privileged|docker\\.sock|--(?:network|net)[= ]host|--cap-add|--entrypoint|--env\\b|--platform|--mount",
    "--volumes-from|--device|--pid|--ipc|--userns|unconfined|registry:|docker:|oci-",
    "INSECURE|VALIDATE|UPDATE_URL|CA_CERT|MAX_ALLOWED",
  ].join("|"),
);
/** Every scanner run's flags, `--network none` aside, and its user: the runner's own. */
const CONFINED = "--rm --read-only --cap-drop ALL --security-opt no-new-privileges";
const SCANNER_USER = '--user "$(id -u):$(id -g)"';
/** The one level a fixable finding fails the scan at (ADR-0180 Decision 5). */
const FAIL_ON = "critical";
const BUILD = new RegExp(
  [
    "^docker buildx build --provenance=false --load --platform linux/amd64 -f (\\S+)(?: --target ([\\w-]+))?",
    ' --label "org\\.opencontainers\\.image\\.revision=\\$REVISION" --tag [\\w.-]+:ci \\.$',
  ].join(""),
);
/** Anything that would push, log in, pass a secret or argument, cache, schedule or proxy, anywhere in the file. */
const BANNED_WORKFLOW = new RegExp(
  [
    "--push\\b|push\\s*=\\s*true|type\\s*=\\s*registry|--secret\\b|--cache-(?:to|from)\\b|--build-arg\\b|--output\\b",
    "\\b(?:skopeo|crane|oras|regctl)\\b|secrets\\s*[.[]|github\\.token|GITHUB_TOKEN|\\bschedule\\b|\\bcron\\b|_proxy",
  ].join("|"),
  "i",
);

/**
 * Each image's job, what it builds in order (the Dockerfile and a `--target`,
 * empty for the last stage) and its steps run whatever happened before them.
 */
const IMAGE_JOBS = [
  {
    name: "web-image",
    tag: "vtavision-web:ci",
    builds: [["apps/web/Dockerfile", ""]],
    guarded: [["Stop the server", "always()"]],
  },
  {
    name: "worker-image",
    tag: "vtavision-worker:ci",
    builds: [
      ["apps/worker/Dockerfile", "media-test"],
      ["apps/worker/Dockerfile", "bundle"],
      ["apps/worker/Dockerfile", ""],
    ],
    guarded: [],
  },
  {
    name: "migrate-image",
    tag: "vtavision-migrate:ci",
    builds: [["packages/database/Dockerfile", ""]],
    guarded: [],
  },
  {
    name: "ops-image",
    tag: "vtavision-ops:ci",
    builds: [["apps/ops/Dockerfile", ""]],
    guarded: [],
  },
  {
    name: "checks-image",
    tag: "vtavision-checks:ci",
    builds: [["apps/ops/checks.Dockerfile", ""]],
    guarded: [],
  },
  {
    name: "clamav-image",
    tag: "vtavision-clamav:ci",
    builds: [[CLAMAV_DOCKERFILE, ""]],
    guarded: [["Stop clamd", "always()"]],
  },
];

/**
 * The three steps that scan an image job's image, as `[name, timeout, run]`, word for word (ADR-0180): its SBOM
 * from the image the job tested, with no network; Grype's database, the one run with a network; and the scan,
 * which lists every match and fails only on a fixable one at `FAIL_ON`, with Grype's code 2.
 */
function scanSteps(tag: string): string[][] {
  const lines = (...text: string[]): string => text.join("\n");
  const isolated = "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \\";
  const offline = "-e GRYPE_CHECK_FOR_APP_UPDATE=false -e GRYPE_DB_AUTO_UPDATE=false \\";
  const work = "-e GRYPE_DB_CACHE_DIR=/work/db -e TMPDIR=/work -e XDG_CACHE_HOME=/work \\";
  return [
    [
      "Write the image's SBOM",
      "5",
      lines(
        'dir="$RUNNER_TEMP/scan"',
        'mkdir -p "$dir/image" "$dir/sbom" "$dir/syft" "$dir/grype"',
        `docker image save -o "$dir/image/image.tar" ${tag}`,
        isolated,
        `  ${SCANNER_USER} -e SYFT_CHECK_FOR_APP_UPDATE=false -e TMPDIR=/work -e XDG_CACHE_HOME=/work \\`,
        '  -v "$dir/image:/image:ro" -v "$dir/sbom:/sbom" -v "$dir/syft:/work" \\',
        '  "$SYFT_PIN" docker-archive:/image/image.tar \\',
        "  -o syft-json=/sbom/image.syft.json -o cyclonedx-json@1.6=/sbom/image.cdx.json",
        'rm "$dir/image/image.tar"',
        `jq -e '.specVersion == "1.6"' "$dir/sbom/image.cdx.json"`,
        `jq -r '"\\(.artifacts | length) packages"' "$dir/sbom/image.syft.json"`,
        'sha256sum "$dir/sbom/image.cdx.json"',
        'df -h "$RUNNER_TEMP"',
      ),
    ],
    [
      "Fetch the vulnerability database",
      "8",
      lines(
        'dir="$RUNNER_TEMP/scan"',
        `docker run ${CONFINED} \\`,
        `  ${SCANNER_USER} -e GRYPE_CHECK_FOR_APP_UPDATE=false \\`,
        `  ${work}`,
        '  -v "$dir/grype:/work" "$GRYPE_PIN" db update',
        isolated,
        `  ${SCANNER_USER} ${offline}`,
        `  ${work}`,
        '  -v "$dir/grype:/work" "$GRYPE_PIN" db status',
      ),
    ],
    [
      "Scan the SBOM",
      "3",
      lines(
        'dir="$RUNNER_TEMP/scan"',
        "grype() {",
        `  ${isolated}`,
        `    ${SCANNER_USER} ${offline}`,
        `    ${work}`,
        '    -v "$dir/grype:/work" -v "$dir/sbom:/sbom:ro" \\',
        '    -v "$GITHUB_WORKSPACE/.github/scan/grype.yaml:/cfg/grype.yaml:ro" \\',
        '    "$GRYPE_PIN" sbom:/sbom/image.syft.json -c /cfg/grype.yaml "$@"',
        "}",
        "if ! grype --show-suppressed -o table; then",
        '  echo "Grype itself failed listing every match: not a finding." >&2',
        "  exit 1",
        "fi",
        "set +e",
        `grype --only-fixed --fail-on ${FAIL_ON} -o table`,
        "code=$?",
        "set -e",
        'if [ "$code" -eq 2 ]; then',
        `  echo "A fixable ${FAIL_ON} finding: fix it, or accept it in .github/scan/grype.yaml and TODO.md." >&2`,
        'elif [ "$code" -ne 0 ]; then',
        '  echo "Grype itself failed with code $code: not a finding." >&2',
        "fi",
        'exit "$code"',
      ),
    ],
  ];
}

/**
 * One accepted finding, line for line: its id, the TODO.md item it is held in, and its package and version. An
 * `npm` package the lockfile does not hold is the base image's own npm or corepack, and names its location too.
 */
const ACCEPTED = [
  /^ {2}- vulnerability: (CVE-\d{4}-\d{4,}|GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})$/,
  /^ {4}reason: "(.*TODO\.md.*)"$/,
  /^ {4}package:$/,
  /^ {6}name: ([\w@./+-]+)$/,
  /^ {6}version: ([\w.:~+-]+)$/,
  /^ {6}type: (deb|npm|binary)$/,
];
/** The base image's global npm folder, which no app package uses: the apps live under `/app` (ADR-0180 Decision 6). */
const BASE_NPM = /^ {6}location: "(\/usr\/local\/lib\/node_modules\/(?:[\w@+-][\w@.*+-]*\/)*[\w@.*+-]+)"$/;

/** The one condition the production-mode job keeps the browser's report on (RD-11b). */
const BROWSER_FAILED = "failure() && steps.browser.outcome == 'failure'";

/** The check image's one run in a stand-in job (PT-11a6): in the foreground, each stream to a file of its own. */
const CHECKS_REST = '> "$dir/checks.out" 2> "$dir/checks.err"';
/** Its expected table (F1), and two values neither stream may hold: the token's prefix and the stand-in's email. */
const TABLE = "tests/production/check-image-outcomes.txt";
const TOKEN_PREFIX = "rd11-fake-";
const EMAIL = "vtv-web-run@rd11.test";

/**
 * The migration image's only runs in a stand-in job, each in the foreground with its log to a file: by default twice,
 * then its status (PT-8d, ADR-0192 Decision 6); since PT-11b2 its own connection's TLS read through Prisma's CLI, and
 * once against the server of an unrelated authority (S7). Each is spelled whole, redirect included.
 */
const MIGRATE_RESTS = [
  '> "$dir/migrate.log" 2>&1',
  '> "$dir/migrate-again.log" 2>&1',
  'migrate status --schema /app/prisma/schema.prisma > "$dir/migrate-status.log" 2>&1',
  'db execute --file /run/rd11/own.sql --schema /app/prisma/schema.prisma > "$dir/migrate-tls.log" 2>&1',
  '> "$dir/migrate-other.log" 2>&1',
];
/** This run's authority, read-only, by the one name the three images' addresses give Prisma (PT-11b2). */
const AUTHORITY = '-v "$dir/ca.pem:/run/rd11/ca.pem:ro"';
/** The database's two servers: TLS alone over TCP, by their leaf and file, each connection logged (PT-11b2, C-11). */
const PG_TLS = [
  "-c ssl=on -c ssl_cert_file=/run/rd11/tls/cert.pem -c ssl_key_file=/run/rd11/tls/key.pem",
  "-c hba_file=/run/rd11/tls/pg_hba.conf -c log_connections=on",
].join(" ");
/** production-mode's two steps over TLS (PT-11b2): each role's connections, then the unrelated authority's runs. */
const TLS_STEPS = ["Read each role's connections over TLS", "Refuse a server of an unrelated authority"];
/** The ops image's one run in a stand-in job (PT-11b2, S7): its arguments, each stream to a file of its own. */
const OPS_REST = [
  "--organization org_rd11 --plan premium --starts 2026-11-01T00:00:00+09:00 --contract RD11-S7 --operator ci",
  '--reason S7 > "$dir/ops-other.out" 2> "$dir/ops-other.err"',
].join(" ");

/**
 * Each job that runs an image against stand-ins (ADR-0178, amending ADR-0175
 * Decision 1): what it builds, the actions it uses in order, its steps run
 * whatever happened before them, and each container and network word for word.
 */
const STAND_IN_JOBS = [
  {
    name: "production-mode",
    builds: [
      ["apps/web/Dockerfile", ""],
      ["packages/database/Dockerfile", ""],
      ["apps/ops/Dockerfile", ""],
      // Our ClamAV image, as the clamav-image job builds it: the web app scans through it (PT-10a9, C-13).
      [CLAMAV_DOCKERFILE, ""],
      // The check image, as the checks-image job builds it: it runs once against the stand-ins (PT-11a6, C-6).
      ["apps/ops/checks.Dockerfile", ""],
    ],
    actions: ["actions/checkout@v4", "pnpm/action-setup@v4", "actions/setup-node@v4", "actions/upload-artifact@v4"],
    guarded: [
      ["Keep the browser's report of a failed run", BROWSER_FAILED],
      ["Stop the stand-ins", "always()"],
    ],
    // The browser's report alone, kept a week, and only when the browser's own step failed (RD-11b).
    kept: [
      ["name", "production-mode-report"],
      ["path", "playwright-report/"],
      ["retention-days", "7"],
    ],
    // Our clamd's outage (PT-11b7), then the database's (RD-11b): the two containers ever stopped or started again.
    outage: ["docker stop clamd", "docker start clamd", "docker stop db", "docker start db"],
    runs: [
      [
        "docker run -d --name db --network rd11-edge -p 127.0.0.1:5432:5432 -v \"$dir/db:/run/rd11/tls:ro\"",
        `--env-file "$dir/pg.env" "$PG_IMAGE" ${PG_TLS}`,
      ],
      // The same server by the same name on a network of its own, by the unrelated authority's leaf (PT-11b2, S7).
      [
        "docker run -d --name other-db --network rd11-other --network-alias db.rd11.test",
        `-v "$dir/other-db:/run/rd11/tls:ro" --env-file "$dir/pg.env" "$PG_IMAGE" ${PG_TLS}`,
      ],
      [
        "docker run -d",
        '--name gcs --network rd11-edge -p 127.0.0.1:4480:8000 -v "$dir/gcs:/run/rd11/tls:ro" -e FAKE_GCS_SCHEME=both',
        "-e FAKE_GCS_PORT=443 -e FAKE_GCS_PORT_HTTP=8000 -e FAKE_GCS_BACKEND=memory -e FAKE_GCS_LOG_LEVEL=warn",
        "-e FAKE_GCS_CERT_LOCATION=/run/rd11/tls/cert.pem -e FAKE_GCS_EXTERNAL_URL=https://storage.googleapis.com",
        '-e FAKE_GCS_PRIVATE_KEY_LOCATION=/run/rd11/tls/key.pem "$GCS_IMAGE"',
      ],
      [
        "docker run -d",
        '--name mailpit --network rd11-edge -p 127.0.0.1:8025:8025 -v "$dir/mail:/run/rd11/tls:ro"',
        "-e MP_SMTP_TLS_CERT=/run/rd11/tls/cert.pem -e MP_SMTP_TLS_KEY=/run/rd11/tls/key.pem",
        "-e MP_SMTP_REQUIRE_STARTTLS=true -e MP_SMTP_AUTH_ACCEPT_ANY=true",
        '-e MP_DISABLE_VERSION_CHECK=true "$MAILPIT_IMAGE"',
      ],
      [
        "docker run -d",
        "--name metadata --network rd11-int --ip 172.30.11.11 --network-alias metadata.google.internal",
        '--user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges --env-file "$dir/metadata.env"',
        '-v "$GITHUB_WORKSPACE/tests/production:/srv/rd11:ro" "$NODE_IMAGE" node /srv/rd11/metadata-server.mjs',
      ],
      ...MIGRATE_RESTS.slice(0, 3).map((rest) => [
        "docker run --name migrate --network rd11-int --read-only --cap-drop ALL --security-opt no-new-privileges",
        `--env-file "$dir/migrate.env" ${AUTHORITY} vtavision-migrate:ci ${rest}`,
      ]),
      [
        "docker run -d --name web --network rd11-int --read-only --cap-drop ALL --security-opt no-new-privileges",
        '--env-file "$dir/web.env" -v "$dir/ca.pem:/run/rd11/ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/run/rd11/ca.pem',
        "vtavision-web:ci",
      ],
      [
        "docker run -d",
        "--name front --network rd11-edge -p 127.0.0.1:8443:8443 --user 1000:1000 --read-only --cap-drop ALL",
        '--security-opt no-new-privileges -v "$dir/app:/run/rd11/tls:ro"',
        '-v "$GITHUB_WORKSPACE/tests/production:/srv/rd11:ro" "$NODE_IMAGE" node /srv/rd11/tls-front.mjs',
      ],
      // Our clamd in the web container's network namespace, with the clamav-image job's flags (PT-10a9, C-13).
      [
        "docker run -d --name clamd --network container:web --read-only --tmpfs /tmp --cap-drop ALL",
        "--security-opt no-new-privileges vtavision-clamav:ci",
      ],
      // The check image once, in the foreground, as at G1 (PT-11a6, C-6): the web app's flags and /tmp of its own.
      [
        "docker run --name checks --network rd11-int --read-only --tmpfs /tmp --cap-drop ALL",
        "--security-opt no-new-privileges -e FIRST_DEPLOYMENT_CHECK_TARGET=google",
        '-e "GOOGLE_CLOUD_STORAGE_BUCKET=$BUCKET" -e CLOUD_RUN_JOB=vtv-checks-job -e CLOUD_RUN_EXECUTION=rd11-checks',
        '-v "$dir/ca.pem:/run/rd11/ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/run/rd11/ca.pem vtavision-checks:ci',
        CHECKS_REST,
      ],
      // The migration image reads its own connection's row of pg_stat_ssl (PT-11b2, C-11).
      [
        "docker run --name migrate --network rd11-int --read-only --cap-drop ALL --security-opt no-new-privileges",
        `--env-file "$dir/migrate.env" ${AUTHORITY}`,
        '-v "$GITHUB_WORKSPACE/tests/production/own-connection-tls.sql:/run/rd11/own.sql:ro" vtavision-migrate:ci',
        MIGRATE_RESTS[3],
      ],
      // Then each image once against the server of the unrelated authority, by the web app's flags (PT-11b2, S7).
      [
        "docker run --name migrate --network rd11-other --read-only --cap-drop ALL --security-opt no-new-privileges",
        `--env-file "$dir/migrate.env" ${AUTHORITY} vtavision-migrate:ci`,
        MIGRATE_RESTS[4],
      ],
      [
        "docker run --name ops --network rd11-other --read-only --cap-drop ALL --security-opt no-new-privileges",
        `--env-file "$dir/ops.env" ${AUTHORITY} vtavision-ops:ci`,
        OPS_REST,
      ],
      [
        "docker run -d --name other-web --network rd11-other --read-only --cap-drop ALL",
        `--security-opt no-new-privileges --env-file "$dir/web.env" ${AUTHORITY}`,
        "-e NODE_EXTRA_CA_CERTS=/run/rd11/ca.pem vtavision-web:ci",
      ],
    ].map((words) => words.join(" ")),
    networks: [
      "create --internal --subnet 172.30.11.0/24 rd11-int",
      "create rd11-edge",
      "create --internal rd11-other",
      "connect --ip 172.30.11.12 --alias db.rd11.test rd11-int db",
      "connect --ip 172.30.11.10 --alias storage.googleapis.com rd11-int gcs",
      "connect --ip 172.30.11.14 --alias mail.rd11.test rd11-int mailpit",
      "connect --ip 172.30.11.15 rd11-int front",
      "rm rd11-int rd11-edge rd11-other || true",
    ].map((words) => `docker network ${words}`),
  },
];
/** What would widen trust, turn a check off, point the store elsewhere or reach the host, anywhere in such a job. */
const BANNED_STAND_IN = new RegExp(
  [
    "NODE_TLS_REJECT_UNAUTHORIZED|NODE_OPTIONS|SSL_CERT_|GOOGLE_CLOUD_STORAGE_ENDPOINT|--insecure|\\s-k\\b",
    "--no-check-certificate|rejectUnauthorized|createRequire",
    "--privileged|docker\\.sock|--(?:network|net)[= ]host|--cap-add|--entrypoint|services:",
  ].join("|"),
);
/** The one value a tool job's dummy token may hold: not shaped like a token, and it reaches nothing (ADR-0212). */
const DUMMY_TOKEN = "offline-plan-not-a-token";
/** A tool run's subcommands of OpenTofu: none applies, imports, reads state or logs in (ADR-0212 Decision 5). */
const TOFU_COMMANDS = ["version", "fmt", "validate", "plan", "show", "providers", "init"];
/** What would aim a plan, change a provider's source or reach a backend, an input or a cloud identity. */
const BANNED_TOOL = new RegExp(
  [
    "-target\\b|-replace\\b|-destroy\\b|-backend-config|-backend=true|-upgrade\\b|-plugin-dir|-reconfigure",
    "-migrate-state|TF_VAR_|TF_CLI_CONFIG|TF_PLUGIN|id-token|google-github-actions|CLOUDSDK_|credentials",
  ].join("|"),
  "i",
);
/** A call of OpenTofu in a tool job's step, and its subcommand. */
const TOFU_RUN = /(?:^|[\s;(])(?:tofu|"\$RUNNER_TEMP\/tofu\/tofu"|\/tofu\/tofu)(?: -chdir=\S+)? ([a-z-]+)/g;
/** A step's `run:` text, line by line. */
const joined = (...text: string[]): string => text.join("\n");

/**
 * Each job that runs pinned tools and builds no image (PT-10a1, ADR-0212): its env, and its steps word for word.
 * Every `docker run` is offline, confined and the runner's user; only the tool's download and the provider's init,
 * on the runner, reach the network.
 */
const TOOL_JOBS = [
  {
    name: "infrastructure",
    // The job limit is the owner's answer to PT-10 Q1; the step limits sit inside it (ADR-0212 Decision 7).
    timeout: "20",
    env: ["TOFU_VERSION", "TOFU_SHA256", "NODE_IMAGE"],
    steps: [
      [
        "Fetch OpenTofu",
        "3",
        joined(
          'dir="$RUNNER_TEMP/tofu"',
          'mkdir -p "$dir"',
          "curl -fsSL --proto '=https' -o \"$dir/tofu.zip\" \\",
          '  "https://github.com/opentofu/opentofu/releases/download/' +
            'v$TOFU_VERSION/tofu_${TOFU_VERSION}_linux_amd64.zip"',
          "printf '%s  %s\\n' \"$TOFU_SHA256\" \"$dir/tofu.zip\" | sha256sum -c -",
          'unzip -q -d "$dir" "$dir/tofu.zip" tofu',
          'rm "$dir/tofu.zip"',
        ),
      ],
      [
        "Check the code before the provider is fetched",
        "3",
        joined(
          `docker run ${CONFINED.replace("--rm", "--rm --network none")} \\`,
          `  ${SCANNER_USER} -v "$GITHUB_WORKSPACE:/repo:ro" -w /repo \\`,
          '  "$NODE_IMAGE" node infra/policy/preflight.ts .',
        ),
      ],
      [
        "Fetch the provider",
        "5",
        joined(
          'root="$RUNNER_TEMP/root"',
          'cp -R infra/tofu "$root"',
          '"$RUNNER_TEMP/tofu/tofu" -chdir="$root" init -backend=false -input=false -lockfile=readonly',
          'cmp "$root/.terraform.lock.hcl" infra/tofu/.terraform.lock.hcl',
        ),
      ],
      [
        "Check the code offline",
        "5",
        joined(
          'root="$RUNNER_TEMP/root"',
          'mkdir "$root/tmp"',
          "tofu() {",
          `  docker run ${CONFINED.replace("--rm", "--rm --network none")} \\`,
          `    ${SCANNER_USER} -e TMPDIR=/work/tmp -e GOOGLE_OAUTH_ACCESS_TOKEN=${DUMMY_TOKEN} \\`,
          '    -v "$RUNNER_TEMP/tofu:/tofu:ro" -v "$root:/work" -w /work "$NODE_IMAGE" /tofu/tofu "$@"',
          "}",
          'test "$(tofu version -json | jq -r .terraform_version)" = "$TOFU_VERSION"',
          "tofu fmt -check -recursive -diff",
          "tofu validate",
          "tofu plan -refresh=false -lock=false -input=false -var-file=ci-fixture.tfvars -out=ci.tfplan",
          'tofu show -json ci.tfplan > "$RUNNER_TEMP/plan.json"',
          'tofu providers schema -json > "$RUNNER_TEMP/schema.json"',
          `jq -e '.terraform_version == env.TOFU_VERSION' "$RUNNER_TEMP/plan.json"`,
          `jq -e '.variables.workloads.value == true' "$RUNNER_TEMP/plan.json"`,
          `jq -r '.resource_changes[] | "\\(.change.actions | join(",")) \\(.address)"' "$RUNNER_TEMP/plan.json"`,
          `jq -e '.provider_schemas | keys == ["registry.opentofu.org/hashicorp/google"]' "$RUNNER_TEMP/schema.json"`,
          `printf 'workloads = false\\n' > "$root/workloads-off.tfvars"`,
          "tofu plan -refresh=false -lock=false -input=false -var-file=ci-fixture.tfvars \\",
          "  -var-file=workloads-off.tfvars -out=off.tfplan",
          'tofu show -json off.tfplan > "$RUNNER_TEMP/plan-off.json"',
          `jq -e '.variables.workloads.value == false' "$RUNNER_TEMP/plan-off.json"`,
          'mkdir "$RUNNER_TEMP/negative"',
          "for fragment in tests/infra/negative/*.tf.fragment; do",
          '  cp "$fragment" "$root/negative.tf"',
          "  tofu plan -refresh=false -lock=false -input=false -var-file=ci-fixture.tfvars -out=negative.tfplan",
          '  tofu show -json negative.tfplan > "$RUNNER_TEMP/negative/$(basename "$fragment" .tf.fragment).json"',
          '  rm "$root/negative.tf"',
          "done",
        ),
      ],
      [
        // The policy engine (PT-10a2, ADR-0214): the plan passes, and each negative fragment's plan is refused by
        // exactly the rule its first line names. Since PT-10a3 each run also reads the provider's schema, for P7.
        // Since PT-10a12 the plan with workloads off must pass as well (ADR-0220). The step limit is the CTO's.
        "Check the policies",
        "3",
        joined(
          "check() {",
          `  docker run ${CONFINED.replace("--rm", "--rm --network none")} \\`,
          `    ${SCANNER_USER} -v "$GITHUB_WORKSPACE:/repo:ro" -v "$RUNNER_TEMP/plan.json:/plan.json:ro" \\`,
          '    -v "$RUNNER_TEMP/plan-off.json:/plan-off.json:ro" -v "$RUNNER_TEMP/schema.json:/schema.json:ro" \\',
          '    -v "$RUNNER_TEMP/negative:/negative:ro" -w /repo \\',
          '    "$NODE_IMAGE" node infra/policy/check-plan.ts "$1" /schema.json',
          "}",
          "check /plan.json",
          "check /plan-off.json",
          "for fragment in tests/infra/negative/*.tf.fragment; do",
          '  name="$(basename "$fragment" .tf.fragment)"',
          `  rule="$(sed -n '1s/^# Refused by \\(P[0-9]*\\)\\.$/\\1/p' "$fragment")"`,
          '  test -n "$rule"',
          "  status=0",
          '  check "/negative/$name.json" > "$RUNNER_TEMP/negative/$name.txt" 2>&1 || status=$?',
          '  cat "$RUNNER_TEMP/negative/$name.txt"',
          '  test "$status" = 1',
          `  test "$(sed -n 's/^Refused: \\(P[0-9]*\\) .*/\\1/p' "$RUNNER_TEMP/negative/$name.txt" | sort -u)" ` +
            '= "$rule"',
          "done",
        ),
      ],
    ],
  },
];
/** `-k` alone or among other one-letter flags, in a command that asks over the network. */
const INSECURE_FLAG = /(?:^|\s)-[A-Za-z]*k[A-Za-z]*(?=\s|$)/;
/**
 * The only places such a job names Google's store: its leaf, its alias inside the job's network, its lookup in web, and
 * the emulator's external URL (PT-11a6, C-6).
 */
const GOOGLE_NAMED = [
  "gcs:storage.googleapis.com",
  "FAKE_GCS_EXTERNAL_URL=https://storage.googleapis.com",
  "--alias storage.googleapis.com",
  "docker exec web getent hosts storage.googleapis.com",
];
/**
 * A stand-in run's options that take a value, then those that take none; any other option is refused. `--tmpfs` is for
 * production-mode's clamd (PT-10a9) and its one check-image run (PT-11a6), each `--tmpfs /tmp`: each job's runs are
 * held word for word in its `runs`.
 */
const RUN_OPTIONS = ["--name", "--network", "-p", "-v", "-e", "--env-file", "--ip", "--network-alias", "--user"]
  .concat(["--cap-drop", "--security-opt", "--tmpfs"]);
const RUN_FLAGS = ["-d", "--read-only"];

/** What a `docker run` runs: the first word after its options, and the words after it; undefined on another option. */
function ranImage(command: string): { readonly image: string; readonly rest: string } | undefined {
  const words = command.split(" ").slice(2);
  let i = 0;
  while (words[i]?.startsWith("-") === true) {
    const word = words[i] ?? "";
    if (RUN_OPTIONS.includes(word)) i += 2;
    else if (RUN_FLAGS.includes(word)) i += 1;
    else return undefined;
  }
  return { image: words[i] ?? "", rest: words.slice(i + 1).join(" ") };
}

/** Each Docker command in a job's steps, with its sub-command: two words for `image`, `buildx` and `network`. */
function dockerCommands(job: Job): { readonly command: string; readonly sub: string }[] {
  const found: { command: string; sub: string }[] = [];
  for (const command of job.steps.flatMap((s) => commands(s.fields.get("run") ?? ""))) {
    for (const [, one = "", two = ""] of command.matchAll(/\bdocker\s+(\S+)(?:\s+(\S+))?/g)) {
      found.push({ command, sub: ["image", "buildx", "network"].includes(one) ? `${one} ${two}` : one });
    }
  }
  return found;
}

/** What a job builds, each build held to the one guarded command. */
function builds(job: Job): string[][] {
  const built: string[][] = [];
  for (const { command, sub } of dockerCommands(job)) {
    if (sub !== "buildx build") continue;
    const build = BUILD.exec(command);
    expect(`${command}: ${build !== null}`).toBe(`${command}: true`);
    if (build !== null) built.push([build[1] ?? "", build[2] ?? ""]);
  }
  return built;
}

describe("the images together", () => {
  it("ban exactly the guard's names, so the shared list changes only with this test (PT-10a5)", () => {
    expect(secrets.bannedEnv).toEqual([
      "PROXY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|_KEY$",
      "^GCS_|S3_BUCKET|^AWS_|^R2_|^AZURE_STORAGE|^FAL_KEY$|^FFPROBE_PATH$|^FX_API_",
      "^NODE_DEBUG$|^NODE_TLS_REJECT_UNAUTHORIZED$|^NODE_OPTIONS$|^NODE_EXTRA_CA_CERTS$|^OPENSSL_CONF$",
      "^NODE_USE_SYSTEM_CA$",
      "^GOOGLE_APPLICATION_CREDENTIALS$|^GCE_METADATA_HOST$|^STORAGE_EMULATOR_HOST$",
      "^PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK$",
    ]);
  });

  it("use one base digest", () => {
    const digests = new Set(
      DOCKERFILES.flatMap((file) =>
        instructions(file).flatMap((line) => [...line.matchAll(/@(sha256:[0-9a-f]{64})/g)].map((m) => m[1])),
      ),
    );
    expect([...digests]).toEqual([DIGEST]);
  });

  it("have no root .dockerignore, which a reader might edit while BuildKit reads another", () => {
    expect(existsSync(join(REPO_ROOT, ".dockerignore"))).toBe(false);
  });

  it.each(IMAGE_JOBS)("are built in the $name job, which reads, builds, runs and scans, and nothing else", (image) => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, image.name);
    expect(job.unknown).toEqual([]);
    expect(job.keys.get("runs-on")).toBe("ubuntu-24.04");
    expect(job.keys.get("timeout-minutes")).toBe("30");
    expect([...job.keys.keys()].sort()).toEqual(["env", "permissions", "runs-on", "steps", "timeout-minutes"]);
    expect([...job.permissions]).toEqual([["contents", "read"]]);
    expect([...job.env.keys()]).toEqual(["REVISION", "SYFT_PIN", "GRYPE_PIN"]);
    expect(job.env.get("REVISION")).toBe("${{ github.sha }}");
    for (const [name, pin] of Object.entries(SCANNERS)) {
      expect(`${name}: ${pin.test(job.env.get(name) ?? "")}`).toBe(`${name}: true`);
    }

    const [checkout, ...rest] = job.steps;
    expect(checkout?.fields.get("uses")).toBe("actions/checkout@v4");
    expect([...(checkout?.with ?? [])]).toEqual([["persist-credentials", "false"]]);
    expect(rest.filter((s) => s.fields.has("uses") || s.with.size > 0)).toEqual([]);
    const guarded = job.steps.filter((s) => s.fields.has("if")).map((s) => [s.fields.get("name"), s.fields.get("if")]);
    expect(guarded).toEqual(image.guarded);

    for (const { command, sub } of dockerCommands(job)) {
      expect(`${command}: ${IMAGE_COMMANDS.includes(sub)}`).toBe(`${command}: true`);
    }
    expect(builds(job)).toEqual(image.builds);

    // The scan comes after every functional step, on the image they tested: only the guarded steps follow it.
    const steps = job.steps.map((s) => [
      s.fields.get("name") ?? "",
      s.fields.get("timeout-minutes") ?? "",
      s.fields.get("run") ?? "",
    ]);
    const scan = steps.findIndex(([name]) => name === "Write the image's SBOM");
    expect(scan).toBeGreaterThan(0);
    expect(steps.slice(scan, scan + 3)).toEqual(scanSteps(image.tag));
    expect(steps.slice(scan + 3).map(([name]) => name)).toEqual(image.guarded.map(([name]) => name));
  });

  it("scan each image with one pinned Syft and Grype, and reach the network only to fetch Grype's database", () => {
    const ci = raw(WORKFLOW);
    const jobs = IMAGE_JOBS.map((image) => ({ image, job: readJob(ci, image.name) }));
    for (const name of Object.keys(SCANNERS)) {
      expect(new Set(jobs.map(({ job }) => job.env.get(name))).size).toBe(1);
    }
    for (const { image, job } of jobs) {
      const docker = dockerCommands(job);
      const scanners = docker.map(({ command }) => command).filter((c) => /"\$(?:SYFT|GRYPE)_PIN"/.test(c));
      expect(scanners).toHaveLength(4);
      for (const command of scanners) {
        const confined = command.replace(" --network none ", " ").startsWith(`docker run ${CONFINED} ${SCANNER_USER} `);
        expect(`${command}: ${confined}`).toBe(`${command}: true`);
        expect(`${command}: ${SCANNER_BANNED.test(command)}`).toBe(`${command}: false`);
        // Each setting by `-e NAME=value`, and only those listed; a temp folder and cache on the run's own /work.
        const words = command.split(" ");
        const set = words.flatMap((word, i) => (word === "-e" ? [words[i + 1] ?? ""] : []));
        const names = set.map((pair) => /^([A-Z][A-Z_]*)=\S+$/.exec(pair)?.[1] ?? pair);
        expect(names.filter((name) => !SCANNER_ENV.includes(name))).toEqual([]);
        expect(set.filter((pair) => pair === "TMPDIR=/work" || pair === "XDG_CACHE_HOME=/work")).toHaveLength(2);
        expect(command.match(/ -v "\$dir\/\w+:\/work" /g) ?? []).toHaveLength(1);
        // Every other mount is read-only, but Syft's SBOM folder, the one file it writes besides its /work.
        const mounts = [...command.matchAll(/ -v "([^"]+)"/g)].map(([, mount = ""]) => mount);
        const written = mounts.filter((mount) => !mount.endsWith(":ro") && !/^\$dir\/\w+:\/work$/.test(mount));
        expect(written).toEqual(command.includes('"$SYFT_PIN"') ? ["$dir/sbom:/sbom"] : []);
      }
      // One run alone has a network: the database's fetch, which sees Grype's own folder and nothing else.
      const online = scanners.filter((command) => !command.includes(" --network none "));
      expect(online).toHaveLength(1);
      expect(online[0]).toMatch(/ -v "\$dir\/grype:\/work" "\$GRYPE_PIN" db update$/);
      expect(online[0]?.match(/ -v /g)).toHaveLength(1);
      const saved = docker.filter(({ sub }) => sub === "image save").map(({ command }) => command);
      expect(saved).toEqual([`docker image save -o "$dir/image/image.tar" ${image.tag}`]);
    }
  });

  it("accept a finding only by id, package and version, each with its TODO.md item", () => {
    const read = raw(".github/scan/grype.yaml")
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
    const [head = "", ...entries] = read;
    expect(["ignore: []", "ignore:"]).toContain(head);
    if (head === "ignore: []") expect(entries).toEqual([]);
    else expect(entries[0]?.startsWith("  - ")).toBe(true);
    // Each entry starts at its `- vulnerability:` line: six lines, and a seventh for the base image's npm.
    const groups: string[][] = [];
    for (const line of entries) {
      if (line.startsWith("  - ")) groups.push([line]);
      else groups.at(-1)?.push(line);
    }
    const todo = raw("docs/decisions/TODO.md");
    const lock = raw("pnpm-lock.yaml").split(/\r?\n/);
    for (const group of groups) {
      const [location, ...more] = group.slice(ACCEPTED.length);
      const found = [...ACCEPTED, BASE_NPM].map((pattern, k) => pattern.exec(group[k] ?? ""));
      const valid = found.slice(0, ACCEPTED.length).every((m) => m !== null) && more.length === 0;
      const placed = location === undefined || (found[ACCEPTED.length] !== null && !location.includes(".."));
      expect(`${group.join(" | ")}: ${valid && placed}`).toBe(`${group.join(" | ")}: true`);
      const [id = "", , , name = "", version = "", type = ""] = found.map((m) => m?.[1] ?? "");
      expect(`${id} in TODO.md: ${todo.includes(id)}`).toBe(`${id} in TODO.md: true`);
      // Only an npm entry names a location. Its entry goes stale with its version: the lockfile must still hold it,
      // unless the entry is the base image's own npm or corepack, held to the base image's global folder.
      const locked = lock.includes(`  ${name}@${version}:`) || lock.includes(`  '${name}@${version}':`);
      if (type !== "npm") expect(`${id}: ${location}`).toBe(`${id}: undefined`);
      else expect(`${name}@${version}: ${locked || location !== undefined}`).toBe(`${name}@${version}: true`);
    }
  });

  it.each(STAND_IN_JOBS)("are run against stand-ins in the $name job, as built and held in", (stand) => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, stand.name);
    const text = ci.split(/\r?\n/).slice(job.first, job.last).join("\n");
    expect(job.unknown).toEqual([]);
    expect(job.keys.get("runs-on")).toBe("ubuntu-24.04");
    expect(job.keys.get("timeout-minutes")).toBe("60");
    expect([...job.keys.keys()].sort()).toEqual(["env", "permissions", "runs-on", "steps", "timeout-minutes"]);
    expect([...job.permissions]).toEqual([["contents", "read"]]);

    // The commit, and every image it runs by tag and index digest: Node.js's is the images' base, and the two
    // stand-ins the storage job runs are the very pins it runs. ClamAV is no stand-in: it is our image, built here
    // from the storage job's pin (PT-10a9; "the ClamAV image" below).
    const images = [...job.env].filter(([name]) => name !== "REVISION");
    expect(job.env.get("REVISION")).toBe("${{ github.sha }}");
    const names = ["PG_IMAGE", "GCS_IMAGE", "MAILPIT_IMAGE", "NODE_IMAGE"];
    expect(images.map(([name]) => name)).toEqual(names);
    for (const [name, image] of images) expect(`${name}: ${PINNED.test(image)}`).toBe(`${name}: true`);
    expect(job.env.get("NODE_IMAGE")).toBe(`node:22-trixie-slim@${DIGEST}`);
    expect(job.env.get("PG_IMAGE")).toMatch(/^postgres:16\.\d+-trixie@/);
    for (const name of ["GCS_IMAGE", "MAILPIT_IMAGE"]) {
      expect(ci.split(/\r?\n/).map((line) => line.trim())).toContain(`image: ${job.env.get(name)}`);
    }

    const [checkout] = job.steps;
    expect([...(checkout?.with ?? [])]).toEqual([["persist-credentials", "false"]]);
    expect(job.steps.flatMap((s) => s.fields.get("uses") ?? [])).toEqual(stand.actions);
    const guarded = job.steps.filter((s) => s.fields.has("if")).map((s) => [s.fields.get("name"), s.fields.get("if")]);
    expect(guarded).toEqual(stand.guarded);
    const bounded = (s: Step): boolean => /^[1-9]\d*$/.test(s.fields.get("timeout-minutes") ?? "");
    const unbounded = job.steps.filter((s) => s.fields.has("run") && !bounded(s));
    expect(unbounded.map((s) => s.fields.get("name"))).toEqual([]);

    const docker = dockerCommands(job);
    for (const { command, sub } of docker) {
      expect(`${command}: ${STAND_IN_COMMANDS.includes(sub)}`).toBe(`${command}: true`);
      // Into a container as it runs, never as another user or with more.
      expect(command).not.toMatch(/\bdocker exec -/);
    }
    expect(builds(job)).toEqual(stand.builds);
    // Every container is an image built here or a pinned one, and each is held word for word: the web image runs
    // as built, with the web-image job's flags, on the internal network alone, and our clamd in its network
    // namespace, with the clamav-image job's. So is each network.
    const runs = docker.filter(({ sub }) => sub === "run").map(({ command }) => command);
    for (const command of runs) {
      const ran = ranImage(command) ?? { image: "", rest: "" };
      const pinned = /^"\$([A-Z]+_IMAGE)"$/.exec(ran.image)?.[1];
      const migrate = ran.image === "vtavision-migrate:ci";
      const checks = ran.image === "vtavision-checks:ci";
      const ops = ran.image === "vtavision-ops:ci";
      const built = ran.image === "vtavision-web:ci" || ran.image === "vtavision-clamav:ci";
      const image = built || migrate || checks || ops || (pinned !== undefined && job.env.has(pinned));
      // The migration, check and ops images alone run in the foreground, each rest spelled whole; the rest detached.
      const detached = command.startsWith("docker run -d ");
      const node = pinned === "NODE_IMAGE" && /^node \/srv\/rd11\/[\w-]+\.mjs$/.test(ran.rest);
      // PostgreSQL with its TLS settings alone (PT-11b2).
      const server = pinned === "PG_IMAGE" && ran.rest === PG_TLS;
      const spelled = migrate ? MIGRATE_RESTS.includes(ran.rest) : ran.rest === (checks ? CHECKS_REST : OPS_REST);
      const foreground = (migrate || checks || ops) && spelled;
      const rest = migrate || checks || ops ? !detached && foreground : detached && (ran.rest === "" || node || server);
      expect(`${command}: ${image && rest}`).toBe(`${command}: true`);
    }
    expect(runs).toEqual(stand.runs);
    const networks = docker.filter(({ sub }) => sub.startsWith("network ")).map(({ command }) => command);
    expect(networks).toEqual(stand.networks);
    const outage = docker.filter(({ sub }) => sub === "stop" || sub === "start").map(({ command }) => command);
    expect(outage).toEqual(stand.outage);
    const artifact = job.steps.filter((s) => s.fields.get("uses") === "actions/upload-artifact@v4");
    expect(artifact.map((s) => [s.fields.get("if"), [...s.with]])).toEqual([[BROWSER_FAILED, stand.kept]]);
    // Each Node.js stand-in runs a file of tests/production: Node.js's built-ins alone, and no timer.
    for (const command of runs.filter((c) => c.includes('"$NODE_IMAGE"'))) {
      const file = / node \/srv\/rd11\/([\w-]+\.mjs)$/.exec(command)?.[1] ?? "none";
      const there = existsSync(join(REPO_ROOT, "tests/production", file));
      expect(`${command}: ${there}`).toBe(`${command}: true`);
      const source = there ? raw(`tests/production/${file}`) : "";
      const imports = source.split("\n").filter((l) => /\bimport\b|\bfrom\b|require/.test(l) && !l.startsWith(" * "));
      expect(imports.filter((l) => !/^import (?:\w+|\{ \w+(?:, \w+)* \}) from "node:[\w/]+";$/.test(l))).toEqual([]);
      expect(source).not.toMatch(/createRequire|process\.binding|set(?:Timeout|Interval)|timers/);
    }

    expect(text.split("\n").filter((line) => BANNED_STAND_IN.test(line))).toEqual([]);
    const all = job.steps.flatMap((s) => commands(s.fields.get("run") ?? ""));
    const asking = all.filter((command) => /\b(?:curl|wget|expect)\b/.test(command));
    expect(asking.filter((command) => INSECURE_FLAG.test(command))).toEqual([]);
    const named = GOOGLE_NAMED.reduce((rest, name) => rest.split(name).join(""), text);
    expect(named).not.toMatch(/googleapis|google\.com|googleusercontent/i);
  });

  it("are every one built by a job, with no docker outside those jobs or the tool jobs, and nothing pushed", () => {
    const ci = raw(WORKFLOW);
    const all = [...IMAGE_JOBS, ...STAND_IN_JOBS];
    const built = new Set(all.flatMap((image) => image.builds.map(([file]) => file)));
    expect([...built].sort()).toEqual([...DOCKERFILES, CLAMAV_DOCKERFILE].sort());
    const jobs = [...all, ...TOOL_JOBS, { name: "database" }].map((image) => readJob(ci, image.name));
    const outside = ci.split(/\r?\n/).filter((_, i) => jobs.every((job) => i < job.first || i >= job.last));
    expect(outside.filter((line) => /docker/i.test(line))).toEqual([]);
    expect(ci.split(/\r?\n/).filter((line) => BANNED_WORKFLOW.test(line))).toEqual([]);
  });
});

/**
 * The `database` job's two servers that take TLS alone (PT-11b1, ADR-0226): every Docker command of the job, word for
 * word. They run the job's own PostgreSQL image, read from its service container, on the runner's loopback, and wait
 * by the service's own interval and tries; nothing is built, pulled or pushed.
 */
const DATABASE_DOCKER = [
  ["inspect", `image="$(docker inspect --format '{{.Config.Image}}' '\${{ job.services.postgres.id }}')"`],
  [
    "run",
    'docker run -d --name "dbtls-$name" -p "127.0.0.1:${server##*:}:5432" -v "$dir:/run/dbtls:ro" ' +
      '-e POSTGRES_USER=dbtls -e POSTGRES_HOST_AUTH_METHOD=trust "$image" -c ssl=on ' +
      '-c "ssl_cert_file=/run/dbtls/$name.pem" -c "ssl_key_file=/run/dbtls/$name.key" ' +
      "-c hba_file=/run/dbtls/pg_hba.conf",
  ],
  ["exec", 'if docker exec "dbtls-$name" pg_isready -h 127.0.0.1 -U dbtls > /dev/null; then break; fi'],
  ["logs", 'if [ "$try" -eq 20 ]; then docker logs --tail 50 "dbtls-$name"; exit 1; fi'],
];

/**
 * The two steps of the measurement, every line but a comment, word for word, so a step cannot be dropped, made to
 * pass whatever happens (`continue-on-error`, `|| true`) or moved after the migrations it must precede.
 */
const DATABASE_TLS_STEPS = [
  "- name: Start two PostgreSQL servers that take TLS alone",
  "shell: bash",
  "run: |",
  'dir="$RUNNER_TEMP/dbtls"',
  'bash tests/database/dbtls-certificates.sh "$dir" > /dev/null',
  'sudo chown 999:999 "$dir/named.key" "$dir/nameless.key"',
  `image="$(docker inspect --format '{{.Config.Image}}' '\${{ job.services.postgres.id }}')"`,
  "for server in named:5433 nameless:5434; do",
  'name="${server%%:*}"',
  'docker run -d --name "dbtls-$name" -p "127.0.0.1:${server##*:}:5432" -v "$dir:/run/dbtls:ro" \\',
  '-e POSTGRES_USER=dbtls -e POSTGRES_HOST_AUTH_METHOD=trust "$image" -c ssl=on \\',
  '-c "ssl_cert_file=/run/dbtls/$name.pem" -c "ssl_key_file=/run/dbtls/$name.key" \\',
  "-c hba_file=/run/dbtls/pg_hba.conf",
  "done",
  "for name in named nameless; do",
  "for try in $(seq 1 20); do",
  'if docker exec "dbtls-$name" pg_isready -h 127.0.0.1 -U dbtls > /dev/null; then break; fi',
  'if [ "$try" -eq 20 ]; then docker logs --tail 50 "dbtls-$name"; exit 1; fi',
  "sleep 5",
  "done",
  "done",
  "- name: Measure what Prisma verifies over TLS",
  "env:",
  "DBTLS_DIR: ${{ runner.temp }}/dbtls",
  "run: pnpm run test:dbtls",
];

describe("the database job", () => {
  it("runs the measurement's two steps as written, after the client is generated and before the migrations", () => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "database");
    const lines = ci.split(/\r?\n/).slice(job.first, job.last).map((line) => line.trim());
    const start = lines.indexOf(DATABASE_TLS_STEPS[0] ?? "");
    const next = lines.indexOf("- name: Apply migrations to an empty database");
    expect(lines.slice(start - 2, start)).toEqual(["run: pnpm --filter @app/database run db:generate", ""]);
    expect(start).toBeLessThan(next);
    expect(lines.slice(start, next).filter((line) => line !== "" && !line.startsWith("#"))).toEqual(DATABASE_TLS_STEPS);
  });

  it("runs Docker only to start and wait on its two TLS servers, by its service's own wait", () => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "database");
    expect(dockerCommands(job).map(({ command, sub }) => [sub, command])).toEqual(DATABASE_DOCKER);
    const lines = ci.split(/\r?\n/).slice(job.first, job.last);
    expect(lines.filter((line) => /docker/i.test(line))).toHaveLength(DATABASE_DOCKER.length);

    // The service's interval and tries, and the step's loop by the same two.
    const service = lines.slice(lines.indexOf("      postgres:"));
    const interval = /^\s+--health-interval (\d+)s$/.exec(service.find((l) => l.includes("--health-interval")) ?? "");
    const tries = /^\s+--health-retries (\d+)$/.exec(service.find((l) => l.includes("--health-retries")) ?? "");
    expect([interval?.[1], tries?.[1]]).toEqual(["5", "20"]);
    const run = commands(
      job.steps.find((step) => step.fields.get("name") === "Start two PostgreSQL servers that take TLS alone")?.fields
        .get("run") ?? "",
    );
    expect(run.filter((line) => /\b(?:seq|sleep)\b/.test(line))).toEqual([
      `for try in $(seq 1 ${tries?.[1]}); do`,
      `sleep ${interval?.[1]}`,
    ]);
  });
});

describe("the tool jobs", () => {
  it.each(TOOL_JOBS)("run the $name job's pinned tools, offline but to fetch them, building nothing", (tool) => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, tool.name);
    const text = ci.split(/\r?\n/).slice(job.first, job.last).join("\n");
    expect(job.unknown).toEqual([]);
    expect(job.keys.get("runs-on")).toBe("ubuntu-24.04");
    expect(job.keys.get("timeout-minutes")).toBe(tool.timeout);
    expect([...job.keys.keys()].sort()).toEqual(["env", "permissions", "runs-on", "steps", "timeout-minutes"]);
    expect([...job.permissions]).toEqual([["contents", "read"]]);
    expect([...job.env.keys()]).toEqual(tool.env);
    expect(job.env.get("TOFU_VERSION")).toMatch(/^\d+\.\d+\.\d+$/);
    expect(job.env.get("TOFU_SHA256")).toMatch(/^[0-9a-f]{64}$/);
    expect(job.env.get("NODE_IMAGE")).toBe(`node:22-trixie-slim@${DIGEST}`);

    const [checkout, ...rest] = job.steps;
    expect(checkout?.fields.get("uses")).toBe("actions/checkout@v4");
    expect([...(checkout?.with ?? [])]).toEqual([["persist-credentials", "false"]]);
    const steps = rest.map((s) => [s.fields.get("name"), s.fields.get("timeout-minutes"), s.fields.get("run")]);
    expect(steps).toEqual(tool.steps);
    expect(rest.filter((s) => [...s.fields.keys()].sort().join() !== "name,run,timeout-minutes")).toEqual([]);

    // Every container is the pinned Node.js image, offline, confined, as the runner's user, given only the temp
    // folder and the dummy token; only the root's copy is mounted writable.
    const docker = dockerCommands(job);
    expect(docker.filter(({ sub }) => sub !== "run")).toEqual([]);
    expect(builds(job)).toEqual([]);
    for (const { command } of docker) {
      const confined = command.includes(" --network none ") &&
        command.replace(" --network none ", " ").startsWith(`docker run ${CONFINED} ${SCANNER_USER} `);
      expect(`${command}: ${confined && !SCANNER_BANNED.test(command)}`).toBe(`${command}: true`);
      expect(command).toContain(' "$NODE_IMAGE" ');
      const words = command.split(" ");
      const set = words.flatMap((word, i) => (word === "-e" ? [words[i + 1] ?? ""] : []));
      expect(set.filter((pair) => pair !== "TMPDIR=/work/tmp" && pair !== `GOOGLE_OAUTH_ACCESS_TOKEN=${DUMMY_TOKEN}`))
        .toEqual([]);
      const mounts = [...command.matchAll(/ -v "([^"]+)"/g)].map(([, mount = ""]) => mount);
      expect(mounts.filter((mount) => !mount.endsWith(":ro") && mount !== "$root:/work")).toEqual([]);
    }

    // OpenTofu reads, plans and shows, never applies, imports, reads state or logs in, and inits with no backend.
    const all = job.steps.flatMap((s) => commands(s.fields.get("run") ?? ""));
    const tofu = all.flatMap((c) => [...c.matchAll(TOFU_RUN)].map(([, sub = ""]) => sub));
    expect(tofu.filter((sub) => !TOFU_COMMANDS.includes(sub))).toEqual([]);
    expect(all.filter((c) => / init /.test(c))).toEqual([
      '"$RUNNER_TEMP/tofu/tofu" -chdir="$root" init -backend=false -input=false -lockfile=readonly',
    ]);
    expect(all.filter((c) => BANNED_TOOL.test(c))).toEqual([]);
    const asking = all.filter((c) => /\b(?:curl|wget)\b/.test(c));
    expect(asking.filter((c) => INSECURE_FLAG.test(c))).toEqual([]);
    expect([...text.matchAll(/\bGOOGLE_\w+/g)].map(([name]) => name)).toEqual(["GOOGLE_OAUTH_ACCESS_TOKEN"]);
  });
});

/** A file and each file it imports by a relative path, transitively. */
function reached(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  for (const [, path = ""] of raw(file).matchAll(/^import\s[^;]*?from\s"(\.{1,2}\/[^"]+)";$/gm)) {
    const base = posix.join(posix.dirname(file), path);
    const found = ["", ".ts", ".mts", ".mjs"].map((end) => `${base}${end}`).find((name) => {
      return existsSync(join(REPO_ROOT, name)) && statSync(join(REPO_ROOT, name)).isFile();
    });
    expect(`${file} imports ${path}: ${found !== undefined}`).toBe(`${file} imports ${path}: true`);
    if (found !== undefined) reached(found, seen);
  }
  return seen;
}

/**
 * The browser the production-mode job runs through its front (RD-11b, ADR-0178 Decision 5): certificate errors are
 * ignored in its configuration and on the second person's page alone; no trace, video or screenshot but the one on
 * failure, and no test skipped, retried or run alone; no wait in the spec or any file it imports by a relative path,
 * and no trust of its own; run by the job with its one script, its report and log gate held word for word.
 */
describe("the production-mode browser", () => {
  const CONFIG = "playwright.production.config.ts";
  const SPEC = "tests/production/sign-up-to-storage.spec.ts";
  /** The ClamAV outage's configuration and spec (PT-11b7): the production configuration less its `grepInvert`. */
  const OUTAGE_CONFIG = "playwright.scanner-outage.config.ts";
  const OUTAGE_SPEC = "tests/production/scanner-outage.spec.ts";
  const code = ["tests", "."].flatMap((dir) =>
    readdirSync(join(REPO_ROOT, dir), { recursive: dir === "tests" })
      .map((name) => (dir === "." ? String(name) : `tests/${String(name)}`))
      .filter((name) => /\.[cm]?[jt]sx?$/.test(name) && !name.includes("node_modules")),
  );
  const own = code.filter((name) => name.startsWith("tests/production/"));
  const job = readJob(raw(WORKFLOW), "production-mode");
  const step = (name: string): Step | undefined => job.steps.find((s) => s.fields.get("name") === name);
  const run = (name: string): string[] => commands(step(name)?.fields.get("run") ?? "");

  it("ignores certificate errors in its configuration and the invitee's page alone", () => {
    // This file names it only to hold it.
    const places = code
      .filter((file) => file !== "tests/container-images.test.ts")
      .flatMap((file) => raw(file).split("\n").filter((line) => line.includes("ignoreHTTPSErrors")).map((line) => {
        return `${file}: ${line.trim()}`;
      }));
    expect(places.sort()).toEqual([
      `${CONFIG}: ignoreHTTPSErrors: true,`,
      `${SPEC}: const invitee = await browser.newPage({ baseURL: APP_BASE_URL, ignoreHTTPSErrors: true });`,
    ]);
  });

  it("keeps no trace, runs every test once, and has no wait or trust of its own", () => {
    const config = raw(CONFIG);
    for (const line of ['trace: "off",', 'screenshot: "only-on-failure",']) expect(config).toContain(`\n    ${line}\n`);
    for (const line of ["workers: 1,", "retries: 0,", "forbidOnly: true,"]) expect(config).toContain(`\n  ${line}\n`);
    // The default run excludes the ClamAV outage's two tags, and excludes nothing else (PT-11b7).
    expect(config).toContain('\n  testMatch: "*.spec.ts",\n  grepInvert: /@scanner-/,\n');
    expect(config.replace("grepInvert: /@scanner-/,", "")).not.toMatch(
      /webServer|video|trace: "(?!off)|grep|testIgnore|repeatEach/,
    );
    // The outage's configuration is the production one, its spec alone and nothing excluded, and nothing else.
    expect(raw(OUTAGE_CONFIG).split("\n").filter((line) => !/^(?: \*|\/\*\*)/.test(line))).toEqual([
      'import { defineConfig } from "@playwright/test";',
      'import production from "./playwright.production.config";',
      "",
      'export default defineConfig({ ...production, testMatch: "scanner-outage.spec.ts", grepInvert: undefined });',
      "",
    ]);
    for (const file of own) {
      const turned = /trace|tracing|screenshot|video|\.(?:skip|fixme|only|fail)\b/.test(raw(file));
      expect(`${file}: ${turned}`).toBe(`${file}: false`);
    }
    for (const file of [...own, CONFIG, OUTAGE_CONFIG]) {
      expect(`${file}: ${/rejectUnauthorized|NODE_TLS|NODE_OPTIONS/.test(raw(file))}`).toBe(`${file}: false`);
    }
    for (const file of new Set([...own, CONFIG, OUTAGE_CONFIG, ...reached(SPEC), ...reached(OUTAGE_SPEC)])) {
      expect(`${file}: ${/set(?:Timeout|Interval)|waitForTimeout/.test(raw(file))}`).toBe(`${file}: false`);
    }
    // The browser's files print nothing: the originals once recorded are asserted since PT-2b (ADR-0196).
    const printed = [...own, CONFIG, OUTAGE_CONFIG].filter((file) => /\.[cm]?tsx?$/.test(file)).flatMap((file) => {
      return raw(file).split("\n").filter((line) => /console\.|process\.std(?:out|err)/.test(line));
    });
    expect(printed.map((line) => line.trim())).toEqual([]);
  });

  it("is run by its one script, and its log is reported, and printed only when no listed value is in it", () => {
    const scripts = (JSON.parse(raw("package.json")) as { scripts: Record<string, string> }).scripts;
    expect(scripts["test:production"]).toBe(`playwright test -c ${CONFIG}`);
    expect(scripts["test:scanner-outage"]).toBe(`playwright test -c ${OUTAGE_CONFIG}`);
    const runs = job.steps.flatMap((s) => commands(s.fields.get("run") ?? ""));
    expect(runs.filter((command) => /playwright/.test(command))).toEqual([
      "pnpm exec playwright install --with-deps chromium",
    ]);
    // Nothing exported, printed or turned up before the browser or after it.
    const loud = /\bDEBUG\b|^(?:env|printenv|export)\b|\bset -[a-z]*x|\b(?:cat|head|tail|grep|sed|awk)\s[^|;>]*\.env\b/;
    expect(runs.filter((command) => loud.test(command))).toEqual([]);
    expect(runs).toContain(
      "{ cat \"$dir\"/*.secret; echo 203.0.113.7; seq -f 'rd11-typed-%g' 1 7; seq -f '198.51.100.%g' 1 6; } " +
        '> "$dir/all-values"',
    );
    expect(job.steps.filter((s) => s.fields.has("id")).map((s) => [s.fields.get("name"), s.fields.get("id")])).toEqual(
      [["Run the browser through the front", "browser"]],
    );
    expect(run("Run the browser through the front")).toEqual([
      'set -a; . "$RUNNER_TEMP/rd11/runner.env"; set +a',
      "pnpm run test:production",
      // Then our clamd's log is read for the spec's EICAR (PT-10a9).
      'docker logs clamd > "$RUNNER_TEMP/rd11/clamd.log" 2>&1',
      "grep -qE 'instream\\(127\\.0\\.0\\.1@[0-9]+\\): Eicar-Test-Signature FOUND' \"$RUNNER_TEMP/rd11/clamd.log\"",
    ]);
    expect(run("Report the server's log")).toEqual([
      "umask 077",
      'dir="$RUNNER_TEMP/rd11"',
      'docker logs web > "$dir/web.log" 2>&1',
      "code=0",
      'node tests/production/log-report.mjs "$dir/web.log" "$dir/all-values" "$dir/browser-values" || code=$?',
      'if [ "$code" -eq 2 ]; then : > "$dir/leaked"; fi',
      'exit "$code"',
    ]);
    expect(run("Stop the stand-ins").slice(0, 9)).toEqual([
      'dir="$RUNNER_TEMP/rd11"',
      'if [ -s "$dir/all-values" ] && [ ! -e "$dir/leaked" ] && docker logs web > "$dir/web.log" 2>&1; then',
      'listed() { [ -s "$dir/$1" ] && grep -qFf "$dir/$1" "$dir/web.log"; }',
      "if listed all-values || listed browser-values; then",
      'echo "The web log is withheld: it holds a listed value" >&2',
      "else",
      'cat "$dir/web.log"',
      "fi",
      "fi",
    ]);
    // The log is printed nowhere else: each other read of it goes to a file or to `grep -c`.
    expect(runs.filter((command) => /docker logs web(?! >)(?! 2>&1 \| grep -c )/.test(command))).toEqual([]);
    expect(run("Hold the sign-in limit by the front's entry")).toEqual(
      expect.arrayContaining([
        "test \"$(grep -c '^303 /login?error=Invalid+email+or+password$' \"$dir/limit\")\" -eq 5",
        "tail -n 1 \"$dir/limit\" | grep -v Invalid | grep -q '^303 /login?error='",
      ]),
    );
    expect(run("Stop the database, then start it again")).toEqual(
      expect.arrayContaining([
        'test "$(ready)" = 503',
        "jq -e '.checks[] | select(.name == \"database\") | .ok == false' \"$dir/answer\"",
        "test \"$got\" = '303 /login?error=Sign+in+failed'",
        'if [ "$try" -eq 30 ]; then echo "readiness did not recover in 30 tries" >&2; exit 1; fi',
      ]),
    );
    // One error no catch takes, after the outage and before the report, which requires its two lines (ADR-0187).
    const names = job.steps.map((s) => s.fields.get("name"));
    const uncaught = "Answer one error no catch takes";
    // Then the page policy reports, whose two lines the report requires too (PT-7c3).
    const reports = "Post page policy reports";
    expect(names.slice(names.indexOf(uncaught) - 1, names.indexOf(uncaught) + 3)).toEqual([
      "Stop the database, then start it again",
      uncaught,
      reports,
      "Report the server's log",
    ]);
    expect([step(uncaught)?.fields.get("timeout-minutes"), ...run(uncaught)]).toEqual([
      "2",
      'dir="$RUNNER_TEMP/rd11"',
      "got=\"$(curl -sS --max-time 20 --cacert \"$dir/ca.pem\" -o /dev/null -w '%{http_code}' " +
        "-H 'Origin: https://app.rd11.test:8443' -H 'Content-Type: multipart/form-data' --data 'x' " +
        'https://app.rd11.test:8443/api/auth/login)"',
      'echo "$got"',
      "test \"$got\" = 500",
    ]);
    // One report of each kind from the sign-in page, one from another origin's page that must write no line (B1's
    // check), one too large; this run's mark listed, so the report exits 2 if it is logged.
    expect([step(reports)?.fields.get("timeout-minutes"), ...run(reports)]).toEqual([
      "2",
      "umask 077",
      'dir="$RUNNER_TEMP/rd11"',
      'mark="rd11-report-$(openssl rand -hex 8)"',
      'echo "$mark" >> "$dir/all-values"',
      "app=https://app.rd11.test:8443",
      "uri() {",
      'jq -nc --arg m "$mark" --arg o "$1" --arg b "$2" --arg pad "$3" \'{"csp-report": {"document-uri":',
      '"\\($o)/login?run=\\($m)", referrer: "\\($o)/reset-password?token=\\($m)", "blocked-uri": $b,',
      '"effective-directive": "script-src-elem", "original-policy": "script-src nonce-\\($m)",',
      'disposition: "enforce", "source-file": "\\($o)/login?run=\\($m)", "status-code": 200,',
      '"script-sample": $pad}}\'',
      "}",
      'uri "$app" inline "" > "$dir/uri.json"',
      'uri https://elsewhere.rd11.test "$app/api/storage/download?token=$mark" "" > "$dir/elsewhere.json"',
      "pad=\"$(head -c 17000 /dev/zero | tr '\\0' a)\"",
      'uri "$app" "$app/api/storage/download?token=$mark" "$pad" > "$dir/large.json"',
      'jq -nc --arg m "$mark" --arg o "$app" \'[{type: "csp-violation", age: 0, url: "\\($o)/login?run=\\($m)",',
      'user_agent: "rd11 \\($m)", body: {documentURL: "\\($o)/login?run=\\($m)", blockedURL: "inline",',
      'referrer: "\\($o)/reset-password?token=\\($m)", effectiveDirective: "script-src-elem",',
      'disposition: "enforce", originalPolicy: "script-src nonce-\\($m)", sourceFile: "\\($o)/login?run=\\($m)",',
      'statusCode: 200}}]\' > "$dir/to.json"',
      "post() {",
      "got=\"$(curl -sS --max-time 20 --cacert \"$dir/ca.pem\" -o /dev/null -w '%{http_code}' " +
        '-H "Origin: $app" -H "Content-Type: $1" --data-binary @"$dir/$2" "$app/api/csp-report")"',
      'echo "$2 answers $got, $3 expected"',
      'test "$got" = "$3"',
      "}",
      "post application/csp-report uri.json 204",
      "post application/reports+json to.json 204",
      "post application/csp-report elsewhere.json 204",
      "post application/csp-report large.json 413",
    ]);
  });

  it("stops our clamd for the outage's first run and starts it again as at its first start (PT-11b7)", () => {
    const browser = "Run the browser through the front";
    const first = "Start our clamd in the web app's network namespace";
    const down = "Stop our clamd, then send a photo";
    const restart = "Start our clamd again";
    const back = "Check the photo again with clamd back";
    const names = job.steps.map((s) => s.fields.get("name"));
    expect(names.slice(names.indexOf(browser), names.indexOf(browser) + 5)).toEqual([
      browser,
      down,
      restart,
      back,
      "Hold the sign-in limit by the front's entry",
    ]);
    // No new limit: each run takes the browser step's, the restart clamd's first start's.
    const limit = (name: string): string | undefined => step(name)?.fields.get("timeout-minutes");
    expect([down, restart, back].map(limit)).toEqual([limit(browser), limit(first), limit(browser)]);
    expect(run(down)).toEqual([
      'dir="$RUNNER_TEMP/rd11"',
      "docker stop clamd",
      "got=\"$(curl -sS --max-time 20 --cacert \"$dir/ca.pem\" -o \"$dir/answer\" -w '%{http_code}' " +
        '-H @"$dir/ready.header" https://app.rd11.test:8443/api/health/ready)"',
      'echo "readiness answers $got, 200 expected"',
      'test "$got" = 200',
      "jq -e '.status == \"ready\" and (.checks | length) == 5 and all(.checks[]; .ok)' \"$dir/answer\"",
      "docker exec web node -e \"require('node:net').connect(3310, '127.0.0.1').on('connect', () => process.exit(1))",
      ".on('error', (e) => { console.log(e.code); process.exit(e.code === 'ECONNREFUSED' ? 0 : 1); })\"",
      'set -a; . "$dir/runner.env"; set +a',
      "pnpm run test:scanner-outage --grep @scanner-down",
    ]);
    // The restart's wait is the first start's, tries and interval and all, but reads the log from the restart on, as
    // a restarted container keeps its earlier log (F8); then the first start's namespace and freshclam checks.
    const started = run(first);
    const wait = started.slice(started.indexOf("for try in $(seq 1 200); do"), started.indexOf("done") + 1);
    expect(wait).toHaveLength(10);
    expect(run(restart)).toEqual([
      'since="$(date -u +%Y-%m-%dT%H:%M:%S.%NZ)"',
      "docker start clamd",
      ...wait.map((line) => line.replace("docker logs clamd", 'docker logs --since "$since" clamd')),
      ...started.filter((line) => /pidof freshclam|\/proc\/self\/ns\/net/.test(line)),
    ]);
    // The second run, then the signed-in state deleted whatever its outcome; the last step deletes the folder too.
    expect(run(back)).toEqual([
      'set -a; . "$RUNNER_TEMP/rd11/runner.env"; set +a',
      "code=0",
      "pnpm run test:scanner-outage --grep @scanner-back || code=$?",
      'rm "$RUNNER_TEMP/rd11/signed-in.json"',
      'exit "$code"',
    ]);
    expect(run("Stop the stand-ins")).toContain('rm -rf "$RUNNER_TEMP/rd11"');
  });

  it("saves the browser's signed-in state for the outage's two runs, which sign in no more (PT-11b7)", () => {
    // A file of the job's own folder, outside the report, written once and only this user's.
    expect(raw("tests/production/support/run.ts")).toContain('const signedInFile = join(folder, "signed-in.json");');
    const saved = 'writeFileSync(run.signedInFile, JSON.stringify(state), { mode: 0o600, flag: "wx" });';
    expect(raw(SPEC).split("\n").filter((line) => line.includes("signedInFile"))).toEqual([`  ${saved}`]);
    const outage = raw(OUTAGE_SPEC);
    expect(outage).toContain("\ntest.use({ storageState: run.signedInFile });\n");
    expect(outage).not.toMatch(/\/login|\/api\/auth|Password|totp|signIn|signUp/);
    // One test for each tag, and no other test file holds either.
    expect(outage.match(/tag: "@scanner-[a-z]+"/g)).toEqual(['tag: "@scanner-down"', 'tag: "@scanner-back"']);
    expect(own.filter((file) => file !== OUTAGE_SPEC && raw(file).includes("@scanner-"))).toEqual([]);
  });
});

/**
 * production-mode migrates its database with the migration image, never from the runner (PT-8d, ADR-0192 Decision 6):
 * the image gets the web app's database address in a file of its own, its first run must apply as many migrations as
 * this checkout holds, the second none, and its status exits 0; each log is printed only once no listed value is in it.
 */
describe("production-mode's migrations", () => {
  const job = readJob(raw(WORKFLOW), "production-mode");
  const step = (name: string): Step | undefined => job.steps.find((s) => s.fields.get("name") === name);
  const run = (name: string): string[] => commands(step(name)?.fields.get("run") ?? "");
  const all = job.steps.flatMap((s) => commands(s.fields.get("run") ?? ""));
  const APPLY = "Apply the migrations from their image";

  it("are applied by the image after the stand-ins start, before the bucket and the web app, by nothing else", () => {
    const names = job.steps.map((s) => s.fields.get("name"));
    const at = names.indexOf(APPLY);
    expect(names.slice(at - 1, at + 3)).toEqual([
      "Start the stand-ins",
      APPLY,
      "Make the bucket",
      "Start the web app behind the front",
    ]);
    // Each image run here is built here, by the tag it runs.
    const tags = all.filter((c) => c.startsWith("docker buildx build ")).map((c) => / --tag (\S+) \.$/.exec(c)?.[1]);
    expect(tags).toEqual([
      "vtavision-web:ci",
      "vtavision-migrate:ci",
      "vtavision-ops:ci",
      "vtavision-clamav:ci",
      "vtavision-checks:ci",
    ]);
    // runner.env keeps the DATABASE_URL: the provisioning role's step alone uses it (PT-9c1), and the bucket and
    // browser steps still export it, unread. Nothing on it migrates.
    expect(all.filter((c) => c.includes("@app/database"))).toEqual(["pnpm --filter @app/database run db:generate"]);
    expect(all.filter((c) => /db:migrate|\bprisma (?:migrate|db)\b|\bmigrate (?:deploy|resolve|reset|dev)\b/.test(c)))
      .toEqual([]);
    const bucket = /^curl -sS --fail -o \/dev\/null .* 'http:\/\/127\.0\.0\.1:4480\/storage\/v1\/b\?project=rd11'$/;
    expect([step("Make the bucket")?.fields.get("timeout-minutes"), ...run("Make the bucket")]).toEqual([
      "2",
      'set -a; . "$RUNNER_TEMP/rd11/runner.env"; set +a',
      expect.stringMatching(bucket),
    ]);
    expect(run("Stop the stand-ins")).toContain(
      "docker rm -f clamd web front metadata mailpit gcs db migrate checks other-db other-web ops || true",
    );
  });

  it("give the image the web app's address alone, and print each log only once no listed value is in it", () => {
    // Booleans and counts alone: a line holding an address is never compared or printed.
    const settings = run("Make this run's authority, leaves and settings");
    const urls = settings.filter((c) => c.startsWith('echo "DATABASE_URL='));
    const [web = "", migrate = ""] = urls;
    const tail = web.endsWith('@db.rd11.test:5432/rd11?$tls"');
    expect([urls.length, migrate === `${web} > "$dir/migrate.env"`, tail]).toEqual([
      2,
      true,
      true,
    ]);
    expect(all.filter((c) => c.includes("migrate.env")).length).toBe(1 + MIGRATE_RESTS.length);
    const ran = (rest: string, log: string): string[] => [
      "set +e",
      "docker run --name migrate --network rd11-int --read-only --cap-drop ALL --security-opt no-new-privileges " +
        `--env-file "$dir/migrate.env" ${AUTHORITY} vtavision-migrate:ci ${rest}`,
      "code=$?",
      "set -e",
      `shown ${log}`,
      "docker rm migrate",
      'test "$code" -eq 0',
    ];
    const [first = "", again = "", status = ""] = MIGRATE_RESTS;
    expect([step(APPLY)?.fields.get("timeout-minutes"), ...run(APPLY)]).toEqual([
      "5",
      'dir="$RUNNER_TEMP/rd11"',
      'test -s "$dir/all-values"',
      "shown() {",
      'found=0; grep -qFf "$dir/all-values" "$dir/$1" || found=$?',
      'if [ "$found" -ne 1 ]; then echo "$1 holds a listed value or cannot be read: withheld" >&2; return 1; fi',
      'cat "$dir/$1"',
      "}",
      'count="$(find packages/database/prisma/migrations -mindepth 1 -maxdepth 1 -type d | wc -l)"',
      ...ran(first, "migrate.log"),
      'grep -qxF "$count migrations found in prisma/migrations" "$dir/migrate.log"',
      `test "$(grep -c '^Applying migration ' "$dir/migrate.log")" -eq "$count"`,
      "grep -qxF 'All migrations have been successfully applied.' \"$dir/migrate.log\"",
      ...ran(again, "migrate-again.log"),
      "grep -qxF 'No pending migrations to apply.' \"$dir/migrate-again.log\"",
      ...ran(status, "migrate-status.log"),
    ]);
    // Nothing else reads the image's logs: no other step names one, and none asks Docker for the container's own.
    // The two TLS steps' runs print theirs as this step does, held word for word below (PT-11b2).
    const others = job.steps.filter((s) => ![APPLY, ...TLS_STEPS].includes(s.fields.get("name") ?? ""));
    const reads = /migrate(?:-[a-z]+)?\.log|\bdocker logs\b[^|;>]*\bmigrate\b/;
    expect(others.flatMap((s) => commands(s.fields.get("run") ?? "")).filter((c) => reads.test(c))).toEqual([]);
  });
});

/**
 * production-mode gives the browser's plan through the ops image, as a role of the run alone that holds the grants
 * file's privileges and nothing else (PT-9c1, ADR-0206 Decision 4): the grants are the CTO's table, in the one file
 * CI and PT-10 apply, with no role made and no credential in it; the role is made after the migrations, its password
 * masked and listed; and the spec runs the image by one pinned argument list from the job's own folder (call C12).
 * Since PT-10a6 the step also revokes `TEMPORARY` from `PUBLIC` after the grants, so the ops command runs without it.
 */
describe("production-mode's provisioning", () => {
  const job = readJob(raw(WORKFLOW), "production-mode");
  const step = (name: string): Step | undefined => job.steps.find((s) => s.fields.get("name") === name);
  const run = (name: string): string[] => commands(step(name)?.fields.get("run") ?? "");
  const all = job.steps.flatMap((s) => commands(s.fields.get("run") ?? ""));
  const ROLE = "Make the provisioning role";
  const GRANTS = "infra/database/provision-subscription-grants.sql";
  const REVOKE = "infra/database/revoke-public-temporary.sql";
  const HELPER = "tests/production/support/ops.ts";
  const SPEC = "tests/production/sign-up-to-storage.spec.ts";

  it("grants exactly the CTO's table, in one file that makes no role and names no credential", () => {
    const text = raw(GRANTS);
    const statements = text.split("\n").filter((line) => line !== "" && !line.startsWith("-- "));
    expect(statements).toEqual([
      'GRANT USAGE ON SCHEMA public TO :"role";',
      'GRANT SELECT, INSERT ON TABLE public.organization_subscriptions TO :"role";',
      'GRANT SELECT (id) ON TABLE public.organizations TO :"role";',
      'GRANT INSERT ON TABLE public.audit_logs TO :"role";',
      'GRANT SELECT (id) ON TABLE public.audit_logs TO :"role";',
    ]);
    // No psql command, even in a comment, and no word that would make a role or hold its secret.
    expect(text).not.toMatch(/\\|password|secret|create\s+(?:role|user)/i);
  });

  it("revokes TEMPORARY from PUBLIC in one file that names no database, makes no role and holds no credential", () => {
    // PT-10a6, ADR-0216 Decision 7 (call C12): G1 applies it too, and the job applies it before the ops command runs.
    const text = raw(REVOKE);
    const statements = text.split("\n").filter((line) => line !== "" && !line.startsWith("-- "));
    expect(statements).toEqual(['REVOKE TEMPORARY ON DATABASE :"DBNAME" FROM PUBLIC;']);
    expect(text).not.toMatch(/\\|password|secret|create\s+(?:role|user)|grant\s/i);
  });

  it("makes the role after the migrations and before the browser, its password masked, listed and in one file", () => {
    const names = job.steps.map((s) => s.fields.get("name"));
    expect(names.indexOf(ROLE)).toBeGreaterThan(names.indexOf("Apply the migrations from their image"));
    expect(names[names.indexOf(ROLE) + 1]).toBe("Run the browser through the front");
    // A line holding an address is compared as a boolean alone, so it is never printed.
    const address = 'echo "DATABASE_URL=postgresql://$role:$secret@db.rd11.test:5432/rd11?$tls" > "$dir/ops.env"';
    const lines = run(ROLE).map((c) => (c.includes("DATABASE_URL=") ? `the env file: ${c === address}` : c));
    expect([step(ROLE)?.fields.get("timeout-minutes"), ...lines]).toEqual([
      "2",
      "umask 077",
      'dir="$RUNNER_TEMP/rd11"',
      'set -a; . "$dir/runner.env"; set +a',
      "role=rd11_provisioning",
      'secret="$(openssl rand -hex 32)"',
      'echo "::add-mask::$secret"',
      'echo "$secret" >> "$dir/all-values"',
      'sql() { PGSSLMODE=verify-ca PGSSLROOTCERT="$dir/ca.pem" psql -X -w -q -v ON_ERROR_STOP=1 ' +
        '-d "$DATABASE_URL" "$@"; }',
      `printf "CREATE ROLE %s LOGIN PASSWORD '%s';\\n" "$role" "$secret" | sql -f -`,
      `sql -1 -v role="$role" -f ${GRANTS}`,
      `sql -1 -f ${REVOKE}`,
      "tls='sslmode=require&sslaccept=strict&sslcert=/run/rd11/ca.pem'",
      "the env file: true",
      'test "$(stat -c %a "$dir/ops.env")" = 600',
    ]);
    // Nothing else in the job runs psql, names the grants or revoke file or writes the env file, but the TLS reads in
    // the server's own container and the ops role's one run against the unrelated authority (PT-11b2, pinned below).
    expect(all.filter((c) => /\bpsql\b|provision-subscription-grants|revoke-public|ops\.env/.test(c))).toHaveLength(9);
  });

  it("runs the image from the spec by one pinned argument list, from the job's own folder, three times", () => {
    const helper = raw(HELPER).split("\n");
    const pinned = [
      'const CONFINED = "run --rm --network rd11-int --read-only --cap-drop ALL ' +
        '--security-opt no-new-privileges".split(" ");',
      '  return [...CONFINED, "--env-file", join(run.folder, "ops.env"), ...authority, "vtavision-ops:ci", ' +
        "...options];",
      '    execFile("docker", opsArguments(run, options), (error, out, err) => {',
    ];
    for (const line of pinned) expect(helper.filter((l) => l === line)).toHaveLength(1);
    // This run's authority, read-only, by the name the ops role's address gives Prisma (PT-11b2).
    const authority = '  const authority = ["-v", `${join(run.folder, "ca.pem")}:/run/rd11/ca.pem:ro`];';
    expect(helper.filter((l) => /\bauthority\b/.test(l) && !l.startsWith(" *"))).toEqual([authority, pinned[1]]);
    expect(helper.filter((l) => /CONFINED|opsArguments\(|execFile\(/.test(l))).toHaveLength(4);
    // Each run's output, before it is returned, is checked against every value the job and the browser listed.
    const checked = [
      '  const listed = (file: string): string[] => readFileSync(join(run.folder, file), "utf8")' +
        '.split("\\n").filter(Boolean);',
      '  const job = listed("all-values");',
      '  if (job.length === 0) throw new Error("The job listed no value");',
      '  if ([...job, ...listed("browser-values")].some((value) => `${ran.out}${ran.err}`.includes(value))) {',
      '    throw new Error("A run of the ops image printed a listed value: withheld");',
      "  }",
      "  return ran;",
    ];
    const at = helper.indexOf(checked[0] ?? "");
    expect(helper.slice(at, at + checked.length)).toEqual(checked);
    expect(helper.filter((l) => !l.trimStart().startsWith("//") && /\bran\b/.test(l))).toEqual([
      "  const ran = await new Promise<OpsRun>((resolve, reject) => {",
      checked[3],
      checked[6],
    ]);
    const folder = raw("tests/production/support/run.ts").split("\n");
    expect(folder).toContain('  const { BUCKET: bucket, RUNNER_TEMP: temporary } = source;');
    expect(folder).toContain('  const folder = join(temporary, "rd11");');
    // The browser's own files and every file the spec imports: Docker in the helper alone, and no flag that would
    // widen a run, override its entrypoint, set its environment or join another network.
    const own = readdirSync(join(REPO_ROOT, "tests/production"), { recursive: true })
      .map((name) => `tests/production/${String(name)}`)
      .filter((name) => /\.[cm]?[jt]sx?$/.test(name));
    const widening = /docker|--privileged|--entrypoint|--env(?![\w-])|(?:^|[\s"'`])-e(?=[\s"'`]|$)|--net(?:work)?\b/;
    const found = [...new Set([...own, ...reached(SPEC)])].flatMap((file) =>
      raw(file).split("\n").filter((line) => widening.test(line)).map((line) => `${file}: ${line}`),
    );
    expect(found).toEqual([`${HELPER}: ${pinned[0]}`, `${HELPER}: ${pinned[2]}`]);
    // No other process from the spec's own files, and no address of the database read by them.
    const browser = [...reached(SPEC)].filter((file) => file.startsWith("tests/production/"));
    expect(browser.filter((file) => /child_process|DATABASE_URL/.test(raw(file)))).toEqual([HELPER]);
    expect(raw(HELPER)).not.toContain("DATABASE_URL");
    // The e2e specs' pnpm path, which runs with the runner's environment, is named by none of the browser's files.
    expect(own.filter((file) => raw(file).includes("provisionPremiumPlan"))).toEqual([]);
    expect(raw(SPEC).match(/await provisionThroughImage\(run, /g)).toHaveLength(3);
  });
});

/**
 * production-mode runs the check image once, as at G1, against its stand-ins (PT-11a6, C-6): target `google` with the
 * check job's names as stand-ins, the web app's three flags and a /tmp of its own, on the internal network alone. The
 * emulator is not Google, so the exact table expects its fails and exit 1 (F1); no listed value reaches either stream,
 * and the metadata stand-in was asked the token and the email, and sent no credential.
 */
describe("production-mode's check run", () => {
  const job = readJob(raw(WORKFLOW), "production-mode");
  const step = (name: string): Step | undefined => job.steps.find((s) => s.fields.get("name") === name);
  const run = (name: string): string[] => commands(step(name)?.fields.get("run") ?? "");
  const BUILD_STEP = "Build the check image";
  const RUN_STEP = "Run the check image once, as at G1";
  const stand = STAND_IN_JOBS[0]?.runs ?? [];
  const checksRun = stand.find((command) => command.startsWith("docker run --name checks "));

  it("builds the image as checks-image does, and runs it after the server's log is read, before the role", () => {
    const names = job.steps.map((s) => s.fields.get("name"));
    expect(names.slice(names.indexOf(BUILD_STEP) - 1, names.indexOf(BUILD_STEP) + 1)).toEqual([
      "Build the ClamAV image",
      BUILD_STEP,
    ]);
    expect(names.slice(names.indexOf(RUN_STEP) - 1, names.indexOf(RUN_STEP) + 2)).toEqual([
      "Read the server's log",
      RUN_STEP,
      "Make the provisioning role",
    ]);
    // No new limit: the build takes checks-image's own build step's, the run the migrations', an image run alike.
    const image = readJob(raw(WORKFLOW), "checks-image").steps.find((s) => s.fields.get("name") === BUILD_STEP);
    const fields = (s: Step | undefined): (string | undefined)[] => [
      s?.fields.get("timeout-minutes"),
      s?.fields.get("run"),
    ];
    expect(fields(step(BUILD_STEP))).toEqual(fields(image));
    const limit = (name: string): string | undefined => step(name)?.fields.get("timeout-minutes");
    expect(limit(RUN_STEP)).toBe(limit("Apply the migrations from their image"));
    const asked = '"{\\"path\\":\\"$path\\",\\"flavor\\":\\"Google\\",\\"authorization\\":false}"';
    expect(run(RUN_STEP)).toEqual([
      "umask 077",
      'dir="$RUNNER_TEMP/rd11"',
      'set -a; . "$dir/runner.env"; set +a',
      'test -n "$BUCKET"',
      `{ cat "$dir/all-values"; echo "$BUCKET"; echo ${TOKEN_PREFIX}; echo ${EMAIL}; } > "$dir/checks-values"`,
      'before="$(docker logs metadata 2>&1 | wc -l)"',
      "set +e",
      checksRun,
      "code=$?",
      "set -e",
      "docker rm checks",
      "for stream in checks.out checks.err; do",
      'found=0; grep -qFf "$dir/checks-values" "$dir/$stream" || found=$?',
      'if [ "$found" -ne 1 ]; then echo "$stream holds a listed value or cannot be read: withheld" >&2; exit 1; fi',
      "done",
      'cat "$dir/checks.out" "$dir/checks.err"',
      'echo "the check image exits $code, 1 expected"',
      'test "$code" -eq 1',
      'test ! -s "$dir/checks.err"',
      "line='if .check then \"\\(.check) \\(.target) \\(.runtime) \\(.outcome)\" " +
        "else \"summary \\(.summary | tojson)\" end'",
      'jq -r "$line" "$dir/checks.out" > "$dir/checks.table"',
      `diff ${TABLE} "$dir/checks.table"`,
      'docker logs metadata 2>&1 | tail -n +"$((before + 1))" > "$dir/checks-metadata.log"',
      'cat "$dir/checks-metadata.log"',
      "asked() {",
      'path="/computeMetadata/v1/instance/service-accounts/default/$1"',
      `grep -cxF ${asked} "$dir/checks-metadata.log"`,
      "}",
      'test "$(asked token)" -ge 1',
      'test "$(asked email)" -eq 1',
      'test "$(asked scopes)" -eq 1',
      'test "$(grep -c . "$dir/checks-metadata.log")" -eq "$(($(asked token) + 2))"',
    ]);
    expect(checksRun).toMatch(/^docker run --name checks .* vtavision-checks:ci > "\$dir\/checks\.out" 2>/);
    expect(run("Stop the stand-ins")).toContain(
      "docker rm -f clamd web front metadata mailpit gcs db migrate checks other-db other-web ops || true",
    );
  });

  it("lists the token's prefix and the email the metadata stand-in answers", () => {
    const standIn = raw("tests/production/metadata-server.mjs");
    expect(standIn).toContain(`const EMAIL = "${EMAIL}";`);
    expect(standIn).toContain(`access_token: \`${TOKEN_PREFIX}\${hex}\``);
  });

  it("expects every check's line in the suite's order, the expected fails included, and their summary", () => {
    const [lines, end] = [raw(TABLE).split("\n").slice(0, -1), raw(TABLE).split("\n").at(-1)];
    expect(end).toBe("");
    const rows = lines.slice(0, -1).map((row) => row.split(" "));
    expect(rows.map(([id]) => id)).toEqual(FIRST_DEPLOYMENT_CHECKS.map((check) => check.id));
    expect(rows.filter((row) => row.length !== 4 || row[1] !== "google" || row[2] !== "cloud-run-job")).toEqual([]);
    // The emulator ignores the hash (WF2, RP3), cancels nothing (RP6) and has no IAM (LP2): F1's four fails; LP1 fails
    // for the same lack of IAM (ADR-0156). No other fails, no line is an error, and a fail makes the exit 1.
    const outcomes = rows.map((row) => OUTCOMES.find((outcome) => outcome === row[3]) ?? "none");
    expect(rows.filter((row) => row[3] === "fail").map(([id]) => id)).toEqual(["LP1", "LP2", "WF2", "RP3", "RP6"]);
    const listed = outcomes.filter((outcome) => outcome !== "none");
    expect(listed).toHaveLength(rows.length);
    expect(listed).not.toContain("error");
    expect(exitCodeOf(listed)).toBe(1);
    expect(lines.at(-1)).toBe(`summary ${JSON.stringify(summaryOf(listed))}`);
  });
});

/**
 * production-mode talks to its database over TLS (PT-11b2, C-11, S7): the job's authority signs a leaf naming
 * `db.rd11.test` and an unrelated authority one naming it too, each server's key its own user's alone; each server
 * takes TLS alone over TCP and keeps the image's socket line; the web app's, migrations' and ops role's addresses carry
 * the three parameters. pg_stat_ssl proves encryption per role, and the unrelated authority's server refuses each
 * image, which proves verification. Every new line word for word, and every new wait or limit a copied one.
 */
describe("production-mode over TLS", () => {
  const job = readJob(raw(WORKFLOW), "production-mode");
  const step = (name: string): Step | undefined => job.steps.find((s) => s.fields.get("name") === name);
  const run = (name: string): string[] => commands(step(name)?.fields.get("run") ?? "");
  const limit = (name: string): string | undefined => step(name)?.fields.get("timeout-minutes");
  const ran = (prefix: string): string => STAND_IN_JOBS[0]?.runs.find((command) => command.startsWith(prefix)) ?? "";
  const [READ = "", OTHER = ""] = TLS_STEPS;
  const OUTAGE = "Stop the database, then start it again";
  const PARAMETERS = "tls='sslmode=require&sslaccept=strict&sslcert=/run/rd11/ca.pem'";
  const SHOWN = [
    "shown() {",
    'found=0; grep -qFf "$dir/all-values" "$dir/$1" || found=$?',
    'if [ "$found" -ne 1 ]; then echo "$1 holds a listed value or cannot be read: withheld" >&2; return 1; fi',
    'cat "$dir/$1"',
    "}",
  ];
  const SAME = "test \"$(echo \"$rows\" | sed -E 's/\\|[1-9][0-9]*\\|/|n|/')\" = 'rd11|n|t'";
  const ROWS = [
    'rows="$(docker exec db psql -X -w -q -At -U rd11 -d rd11 -c "SELECT usename, count(*), bool_and(ssl)',
    'FROM pg_stat_activity JOIN pg_stat_ssl USING (pid) WHERE client_addr IS NOT NULL GROUP BY usename")"',
    'echo "$rows"',
  ];

  it("signs a leaf for each server, the unrelated one by its own authority, each key its server's user's alone", () => {
    const lines = run("Make this run's authority, leaves and settings");
    const at = lines.findIndex((line) => line.startsWith('openssl req -x509 $ec -keyout "$dir/ca.key" '));
    expect(lines.slice(at, at + 20)).toEqual([
      'openssl req -x509 $ec -keyout "$dir/ca.key" -out "$dir/ca.pem" -days 1 -subj /CN=ca.rd11.test',
      'openssl req -x509 $ec -keyout "$dir/other.key" -out "$dir/other.pem" -days 1 -subj /CN=other.rd11.test',
      "for leaf in ca:gcs:storage.googleapis.com ca:mail:mail.rd11.test ca:app:app.rd11.test ca:db:db.rd11.test " +
        "other:other-db:db.rd11.test; do",
      'IFS=: read -r ca name host <<< "$leaf"',
      'mkdir -m 0755 "$dir/$name"',
      'echo "subjectAltName=DNS:$host" > "$dir/ext.cnf"',
      'openssl req $ec -keyout "$dir/$name/key.pem" -out "$dir/leaf.csr" -subj "/CN=$host"',
      'openssl x509 -req -in "$dir/leaf.csr" -CA "$dir/$ca.pem" -CAkey "$dir/$ca.key" -CAcreateserial ' +
        '-out "$dir/$name/cert.pem" -days 1 -extfile "$dir/ext.cnf"',
      "done",
      'rm "$dir/ca.key" "$dir/ca.srl" "$dir/other.key" "$dir/other.srl" "$dir/other.pem" "$dir/leaf.csr" ' +
        '"$dir/ext.cnf"',
      'chmod 0644 "$dir/ca.pem" "$dir"/*/cert.pem "$dir"/*/key.pem',
      "for name in db other-db; do",
      "printf '%s\\n' 'local all all trust' 'hostssl all all all scram-sha-256' > \"$dir/$name/pg_hba.conf\"",
      'chmod 0644 "$dir/$name/pg_hba.conf"',
      'chmod 0600 "$dir/$name/key.pem"',
      'sudo chown 999:999 "$dir/$name/key.pem"',
      "done",
      PARAMETERS,
      "for name in session health storage mfa smtp db; do openssl rand -hex 32 > \"$dir/$name.secret\"; done",
      'openssl rand -hex 16 > "$dir/metadata.secret"',
    ]);
    expect(run("Make the provisioning role").filter((line) => line === PARAMETERS)).toHaveLength(1);
  });

  it("starts both servers with TLS alone and waits on the other as on the first", () => {
    expect(ran("docker run -d --name db ")).toContain(` "$PG_IMAGE" ${PG_TLS}`);
    expect(ran("docker run -d --name other-db ")).toContain(` "$PG_IMAGE" ${PG_TLS}`);
    const lines = run("Start the stand-ins");
    const first = "ready db 30 pg_isready -h 127.0.0.1 -U rd11 -d rd11";
    expect(lines.slice(lines.indexOf(first), lines.indexOf(first) + 2)).toEqual([
      first,
      first.replace("ready db ", "ready other-db "),
    ]);
  });

  it("reads each role's connections, then refuses each image at the other server, before the outage", () => {
    const names = job.steps.map((s) => s.fields.get("name"));
    expect(names.slice(names.indexOf(READ) - 1, names.indexOf(READ) + 3)).toEqual([
      "Hold the sign-in limit by the front's entry",
      READ,
      OTHER,
      OUTAGE,
    ]);
    // No new limit: each is an image run, as the migrations' step and the check run are.
    const migrations = limit("Apply the migrations from their image");
    expect([limit(READ), limit(OTHER)]).toEqual([migrations, migrations]);
    expect(run(READ)).toEqual([
      "umask 077",
      'dir="$RUNNER_TEMP/rd11"',
      ...SHOWN,
      "if docker exec db psql -X -w -h 127.0.0.1 -U rd11 -d 'dbname=rd11 sslmode=disable' -c 'SELECT 1' " +
        '2> "$dir/plain.err"; then exit 1; fi',
      'shown plain.err',
      "grep -qF 'no pg_hba.conf entry for host \"127.0.0.1\", user \"rd11\", database \"rd11\", no encryption' " +
        '"$dir/plain.err"',
      ...ROWS,
      SAME,
      "set +e",
      ran("docker run --name migrate --network rd11-int --read-only --cap-drop ALL --security-opt no-new-privileges " +
        '--env-file "$dir/migrate.env" -v "$dir/ca.pem:/run/rd11/ca.pem:ro" -v '),
      "code=$?",
      "set -e",
      "shown migrate-tls.log",
      "docker rm migrate",
      'test "$code" -eq 0',
      "grep -qxF 'Script executed successfully.' \"$dir/migrate-tls.log\"",
      'docker logs db > "$dir/db.log" 2>&1',
      "authorized='connection authorized: user=rd11_provisioning '",
      'ops="$(grep -c "$authorized" "$dir/db.log" || true)"',
      'tls="$(grep -c "${authorized}database=rd11 SSL enabled (" "$dir/db.log" || true)"',
      'echo "the ops role connected $ops times, $tls of them over TLS"',
      'test "$ops" -ge 3',
      'test "$tls" -eq "$ops"',
    ]);
    expect(run(OTHER)).toEqual([
      "umask 077",
      'dir="$RUNNER_TEMP/rd11"',
      ...SHOWN,
      "set +e",
      ran("docker run --name migrate --network rd11-other "),
      "code=$?",
      "set -e",
      "shown migrate-other.log",
      "docker rm migrate",
      'test "$code" -eq 1',
      "grep -q '^Error: P1011: Error opening a TLS connection: .*(unable to get local issuer certificate)$' " +
        '"$dir/migrate-other.log"',
      "set +e",
      ran("docker run --name ops "),
      "code=$?",
      "set -e",
      "shown ops-other.out",
      "shown ops-other.err",
      "docker rm ops",
      'test "$code" -eq 3',
      'test ! -s "$dir/ops-other.out"',
      "refused='Not completed (P1011): whether anything was written is not known.'",
      'grep -qxF "$refused Run it again with the same arguments: a replay writes nothing." "$dir/ops-other.err"',
      ran("docker run -d --name other-web "),
      // The web app's first start's wait: 30 tries a second apart.
      "for try in $(seq 1 30); do",
      "got=\"$(docker exec other-web node -e \"fetch('http://127.0.0.1:3000/api/health/ready', { headers: {",
      "authorization: 'Bearer ' + process.env.HEALTHCHECK_API_TOKEN } }).then((r) => console.log(r.status),",
      "() => console.log('none'))\")\"",
      'if [ "$got" != none ]; then break; fi',
      'if [ "$try" -eq 30 ]; then echo "the web app did not answer in 30 tries" >&2; exit 1; fi',
      "sleep 1",
      "done",
      'echo "readiness answers $got, 503 expected"',
      'test "$got" = 503',
      'docker logs other-web > "$dir/other-web.log" 2>&1',
      'test "$(grep -c \'"component":"readiness","probe":"database","code":"P1011"\' "$dir/other-web.log")" -ge 1',
      "docker rm -f other-web",
    ]);
    // The web app's wait is its first start's, tries and interval.
    const first = run("Start the web app behind the front");
    expect(first).toEqual(expect.arrayContaining(["for try in $(seq 1 30); do", "sleep 1"]));
  });

  it("still recovers from the outage, and the web app's connections since are encrypted", () => {
    expect(run(OUTAGE).slice(-4)).toEqual([...ROWS, SAME]);
  });

  it("has the migration image fail unless its own connection is encrypted", () => {
    const sql = raw("tests/production/own-connection-tls.sql").split("\n").filter((line) => !line.startsWith("-- "));
    expect(sql).toEqual([
      "DO $$",
      "BEGIN",
      "  IF (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) IS NOT TRUE THEN",
      "    RAISE EXCEPTION 'this connection is not encrypted';",
      "  END IF;",
      "END",
      "$$;",
      "",
    ]);
  });
});

describe("the web image", () => {
  const file = "apps/web/Dockerfile";

  it("builds the standalone server once, with NODE_ENV unset, so production sends HSTS", () => {
    expect(raw("apps/web/next.config.mjs")).toMatch(/^\s*output: "standalone",$/m);
    const runs = ofKind(instructions(file), "RUN");
    expect(runs.filter((l) => /\b(?:pnpm|npm|npx|yarn|next)\b[^&|;]*\bbuild\b/.test(l))).toEqual([
      "RUN env -u NODE_ENV pnpm --filter @app/web build",
    ]);
    expect(runs.filter((l) => l.includes("NODE_ENV="))).toEqual([]);
  });

  it("has its smoke check that the image optimizer is off", () => {
    expect(raw("apps/web/next.config.mjs")).toMatch(/^\s*images: \{ unoptimized: true \},$/m);
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "web-image");
    const lines = ci.split(/\r?\n/).slice(job.first, job.last);
    expect(lines.filter((line) => line.includes("/_next/image")).map((line) => line.trim())).toEqual([
      "const image = await fetch(`${base}/_next/image?url=%2Ffavicon.ico&w=64&q=75`);",
      "check(image.status === 404, `/_next/image answers ${image.status}`);",
    ]);
  });

  it("has its smoke check that every script of a 404 carries its answer's nonce (ADR-0188)", () => {
    expect(raw("apps/web/src/app/layout.tsx")).toMatch(/^export const dynamic = "force-dynamic";$/m);
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "web-image");
    const lines = ci.split(/\r?\n/).slice(job.first, job.last).map((line) => line.trim());
    expect(lines.filter((line) => /\bmissing(?:Nonce|Scripts)?\b|\bnonced\b/.test(line))).toEqual([
      "const missing = await fetch(`${base}/no-such-page`);",
      "const missingNonce = /'nonce-([^']+)'/.exec(missing.headers.get(\"content-security-policy\") ?? \"\")?.[1];",
      "const missingScripts = (await missing.text()).match(/<script\\b[^>]*>/g) ?? [];",
      "check(missing.status === 404, `an unknown page answers ${missing.status}`);",
      'check(missingNonce !== undefined, "the 404 page\'s policy carries a nonce");',
      "const nonced = missingScripts.filter((script) => script.includes(` nonce=\"${missingNonce}\"`)).length;",
      "check(missingScripts.length > 0, `the 404 page has ${missingScripts.length} scripts`);",
      "check(nonced === missingScripts.length, `${nonced} of the 404 page's scripts carry its nonce`);",
    ]);
  });

  it("has its smoke check that /_next and the icon send the API policy once (ADR-0188 Decision 4)", () => {
    // The configuration's own value, which the probe names.
    expect(raw("apps/web/fixed-headers.mjs")).toContain(
      "export const API_POLICY = \"default-src 'none'; frame-ancestors 'none'; sandbox\";",
    );
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "web-image");
    const lines = ci.split(/\r?\n/).slice(job.first, job.last).map((line) => line.trim());
    const start = lines.indexOf('for (const path of ["/_next", "/_next/nothing", "/favicon.ico"]) {');
    expect(lines.slice(start, start + 6)).toEqual([
      'for (const path of ["/_next", "/_next/nothing", "/favicon.ico"]) {',
      "const unmatched = await fetch(`${base}${path}`);",
      'const sent = unmatched.headers.get("content-security-policy");',
      "check(unmatched.status === 404, `${path} answers ${unmatched.status}`);",
      "check(sent === \"default-src 'none'; frame-ancestors 'none'; sandbox\", `${path} sends the policy ${sent}`);",
      "}",
    ]);
  });

  it("has its smoke check that a redirect is a path, asked through another host name (RD-10b)", () => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "web-image");
    const lines = ci.split(/\r?\n/).slice(job.first, job.last).map((line) => line.trim());
    const start = lines.indexOf("const logout = await new Promise((resolve, reject) => {");
    expect(lines.slice(start, start + 9)).toEqual([
      "const logout = await new Promise((resolve, reject) => {",
      'const headers = { host: "app.rd10.test", origin: "https://app.rd10.test" };',
      'request(`${base}/api/auth/logout`, { method: "POST", headers }, resolve).on("error", reject).end();',
      "});",
      "logout.resume();",
      "check(logout.statusCode === 303, `sign-out answers ${logout.statusCode}`);",
      'check(logout.headers.location === "/login", `sign-out\'s Location is ${logout.headers.location}`);',
      'const cookie = String(logout.headers["set-cookie"] ?? "");',
      'check(/^rev_session=;/.test(cookie), "sign-out deletes the session cookie");',
    ]);
    expect(lines.filter((line) => /\blogout\b/.test(line))).toHaveLength(6);
    expect(lines.filter((line) => line.includes("node:http"))).toEqual(['import { request } from "node:http";']);
  });

  it("serves with a stand-in address holding the three TLS parameters a production start requires (C-10)", () => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "web-image");
    const lines = ci.split(/\r?\n/).slice(job.first, job.last).map((line) => line.trim());
    expect(lines.filter((line) => line.startsWith("tls="))).toEqual([
      "tls='sslmode=require&sslaccept=strict&sslcert=/etc/ssl/certs/ca-certificates.crt'",
    ]);
    // The address is compared as a boolean, so it is never printed; the bundle exists in the image (its Dockerfile).
    const at = lines.findIndex((line) => line.startsWith('echo "DATABASE_URL='));
    const form = /^echo "DATABASE_URL=postgresql:\/\/rd10:[^@]+@127\.0\.0\.1:1\/rd10\?\$tls"$/;
    expect(lines.filter((line) => line.startsWith('echo "DATABASE_URL=')).map((line) => form.test(line))).toEqual([
      true,
    ]);
    expect(at).toBeGreaterThan(lines.findIndex((line) => line.startsWith("tls=")));
    expect(raw("apps/web/Dockerfile")).toContain(" && test -s /etc/ssl/certs/ca-certificates.crt");
  });

  it("has its smoke check that an unknown failure leaves one line, with nothing typed or secret", () => {
    const ci = raw(WORKFLOW);
    const job = readJob(ci, "web-image");
    const lines = ci.split(/\r?\n/).slice(job.first, job.last).map((line) => line.trim());
    const start = lines.indexOf('const signIn = await new Promise((resolve, reject) => {');
    expect(lines.slice(start, start + 14)).toEqual([
      'const signIn = await new Promise((resolve, reject) => {',
      'const headers = {',
      'host: "app.rd10.test",',
      'origin: "https://app.rd10.test",',
      '"x-forwarded-for": "203.0.113.7",',
      '"content-type": "application/x-www-form-urlencoded",',
      '};',
      'const typed = "email=rd10-typed%40rd10.test&password=rd10-typed-canary";',
      'request(`${base}/api/auth/login`, { method: "POST", headers }, resolve).on("error", reject).end(typed);',
      '});',
      'signIn.resume();',
      'check(signIn.statusCode === 303, `sign-in answers ${signIn.statusCode}`);',
      'const refused = signIn.headers.location;',
      "check(refused === \"/login?error=Sign+in+failed\", `sign-in's Location is ${refused}`);",
    ]);
    // Read once the server's log is written, never printing a stand-in (ADR-0177).
    const greps = lines.indexOf(
      "line=\"$(grep '\"component\":\"request\"' \"$RUNNER_TEMP/web.log\"" +
        " | grep '\"route\":\"POST /api/auth/login\"')\"",
    );
    expect(greps).toBeGreaterThan(lines.indexOf('docker logs web > "$RUNNER_TEMP/web.log" 2>&1'));
    expect(lines.slice(greps, greps + 18)).toEqual([
      "line=\"$(grep '\"component\":\"request\"' \"$RUNNER_TEMP/web.log\"" +
        " | grep '\"route\":\"POST /api/auth/login\"')\"",
      "test \"$(printf '%s\\n' \"$line\" | grep -c .)\" -eq 1",
      "printf '%s' \"$line\" | grep -q '\"errorName\":\"RateLimiterUnavailable\"'",
      "printf '%s' \"$line\" | grep -q '\"causeName\":\"PrismaClientInitializationError\"'",
      "# Each typed value as sent or as read (rd10-typed%40… and rd10-typed@…), and the client's address.",
      'for sent in rd10-typed 203.0.113.7; do',
      'if grep -qF "$sent" "$RUNNER_TEMP/web.log"; then echo "A value sent reached the log" >&2; exit 1; fi',
      'done',
      'for name in SESSION_SECRET HEALTHCHECK_API_TOKEN STORAGE_SIGNING_SECRET MFA_SECRET_KEY SMTP_PASSWORD; do',
      'value="$(sed -n "s/^$name=//p" "$settings")"; test -n "$value"',
      'if grep -qF "$value" "$RUNNER_TEMP/web.log"; then echo "$name reached the log" >&2; exit 1; fi',
      'done',
      "password=\"$(sed -n 's|^DATABASE_URL=postgresql://rd10:\\([0-9a-f]*\\)@.*|\\1|p' \"$settings\")\"",
      'test -n "$password"',
      'if grep -qF "$password" "$RUNNER_TEMP/web.log"; then',
      'echo "The database password reached the log" >&2',
      'exit 1',
      'fi',
    ]);
  });

  it("installs from the lockfile alone, offline after fetching it", () => {
    const installs = ofKind(instructions(file), "RUN").filter((l) =>
      /\b(?:pnpm|npm|yarn)\b (?:i|install|add|fetch)\b/.test(l),
    );
    expect(installs).toEqual(["RUN pnpm fetch --frozen-lockfile", "RUN pnpm install --frozen-lockfile --offline"]);
  });

  it("refuses a .env that Prisma reads or Next.js copies, and needs Prisma's OpenSSL 3 engine alone", () => {
    const text = instructions(file).join("\n");
    expect(text).toContain("for f in .env packages/database/.env packages/database/prisma/.env apps/web/.env*;");
    expect(text).toContain("-name 'libquery_engine-debian-openssl-3.0.x.so.node' | grep -q . && !");
    expect(text).toContain("-name 'libquery_engine-debian-openssl-1.1.x.so.node' | grep -q . ; } || {");
  });

  it("refuses a production start that widens what Node.js trusts, by the schema's three lines (ADR-0184)", () => {
    const job = readJob(raw(WORKFLOW), "web-image");
    const names = job.steps.map((s) => s.fields.get("name") ?? "");
    const at = names.indexOf("Refuse it with settings that widen what Node.js trusts");
    expect(at).toBe(names.indexOf("Refuse it with NEXT_PHASE naming the build") + 1);
    const step = job.steps[at];
    const refused = (name: string): string =>
      `grep -qF "  - ${name}: ${name} must not be set in production: " "$RUNNER_TEMP/trust.log"`;
    expect([step?.fields.get("timeout-minutes"), step?.fields.get("run")]).toEqual([
      "2",
      [
        "# The schema reads these once its required settings are there: three random stand-ins, masked.",
        "umask 077",
        'required="$RUNNER_TEMP/required.env"',
        "for name in SESSION_SECRET HEALTHCHECK_API_TOKEN STORAGE_SIGNING_SECRET; do",
        '  value="$(openssl rand -hex 32)"',
        '  echo "::add-mask::$value"',
        '  echo "$name=$value" >> "$required"',
        "done",
        "set +e",
        "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \\",
        '  --env-file "$required" -e NODE_OPTIONS=--use-openssl-ca -e NODE_USE_SYSTEM_CA=1 -e OPENSSL_CONF=/x \\',
        '  vtavision-web:ci > "$RUNNER_TEMP/trust.log" 2>&1',
        "code=$?",
        "set -e",
        'cat "$RUNNER_TEMP/trust.log"',
        'test "$code" -eq 1',
        refused("NODE_OPTIONS"),
        refused("NODE_USE_SYSTEM_CA"),
        refused("OPENSSL_CONF"),
      ].join("\n"),
    ]);
  });

  it("runs a stage of exactly ADR-0175 Decision 5", () => {
    expect(finalStage(file)).toEqual([
      `FROM node:22-trixie-slim@${DIGEST} AS runtime`,
      NO_NPM,
      [
        "RUN apt-get -o Acquire::Retries=3 update",
        "&& apt-get -o Acquire::Retries=3 install --yes --no-install-recommends ca-certificates",
        "&& rm -rf /var/lib/apt/lists/* && test -s /etc/ssl/certs/ca-certificates.crt",
      ].join(" "),
      [
        "ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000",
        "SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt SSL_CERT_DIR=/etc/ssl/certs",
      ].join(" "),
      "WORKDIR /app",
      "COPY --from=build /repo/apps/web/.next/standalone ./",
      "COPY --from=build /repo/apps/web/.next/static ./apps/web/.next/static",
      "USER 1000:1000",
      "EXPOSE 3000",
      'ENTRYPOINT ["/usr/bin/env", "-u", "NEXT_PHASE", "node", "apps/web/server.js"]',
    ]);
    expect(ofKind(instructions(file), "ENTRYPOINT")).toHaveLength(1);
    expect(ofKind(instructions(file), "CMD")).toEqual([]);
  });
});

/**
 * The names the worker's bundle may not hold (PT-15b1, ADR-0246; C-15): the image library, mail sender and S3 client
 * that `@app/storage`'s root re-exports, then packages/video-providers' own provider classes, provider hosts and the
 * test provider's kit's exports, in the Dockerfile's order.
 */
const BUNDLE_REFUSED = [
  "sharp",
  "nodemailer",
  "@aws-sdk",
  "WaveSpeedVideoProvider",
  "FalH3MaxSubmissionProvider",
  "FalQueueCompletionStatusSource",
  "FalProviderOutputByteSource",
  "FetchHttpClient",
  "queue.fal.run",
  "fal.media",
  "fake-provider.internal",
  "FakeVideoProvider",
  "fakePredictionIdFor",
  "createFakeRouteKit",
  "createFakeClipStudio",
  "FAKE_ROUTE_VERSION",
  "FAKE_VIDEO_MODEL_ID",
  "FAKE_VIDEO_MODEL_KEY",
];

/** The two `RUN` refusals the ops build stage opens with, word for word (S15). */
const BUILD_REFUSALS = [
  [
    "RUN for f in .env packages/database/.env packages/database/prisma/.env; do",
    'if [ -e "$f" ]; then echo "refusing to build: $f exists" >&2; exit 1; fi; done',
  ].join(" "),
  [
    "RUN { find node_modules/.pnpm -path '*/.prisma/client/*' -name 'libquery_engine-debian-openssl-3.0.x.so.node'",
    "| grep -q . && ! find node_modules/.pnpm -path '*/.prisma/client/*'",
    "-name 'libquery_engine-debian-openssl-1.1.x.so.node' | grep -q . ; }",
    '|| { echo "refusing to build: no debian-openssl-3.0.x engine alone (build linux/amd64)" >&2; exit 1; }',
  ].join(" "),
];

/** The client's one folder, assembled into `/out` as the ops build does. */
const CLIENT_FOLDER = [
  "RUN mkdir -p /out/node_modules/.pnpm /out/node_modules/@prisma && set -- node_modules/.pnpm/@prisma+client@* &&",
  'if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then echo "refusing to build: @prisma+client@* is not one folder" >&2;',
  'exit 1; fi && cp -a "$1" /out/node_modules/.pnpm/ && test -L "/out/node_modules/.pnpm/${1##*/}/node_modules/prisma"',
  '&& rm "/out/node_modules/.pnpm/${1##*/}/node_modules/prisma"',
  '&& ln -s "../.pnpm/${1##*/}/node_modules/@prisma/client" /out/node_modules/@prisma/client',
  "&& find /out -name '*.ts' -delete",
].join(" ");

/** The worker's bundle stage, instruction by instruction (PT-15b1, ADR-0246). */
const BUNDLE_STAGE = [
  "FROM media-test AS bundle",
  ...BUILD_REFUSALS,
  "RUN pnpm --filter @app/worker exec esbuild src/main.ts --bundle --platform=node --format=esm --target=node22 " +
    "--external:@prisma/client --outfile=/out/worker.mjs",
  CLIENT_FOLDER,
  [
    `RUN cd /out && for name in ${BUNDLE_REFUSED.join(" ")}; do`,
    'if grep -qF -- "$name" worker.mjs; then echo "refusing to build: the bundle names $name" >&2; exit 1; fi; done',
    "&& { test \"$(grep -oF 'api.wavespeed.ai' worker.mjs | wc -l)\" -eq 1",
    "&& test \"$(grep -F 'api.wavespeed.ai' worker.mjs | sed 's/^ *//')\" =",
    "'WAVESPEED_API_BASE_URL: absoluteUrl.default(\"https://api.wavespeed.ai/api/v3\"),' ; }",
    "|| { echo \"refusing to build: api.wavespeed.ai is not the schema default's alone\" >&2; exit 1; }",
    "&& { test \"$(sed 's/^ *//' worker.mjs | grep -cxF 'const ambient = process.env.NODE_ENV === \"production\";')\"",
    "-eq 1 && test \"$(sed 's/^ *//' worker.mjs | grep -cxF 'const ambient = process.env.NODE_ENV;')\" -eq 1",
    "&& ! grep -qE 'process\\.env(\\.NODE_ENV|\\[[^]]*NODE_ENV[^]]*\\]) *(\\|\\||\\?\\?|&&)?=($|[^=])' worker.mjs ; }",
    '|| { echo "refusing to build: the bundle fixes NODE_ENV" >&2; exit 1; }',
  ].join(" "),
  [
    'RUN cd /out && { node worker.mjs > /tmp/bare-run.log 2>&1; test "$?" -eq 2; }',
    '&& test "$(grep -c . /tmp/bare-run.log)" -eq 1',
    "&& grep -qF '\"message\":\"worker arguments refused\"' /tmp/bare-run.log",
    '|| { echo "refusing to build: a bare run of the bundle is not the arguments refusal" >&2; exit 1; }',
  ].join(" "),
];

/** The ops runtime's lines the worker's repeats (PT-15b2, ADR-0247): `ca-certificates` and three names. */
const RUNTIME_CERTIFICATES = [
  [
    "RUN apt-get -o Acquire::Retries=3 update",
    "&& apt-get -o Acquire::Retries=3 install --yes --no-install-recommends ca-certificates",
    "&& rm -rf /var/lib/apt/lists/* && test -s /etc/ssl/certs/ca-certificates.crt",
  ].join(" "),
  "ENV NODE_ENV=production SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt SSL_CERT_DIR=/etc/ssl/certs",
];

/** Every non-test TypeScript file under `dir`, by its path from the repository's root. */
function sources(dir: string): string[] {
  return readdirSync(join(REPO_ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") && !entry.name.includes(".test.") ? [path] : [];
  });
}

/** The three TLS parameters a production database address must hold (C-10), as the worker-image job writes them. */
const FAKE_TLS = "sslmode=require&sslaccept=strict&sslcert=/etc/ssl/certs/ca-certificates.crt";

/**
 * The complete, fake production environment the worker-image job writes for its third refusal (PT-15b2, ADR-0247),
 * line by line: an address nothing listens on, a bucket no one owns and the start check's own tests' numbers.
 */
const FAKE_PRODUCTION = [
  'echo "DATABASE_URL=postgresql://ci_worker@127.0.0.1:9/pt15b2?$tls"',
  "echo 'GOOGLE_CLOUD_STORAGE_BUCKET=ci-pt15b2-objects'",
  "echo 'LOG_LEVEL=warn'",
  "echo 'RECONCILIATION_WINDOW_MS=3600000'",
  "echo 'STALE_SUBMITTING_AFTER_MS=900000'",
  "echo 'WORKER_PASS_ITEMS=3'",
  "echo 'MEDIA_VALIDATION_LEASE_MS=600000'",
  "echo 'MEDIA_VALIDATION_RETRY_DELAY_MS=60000'",
  "echo 'COMPOSITION_LEASE_MS=3600000'",
  "echo 'COMPOSITION_RETRY_DELAY_MS=120000'",
  "echo 'DELIVERABLE_VALIDATION_LEASE_MS=1200000'",
  "echo 'DELIVERABLE_VALIDATION_RETRY_DELAY_MS=180000'",
];

/** The names a start with no settings must report, three to a line, as the job lists them: the schema's own. */
const REQUIRED_LINES = [0, 3, 6].map((at) => {
  const names = WORKER_REQUIRED_NUMBERS.slice(at, at + 3).join(" ");
  return at === 0 ? `required='${names}` : at === 6 ? `  ${names}'` : `  ${names}`;
});

describe("the worker image", () => {
  const file = "apps/worker/Dockerfile";
  const lines = (...text: string[]): string => text.join("\n");
  const words = (...text: string[]): string => text.join(" ");

  it("is exactly ADR-0176's three stages and the bundle's, then the image that runs it (ADR-0246, ADR-0247)", () => {
    expect(instructions(file)).toEqual([
      `FROM node:22-trixie-slim@${DIGEST} AS ffmpeg`,
      [
        "RUN apt-get -o Acquire::Retries=3 update",
        "&& apt-get -o Acquire::Retries=3 install --yes --no-install-recommends ffmpeg",
        "&& rm -rf /var/lib/apt/lists/*",
      ].join(" "),
      "FROM ffmpeg AS media-test",
      "ENV CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0",
      "WORKDIR /repo",
      "RUN corepack enable",
      "COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./",
      "RUN pnpm fetch --frozen-lockfile",
      "COPY . .",
      "RUN pnpm install --frozen-lockfile --offline",
      'CMD ["node_modules/.bin/vitest", "run", "--config", "vitest.media.config.ts"]',
      ...BUNDLE_STAGE,
      "FROM ffmpeg AS runtime",
      NO_NPM,
      ...RUNTIME_CERTIFICATES,
      "COPY --from=bundle /out /app",
      "COPY assets/disclosure/layer-v1-*.png /app/assets/disclosure/",
      "COPY apps/worker/image/disclosure-layers.sha256 /app/assets/disclosure.sha256",
      "COPY apps/worker/image/check.sh /usr/local/bin/worker-image-check",
      "USER 1000:1000",
      'ENTRYPOINT ["node", "/app/worker.mjs"]',
    ]);
  });

  it("runs the bundle by its entrypoint, no CMD or WORKDIR, with the ops runtime's certificates and names", () => {
    const last = finalStage(file);
    expect(ofKind(last, "ENTRYPOINT")).toEqual(['ENTRYPOINT ["node", "/app/worker.mjs"]']);
    expect(ofKind(last, "CMD")).toEqual([]);
    expect(ofKind(last, "WORKDIR")).toEqual([]);
    expect(ofKind(last, "ENV").flatMap(envNames)).toEqual(["NODE_ENV", "SSL_CERT_FILE", "SSL_CERT_DIR"]);
    const ops = finalStage("apps/ops/Dockerfile");
    for (const line of RUNTIME_CERTIFICATES) expect(ops).toContain(line);
    const installed = ofKind(instructions(file), "RUN").flatMap((l) => {
      return /apt-get\b.* install --yes --no-install-recommends (.+?) &&/.exec(l)?.[1] ?? [];
    });
    expect(installed).toEqual(["ffmpeg", "ca-certificates"]);
    expect(instructions(file).filter((l) => /postgres|psql/i.test(l))).toEqual([]);
    // Absolute paths, so no working directory is needed: the images' directory the start check reads is where the
    // image copies them, and the two programs the pass launches are those CI's job finds.
    const directory = 'export const WORKER_DISCLOSURE_DIRECTORY = "/app/assets/disclosure";';
    expect(raw("apps/worker/src/production/start-check.ts").split("\n").filter((l) => l === directory)).toHaveLength(1);
    expect([PRODUCTION_COMPOSE_PROGRAM, PRODUCTION_PROBE_PROGRAM]).toEqual(["/usr/bin/ffmpeg", "/usr/bin/ffprobe"]);
  });

  it("bundles as the ops build does: its two refusals and the client's folder word for word, nothing fixed", () => {
    const ops = instructions("apps/ops/Dockerfile");
    for (const line of [...BUILD_REFUSALS, CLIENT_FOLDER]) expect(ops).toContain(line);
    const stage = instructions(file).join("\n");
    expect(stage).not.toMatch(/--minify|--define|--inject|--banner|--footer/);
    // The image takes the bundle stage's /out whole, and nothing else from another stage (PT-15b2).
    expect(finalStage(file).filter((line) => line.includes("--from"))).toEqual(["COPY --from=bundle /out /app"]);
  });

  it("refuses in its bundle every provider class and host and the test kit's exports, by exact name", () => {
    const root = "packages/video-providers/src";
    const files = sources(root).map((path) => ({ path, text: raw(path) }));
    const named = (pattern: RegExp, paths: RegExp): string[] =>
      files
        .filter(({ path }) => paths.test(path))
        .flatMap(({ text }) => [...text.matchAll(pattern)].map((m) => m[1] ?? ""));
    const classes = named(/^export class (\w+)/gm, /\/(?:wavespeed|fal|fake)\/|\/http\.ts$/);
    const kit = named(/^export (?:class|function|const) (\w+)/gm, /\/fake\//);
    // Any quote and either scheme; a host kept in a constant without one is caught only as a `*_HOST` constant.
    const hosts = [...named(/["'`]https?:\/\/([\w.-]+)/g, /./), ...named(/_HOST = ["'`]([\w.-]+)/g, /./)];
    expect(new Set([...classes, ...kit, ...hosts])).toEqual(new Set(BUNDLE_REFUSED.slice(3)));
    expect(BUNDLE_REFUSED.filter((name) => /^(?:wavespeed|fal|fake)$/i.test(name))).toEqual([]);
    // The text the check admits or requires, each one line in the source it comes from.
    const lineOf = (path: string, text: string): number =>
      raw(path)
        .split("\n")
        .filter((line) => line.trim() === text).length;
    const schemaDefault = 'WAVESPEED_API_BASE_URL: absoluteUrl.default("https://api.wavespeed.ai/api/v3"),';
    expect(lineOf("packages/shared/src/env.ts", schemaDefault)).toBe(1);
    const checked = 'const ambient = process.env.NODE_ENV === "production";';
    expect(lineOf("apps/worker/src/production/start-check.ts", checked)).toBe(1);
    expect(lineOf("apps/worker/src/production/store.ts", "const ambient = process.env.NODE_ENV;")).toBe(1);
  });

  it("leaves exactly the required lines out of its context, so every media suite reaches the stage", () => {
    const ignores = raw(`${file}.dockerignore`)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(ignores).toEqual(REQUIRED_IGNORES);
  });

  it("checks FFmpeg's series and libx264, then the images, word for word, from a file Git keeps executable", () => {
    expect(statSync(join(REPO_ROOT, "apps/worker/image/check.sh")).mode & 0o111).toBe(0o111);
    const text = raw("apps/worker/image/check.sh").split("\n");
    expect(text.slice(0, 1)).toEqual(["#!/bin/sh"]);
    // Comments may change; every other line is held, so none is piped, loosened or skipped.
    expect(text.filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))).toEqual([
      "set -eu",
      'series="7.1"',
      'list="/app/assets/disclosure.sha256"',
      "nl='",
      "'",
      "refuse() {",
      '  echo "worker-image-check: refused: $1" >&2',
      "  exit 1",
      "}",
      "check_series() {",
      '  out=$("$1" -hide_banner -version) || refuse "$1 -version failed"',
      '  first=${out%%"$nl"*}',
      '  echo "$first"',
      '  case "$first" in',
      '    "$1 version $series."* | "$1 version $series-"*) ;;',
      '    *) refuse "$1 is not of the series $series" ;;',
      "  esac",
      "}",
      "check_series ffmpeg",
      "check_series ffprobe",
      'encoders=$(ffmpeg -hide_banner -encoders) || refuse "ffmpeg -encoders failed"',
      'case "$encoders" in',
      '  *"$nl "??????" libx264 "*) echo "libx264: listed" ;;',
      '  *) refuse "ffmpeg lists no libx264 encoder" ;;',
      "esac",
      'sha256sum --check --strict "$list" || refuse "a disclosure image does not match $list"',
      "listed=0",
      "while IFS= read -r line; do",
      "  listed=$((listed + 1))",
      'done < "$list"',
      "found=0",
      "for entry in /app/assets/disclosure/* /app/assets/disclosure/.[!.]* /app/assets/disclosure/..?*; do",
      '  if [ -e "$entry" ] || [ -L "$entry" ]; then found=$((found + 1)); fi',
      "done",
      '[ "$found" -eq "$listed" ] || refuse "/app/assets/disclosure holds $found entries, $list names $listed"',
      'echo "worker-image-check: passed"',
    ]);
  });

  /** A stand-in for `ffmpeg` or `ffprobe`: the first line of `-version`, and `-encoders` with these names. */
  const tool = (name: string, version: string, encoders: readonly string[]): string =>
    lines(
      "#!/bin/sh",
      'case "$2" in',
      `  -version) echo '${name} version ${version} Copyright (c) 2000-2025 the FFmpeg developers' ;;`,
      `  -encoders) printf '%s\\n' 'Encoders:' ' V..... = Video' ' ------' ${encoders
        .map((one) => `' V....D ${one.padEnd(20)} libx264 H.264 / AVC (codec h264)'`)
        .join(" ")} ;;`,
      "  *) exit 1 ;;",
      "esac",
      "",
    );

  interface CheckResult {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
  }

  interface CheckRun {
    readonly ffmpeg?: string;
    readonly ffprobe?: string;
    readonly encoders?: readonly string[];
    readonly change?: (images: string) => void;
  }

  /** check.sh with `/app` moved under a temporary folder, run by `/bin/sh` against stand-in tools. */
  function runCheck(run: CheckRun): CheckResult {
    const root = mkdtempSync(join(tmpdir(), "worker-image-check-"));
    try {
      const ffmpeg = run.ffmpeg ?? "7.1.2-0+deb13u1";
      const encoders = run.encoders ?? ["libx264", "libx264rgb"];
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "bin/ffmpeg"), tool("ffmpeg", ffmpeg, encoders), { mode: 0o755 });
      writeFileSync(join(root, "bin/ffprobe"), tool("ffprobe", run.ffprobe ?? ffmpeg, []), { mode: 0o755 });
      const images = join(root, "app/assets/disclosure");
      mkdirSync(images, { recursive: true });
      for (const asset of DISCLOSURE_LAYER_ASSETS) {
        copyFileSync(join(REPO_ROOT, "assets/disclosure", asset.fileName), join(images, asset.fileName));
      }
      const moved = (text: string): string => text.replaceAll("/app/", `${root}/app/`);
      const list = raw("apps/worker/image/disclosure-layers.sha256");
      writeFileSync(join(root, "app/assets/disclosure.sha256"), moved(list));
      writeFileSync(join(root, "check.sh"), moved(raw("apps/worker/image/check.sh")));
      run.change?.(images);
      const result = spawnSync("/bin/sh", [join(root, "check.sh")], {
        encoding: "utf8",
        env: { PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, LC_ALL: "C" },
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("passes FFmpeg 7.1 with libx264 and the six images, run against stand-ins", () => {
    const result = runCheck({});
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n")).toEqual([
      "ffmpeg version 7.1.2-0+deb13u1 Copyright (c) 2000-2025 the FFmpeg developers",
      "ffprobe version 7.1.2-0+deb13u1 Copyright (c) 2000-2025 the FFmpeg developers",
      "libx264: listed",
      ...DISCLOSURE_LAYER_ASSETS.map((asset) =>
        expect.stringContaining(`/app/assets/disclosure/${asset.fileName}: OK`),
      ),
      "worker-image-check: passed",
      "",
    ]);
  });

  const first = DISCLOSURE_LAYER_ASSETS[0]?.fileName ?? "";
  it.each<[string, CheckRun, string]>([
    ["FFmpeg 6.1.1", { ffmpeg: "6.1.1-3ubuntu5" }, "ffmpeg is not of the series 7.1"],
    ["FFmpeg 7.10.1", { ffmpeg: "7.10.1" }, "ffmpeg is not of the series 7.1"],
    ["an ffprobe of another series", { ffprobe: "6.1.1" }, "ffprobe is not of the series 7.1"],
    ["libx264rgb alone", { encoders: ["libx264rgb"] }, "ffmpeg lists no libx264 encoder"],
    ["a changed image", { change: (images) => appendFileSync(join(images, first), "\n") }, "does not match"],
    ["a missing image", { change: (images) => rmSync(join(images, first)) }, "does not match"],
    ["a seventh image", { change: (images) => writeFileSync(join(images, "layer-v1-640x360.png"), "") }, "holds 7"],
    ["a dotfile", { change: (images) => writeFileSync(join(images, ".hidden"), "") }, "holds 7 entries"],
  ])("refuses %s with exit code 1, run against stand-ins", (_, run, reason) => {
    const result = runCheck(run);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^worker-image-check: refused: /m);
    expect(result.stderr).toContain(reason);
    expect(result.stdout).not.toContain("worker-image-check: passed");
  });

  it("pins each disclosure image by DISCLOSURE_LAYER_ASSETS, line for line, as the files really are", () => {
    const text = raw("apps/worker/image/disclosure-layers.sha256").split("\n");
    expect(text.at(-1)).toBe("");
    expect(text.slice(0, -1)).toEqual(
      DISCLOSURE_LAYER_ASSETS.map((asset) => `${asset.sha256}  /app/assets/disclosure/${asset.fileName}`),
    );
    for (const asset of DISCLOSURE_LAYER_ASSETS) {
      const bytes = readFileSync(join(REPO_ROOT, "assets/disclosure", asset.fileName));
      expect(`${asset.fileName}: ${createHash("sha256").update(bytes).digest("hex")}`).toBe(
        `${asset.fileName}: ${asset.sha256}`,
      );
    }
    // The image copies `layer-v1-*.png`: exactly the listed files, and only they, match it.
    const names = DISCLOSURE_LAYER_ASSETS.map((asset) => asset.fileName);
    expect(names.filter((name) => !/^layer-v1-[^/]*\.png$/.test(name))).toEqual([]);
    const copied = readdirSync(join(REPO_ROOT, "assets/disclosure")).filter((name) => /^layer-v1-.*\.png$/.test(name));
    expect(copied.sort()).toEqual([...names].sort());
  });

  it("is held step by step, word for word, in the worker-image job", () => {
    const job = readJob(raw(WORKFLOW), "worker-image");
    const build = (target: string, tag: string): string =>
      words(
        "docker buildx build --provenance=false --load --platform linux/amd64 -f apps/worker/Dockerfile",
        ...(target === "" ? [] : [`--target ${target}`]),
        '--label "org.opencontainers.image.revision=$REVISION"',
        `--tag ${tag} .`,
      );
    const layers = "docker image inspect -f '{{range .RootFS.Layers}}{{println .}}{{end}}'";
    const isolated = "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \\";
    const env = "docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' vtavision-worker:ci";
    const steps = job.steps.map((s) => [
      s.fields.get("name") ?? "",
      s.fields.get("timeout-minutes") ?? "",
      s.fields.get("run") ?? "",
    ]);
    expect(steps).toEqual([
      ["", "5", ""],
      ["Build the media suites' stage", "20", build("media-test", "vtavision-worker-media:ci")],
      [
        "Run the media suites against the image's FFmpeg",
        "15",
        lines(
          "docker run --rm --network none --entrypoint ffmpeg vtavision-worker-media:ci -hide_banner -version",
          "docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges vtavision-worker-media:ci",
        ),
      ],
      ["Build the worker's bundle", "10", build("bundle", "vtavision-worker-bundle:ci")],
      ["Build the worker image", "10", build("", "vtavision-worker:ci")],
      [
        "Check that both share the FFmpeg stage",
        "2",
        lines(
          `media="$(${layers} vtavision-worker-media:ci)"`,
          `worker="$(${layers} vtavision-worker:ci)"`,
          // The image's own six layers (ADR-0247): RUN twice, then COPY four times.
          "shared=\"$(printf '%s\\n' \"$worker\" | grep . | head -n -6)\"",
          "count=\"$(printf '%s\\n' \"$shared\" | grep -c .)\"",
          'test "$count" -ge 2',
          "test \"$(printf '%s\\n' \"$media\" | head -n \"$count\")\" = \"$shared\"",
        ),
      ],
      [
        "Check the image's user, files, entrypoint and environment",
        "3",
        lines(
          "test \"$(docker image inspect -f '{{.Config.User}}' vtavision-worker:ci)\" = \"1000:1000\"",
          `test "$(${isolated}`,
          '  --entrypoint id vtavision-worker:ci -u)" = "1000"',
          "test \"$(docker image inspect -f '{{json .Config.Entrypoint}}' vtavision-worker:ci)\" = \\",
          "  '[\"node\",\"/app/worker.mjs\"]'",
          "test \"$(docker image inspect -f '{{json .Config.Cmd}}' vtavision-worker:ci)\" = \"null\"",
          "test -z \"$(docker image inspect -f '{{.Config.WorkingDir}}' vtavision-worker:ci)\"",
          `names="$(${env})"`,
          "test \"$(printf '%s\\n' \"$names\" | sed 's/=.*//' | LC_ALL=C sort | paste -sd ' ')\" = \\",
          '  "NODE_ENV NODE_VERSION PATH SSL_CERT_DIR SSL_CERT_FILE YARN_VERSION"',
          "find_app() {",
          `  ${isolated}`,
          '    --entrypoint find vtavision-worker:ci /app "$@"',
          "}",
          "find_app /usr/local/bin/worker-image-check -maxdepth 5 -printf '%u:%g %m %y %p\\n'",
          "top=\"$(find_app -mindepth 1 -maxdepth 1 -printf '%y %P\\n')\"",
          "test \"$(printf '%s\\n' \"$top\" | LC_ALL=C sort)\" = " +
            "\"$(printf 'd assets\\nd node_modules\\nf worker.mjs')\"",
          "images=\"$(sed -E 's|^[0-9a-f]{64}  /app/|f |' apps/worker/image/disclosure-layers.sha256)\"",
          "assets=\"$(find_app -mindepth 1 -path '/app/assets*' -printf '%y %P\\n')\"",
          "test \"$(printf '%s\\n' \"$assets\" | LC_ALL=C sort)\" = \\",
          "  \"$(printf 'd assets\\nd assets/disclosure\\nf assets/disclosure.sha256\\n%s\\n' \"$images\"" +
            " | LC_ALL=C sort)\"",
          "nm=\"$(find_app -mindepth 2 -maxdepth 3 -path '/app/node_modules/*' ! -path '*/.pnpm/*'" +
            " -printf '%y %P\\n')\"",
          "test \"$(printf '%s\\n' \"$nm\" | LC_ALL=C sort)\" = \\",
          "  \"$(printf 'd node_modules/.pnpm\\nd node_modules/@prisma\\nl node_modules/@prisma/client')\"",
          "pkgs=\"$(find_app -mindepth 3 -maxdepth 3 -path '/app/node_modules/.pnpm/*' -printf '%y %f\\n')\"",
          "test \"$(printf '%s\\n' \"$pkgs\" | sed -E 's/@[0-9].*$//')\" = \"d @prisma+client\"",
          "peers=\"$(find_app -mindepth 5 -maxdepth 5 -path '/app/node_modules/.pnpm/*/node_modules/*'" +
            " -printf '%y %f\\n')\"",
          "test \"$(printf '%s\\n' \"$peers\" | LC_ALL=C sort)\" = \"$(printf 'd .prisma\\nd @prisma')\"",
          "test \"$(find_app -name 'libquery_engine*' -printf '%f\\n')\" =" +
            " \"libquery_engine-debian-openssl-3.0.x.so.node\"",
          "loose=\"$(find_app /usr/local/bin/worker-image-check ! -user 0 -o ! -group 0 -o ! -type l -perm /o=w)\"",
          "extra=\"$(find_app -name '*.ts' -o -path '*/node_modules/prisma' -o -path '*/.pnpm/prisma@*' \\",
          "  -o -name 'schema-engine*' -o -name migrations -o -name tsx -o -name 'tsx@*' -o -name apps)\"",
          'dead="$(find_app -xtype l)"',
          'if [ -n "$loose$extra$dead" ]; then',
          "  printf 'Not root-owned, or writable by others:\\n%s\\n' \"$loose\" >&2",
          "  printf 'TypeScript, CLI, migrations, tsx or app:\\n%s\\nDead link:\\n%s\\n' \"$extra\" \"$dead\" >&2",
          "  exit 1",
          "fi",
        ),
      ],
      [
        "Check the programs, the engine and the certificates",
        "2",
        lines(
          isolated,
          `  --entrypoint test vtavision-worker:ci -x ${PRODUCTION_COMPOSE_PROGRAM}`,
          isolated,
          `  --entrypoint test vtavision-worker:ci -x ${PRODUCTION_PROBE_PROGRAM}`,
          `engine="$(${isolated}`,
          "  --entrypoint find vtavision-worker:ci /app -type f -size +0 \\",
          "  -path '/app/node_modules/.pnpm/@prisma+client@*/node_modules/.prisma/client/libquery_engine-*')\"",
          'test "${engine##*/}" = "libquery_engine-debian-openssl-3.0.x.so.node"',
          `names="$(${env})"`,
          "printf '%s\\n' \"$names\" | grep -qxF 'SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt'",
          "printf '%s\\n' \"$names\" | grep -qxF 'SSL_CERT_DIR=/etc/ssl/certs'",
          isolated,
          "  --entrypoint sh vtavision-worker:ci -c 'test -s \"$SSL_CERT_FILE\" && test -d \"$SSL_CERT_DIR\"'",
        ),
      ],
      ["Run the image's check", "2", lines(isolated, "  --entrypoint worker-image-check vtavision-worker:ci")],
      [
        "Refuse each start offline",
        "3",
        lines(
          "worker() {",
          '  log="$RUNNER_TEMP/worker-$1.log"',
          "  shift",
          "  set +e",
          "  docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL" +
            " --security-opt no-new-privileges \\",
          '    "$@" > "$log" 2>&1',
          "  code=$?",
          "  set -e",
          '  cat "$log"',
          '  test "$(wc -l < "$log")" -eq 1',
          "}",
          "worker bare vtavision-worker:ci",
          'test "$code" -eq 2',
          `test "$(jq -c 'del(.time)' "$log")" = '{"severity":"ERROR","message":"worker arguments refused"}'`,
          "worker unset vtavision-worker:ci pass",
          'test "$code" -eq 4',
          `test "$(jq -c '.problems' "$log")" = '["ENVIRONMENT_INVALID","NO_PRODUCTION_ROUTE"]'`,
          ...REQUIRED_LINES,
          `test "$(jq -r '.variables[]' "$log" | paste -sd ' ')" = "$(echo $required)"`,
          `tls='${FAKE_TLS}'`,
          "{",
          ...FAKE_PRODUCTION.map((line) => `  ${line}`),
          '} > "$RUNNER_TEMP/worker.env"',
          'worker complete --env-file "$RUNNER_TEMP/worker.env" vtavision-worker:ci pass',
          'test "$code" -eq 4',
          `test "$(jq -c '.problems' "$log")" = '["NO_PRODUCTION_ROUTE"]'`,
          `line="$(jq -c 'del(.time)' "$log")"`,
          `refused='{"severity":"ERROR","message":"worker start refused",'`,
          `test "$line" = "$refused"'"problems":["NO_PRODUCTION_ROUTE"],"variables":[]}'`,
          `jq -e '.time | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\\\.[0-9]{3}Z$")' "$log"`,
          "while IFS= read -r setting; do",
          '  if printf \'%s\' "$line" | grep -qF -- "${setting#*=}"; then',
          '    echo "The run printed a value of its environment." >&2',
          "    exit 1",
          "  fi",
          'done < "$RUNNER_TEMP/worker.env"',
        ),
      ],
      [
        "Check /tmp as the image's user finds it",
        "2",
        lines(
          `test "$(${isolated}`,
          "  --entrypoint stat vtavision-worker:ci -c '%u:%g %a %n' /tmp)\" = \"0:0 1777 /tmp\"",
          "docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \\",
          "  --entrypoint sh vtavision-worker:ci -c 'touch /tmp/written && test \"$(stat -c %u /tmp/written)\" = 1000'",
        ),
      ],
      [
        "Print what the image holds",
        "2",
        lines(
          isolated,
          "  --entrypoint dpkg-query vtavision-worker:ci -W -f '${Package}\\t${Version}\\n'",
          isolated,
          "  --entrypoint node vtavision-worker:ci --version",
          "docker image inspect -f '{{.Size}} bytes' vtavision-worker:ci",
          "docker image inspect -f '{{json .Config.Labels}}' vtavision-worker:ci",
        ),
      ],
      ...scanSteps("vtavision-worker:ci"),
    ]);
  });

  it("sets aside as many top layers as the runtime stage's RUN, COPY and ADD lines make", () => {
    // ENV, USER and ENTRYPOINT make no layer under BuildKit; every other line of the stage is FROM.
    const stage = finalStage(file).slice(1);
    const layered = stage.filter((line) => ["RUN", "COPY", "ADD"].includes(keyword(line)));
    expect(stage.filter((line) => !layered.includes(line)).map(keyword)).toEqual(["ENV", "USER", "ENTRYPOINT"]);
    const step = readJob(raw(WORKFLOW), "worker-image").steps.find(
      (s) => s.fields.get("name") === "Check that both share the FFmpeg stage",
    );
    const counts = [...(step?.fields.get("run") ?? "").matchAll(/head -n -(\d+)\)/g)].map((m) => Number(m[1]));
    expect(counts).toEqual([layered.length]);
  });

  it("confines every run of the image, a writable root and a /tmp of Docker's own each for one purpose", () => {
    // Every run but the scanners' and the media stage's, which the steps above hold word for word.
    const runs = dockerCommands(readJob(raw(WORKFLOW), "worker-image"))
      .filter(({ sub, command }) => sub === "run" && !/"\$(?:SYFT|GRYPE)_PIN"|vtavision-worker-media:ci/.test(command))
      .map(({ command }) => command.slice(command.indexOf("docker run ")));
    expect(runs).toHaveLength(12);
    const confined = "docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges";
    for (const command of runs) {
      const flags = command.replace(" --read-only", "").replace(" --tmpfs /tmp", "");
      const widened = /--privileged|--cap-add|--user|\s-v\s|--volume|--mount|--network(?! none)|--net\b/.test(command);
      expect(`${command}: ${flags.startsWith(`${confined} `) && !widened}`).toBe(`${command}: true`);
    }
    // A writable root once, for the one write to /tmp; Docker's own /tmp only for the three refusals' one function.
    expect(runs.filter((command) => !command.includes(" --read-only "))).toEqual([
      "docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --entrypoint sh" +
        " vtavision-worker:ci -c 'touch /tmp/written && test \"$(stat -c %u /tmp/written)\" = 1000'",
    ]);
    expect(runs.filter((command) => command.includes("--tmpfs"))).toEqual([
      "docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges" +
        ' "$@" > "$log" 2>&1',
    ]);
  });

  it("writes a complete, fake production environment the worker's schema takes, as CI's file sets it", () => {
    // Every name the schema reads but NODE_ENV, which the image sets, and the emulator's endpoint, which production
    // refuses; each value as the job writes it. The start check's own test refuses it for want of a route alone.
    const settings = Object.fromEntries(
      FAKE_PRODUCTION.map((line) => /^echo ["'](\w+)=(.*)["']$/.exec(line) ?? []).map(([, name = "", value = ""]) => [
        name,
        value.replace("$tls", FAKE_TLS),
      ]),
    );
    expect(Object.keys(settings)).toEqual(
      WORKER_ENV_VARIABLES.filter((name) => name !== "NODE_ENV" && name !== "GOOGLE_CLOUD_STORAGE_ENDPOINT"),
    );
    expect(loadWorkerEnv({ NODE_ENV: "production", ...settings }).ok).toBe(true);
    expect(loadWorkerEnv({ NODE_ENV: "production" })).toEqual({
      ok: false,
      nodeEnv: "production",
      variables: [...WORKER_REQUIRED_NUMBERS],
    });
  });
});

/**
 * The migration image (PT-8c, ADR-0192): the Prisma CLI, its six packages and engines, the schema and the
 * migrations; `migrate deploy` by default; checked in its own job by every file's path and hash, and offline.
 */
describe("the migration image", () => {
  const file = "packages/database/Dockerfile";

  it("runs migrate deploy by default, with four names in ENV, ca-certificates alone and no PostgreSQL", () => {
    const last = finalStage(file);
    expect(ofKind(last, "ENTRYPOINT")).toEqual(['ENTRYPOINT ["node", "/app/node_modules/prisma/build/index.js"]']);
    expect(ofKind(last, "CMD")).toEqual(['CMD ["migrate", "deploy", "--schema", "/app/prisma/schema.prisma"]']);
    const names = ["CHECKPOINT_DISABLE", "PRISMA_HIDE_UPDATE_MESSAGE", "SSL_CERT_FILE", "SSL_CERT_DIR"];
    expect(ofKind(last, "ENV").flatMap(envNames)).toEqual(names);
    const installed = ofKind(instructions(file), "RUN").flatMap((l) => {
      return /apt-get\b.* install --yes --no-install-recommends (.+?) &&/.exec(l)?.[1] ?? [];
    });
    expect(installed).toEqual(["ca-certificates"]);
    expect(instructions(file).filter((l) => /postgres|psql/i.test(l))).toEqual([]);
  });

  it("installs from the lockfile alone, offline after fetching it", () => {
    const installs = ofKind(instructions(file), "RUN").filter((l) =>
      /\b(?:pnpm|npm|yarn)\b (?:i|install|add|fetch)\b/.test(l),
    );
    expect(installs).toEqual(["RUN pnpm fetch --frozen-lockfile", "RUN pnpm install --frozen-lockfile --offline"]);
  });

  it("copies the schema and the migrations by two lines, so the migrations keep their folder", () => {
    expect(ofKind(finalStage(file), "COPY")).toEqual([
      "COPY --from=build /out/node_modules ./node_modules",
      "COPY packages/database/prisma/schema.prisma ./prisma/schema.prisma",
      "COPY packages/database/prisma/migrations ./prisma/migrations",
    ]);
  });

  it("copies the CLI's six packages, each one folder, and needs both OpenSSL 3 engines alone", () => {
    const text = instructions(file).join("\n");
    expect(text).toContain("for f in .env packages/database/.env packages/database/prisma/.env;");
    expect(text).toContain(
      "for p in 'prisma@*' '@prisma+engines@*' '@prisma+engines-version@*' '@prisma+debug@*' " +
        "'@prisma+fetch-engine@*' '@prisma+get-platform@*'; do set -- node_modules/.pnpm/$p; " +
        'if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then',
    );
    expect(text).toContain("ls $e/schema-engine-debian-openssl-3.0.x $e/libquery_engine-debian-openssl-3.0.x.so.node");
    expect(text).toContain("&& ! find /out -name '*openssl-1.1.x*' | grep -q . ; } || {");
  });

  it("leaves exactly the required lines out of its context", () => {
    const ignores = raw(`${file}.dockerignore`)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(ignores).toEqual(REQUIRED_IGNORES);
  });

  it("is checked in the migrate-image job by every file's path and hash, and run offline to P1001", () => {
    const job = readJob(raw(WORKFLOW), "migrate-image");
    const step = (name: string): string[] =>
      commands(job.steps.find((s) => s.fields.get("name") === name)?.fields.get("run") ?? "");
    const confined = "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges";
    expect(step("Check the image's user, files, entrypoint and environment")).toEqual(
      expect.arrayContaining([
        `test "$(${confined} --entrypoint id vtavision-migrate:ci -u)" = "1000"`,
        `${confined} --entrypoint find vtavision-migrate:ci /app "$@"`,
        `test "$(printf '%s\\n' "$nm" | LC_ALL=C sort)" = "$(printf 'd node_modules/.pnpm\\nl node_modules/prisma')"`,
        `test "$(printf '%s\\n' "$pkgs" | sed -E 's/@[0-9][^@]*$//' | LC_ALL=C sort)" = "$(printf 'd %s\\n' ` +
          "@prisma+debug @prisma+engines @prisma+engines-version @prisma+fetch-engine @prisma+get-platform prisma)\"",
        'if [ -n "$loose$extra$dead" ]; then',
      ]),
    );
    expect(step("Check that the image holds this commit's schema and migrations")).toEqual([
      `list='find . -mindepth 1 -printf "%y %P\\n" | LC_ALL=C sort`,
      `find . -type f -printf "%P\\0" | LC_ALL=C sort -z | xargs -0 sha256sum'`,
      `${confined} --entrypoint sh -w /app/prisma vtavision-migrate:ci -c "$list" > "$RUNNER_TEMP/image.list"`,
      'mkdir "$RUNNER_TEMP/commit"',
      'cp -R packages/database/prisma/schema.prisma packages/database/prisma/migrations "$RUNNER_TEMP/commit/"',
      '(cd "$RUNNER_TEMP/commit" && sh -c "$list") > "$RUNNER_TEMP/commit.list"',
      'diff "$RUNNER_TEMP/commit.list" "$RUNNER_TEMP/image.list"',
      `echo "$(grep -c '^d migrations/' "$RUNNER_TEMP/image.list") migrations, as this commit's"`,
    ]);
    expect(step("Run the CLI offline")).toEqual(
      expect.arrayContaining([
        `${confined} vtavision-migrate:ci --version > "$RUNNER_TEMP/version.log" 2>&1`,
        'test "$code" -eq 0',
        "grep -qE '^prisma +: 5\\.22\\.0$' \"$RUNNER_TEMP/version.log\"",
        `${confined} --env-file "$RUNNER_TEMP/migrate.env" vtavision-migrate:ci > "$RUNNER_TEMP/deploy.log" 2>&1`,
        'test "$code" -eq 1',
        "grep -qF 'P1001' \"$RUNNER_TEMP/deploy.log\"",
        "if grep -qE 'binaries\\.prisma\\.sh|ECONNREFUSED' \"$RUNNER_TEMP/deploy.log\"; then",
      ]),
    );
  });
});

/**
 * The ops image (PT-9b, ADR-0206): `provision-subscription` bundled, and `@prisma/client` with its generated client
 * and one engine; the bundle is the entrypoint, with no default arguments. Checked in its own job: its files, then
 * offline runs, each by its exit code and fixed line.
 */
describe("the ops image", () => {
  const file = "apps/ops/Dockerfile";
  const job = (): Job => readJob(raw(WORKFLOW), "ops-image");
  const step = (name: string): string[] =>
    commands(job().steps.find((s) => s.fields.get("name") === name)?.fields.get("run") ?? "");
  const confined = "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges";

  it("runs the bundle with no default arguments, three names in ENV, ca-certificates alone and no PostgreSQL", () => {
    const last = finalStage(file);
    expect(ofKind(last, "ENTRYPOINT")).toEqual(['ENTRYPOINT ["node", "/app/provision-subscription.mjs"]']);
    expect(ofKind(last, "CMD")).toEqual([]);
    expect(ofKind(last, "ENV").flatMap(envNames)).toEqual(["NODE_ENV", "SSL_CERT_FILE", "SSL_CERT_DIR"]);
    expect(ofKind(last, "ENV")).toContain(
      "ENV NODE_ENV=production SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt SSL_CERT_DIR=/etc/ssl/certs",
    );
    expect(ofKind(last, "COPY")).toEqual(["COPY --from=build /out ./"]);
    const installed = ofKind(instructions(file), "RUN").flatMap((l) => {
      return /apt-get\b.* install --yes --no-install-recommends (.+?) &&/.exec(l)?.[1] ?? [];
    });
    expect(installed).toEqual(["ca-certificates"]);
    expect(instructions(file).filter((l) => /postgres|psql/i.test(l))).toEqual([]);
  });

  it("builds as the migration image does through the offline install, from the lockfile alone", () => {
    const stage = (text: string): string => text.slice(text.indexOf("FROM "), text.indexOf("--offline\n"));
    expect(stage(raw(file))).toBe(stage(raw("packages/database/Dockerfile")));
    const installs = ofKind(instructions(file), "RUN").filter((l) =>
      /\b(?:pnpm|npm|yarn)\b (?:i|install|add|fetch)\b/.test(l),
    );
    expect(installs).toEqual(["RUN pnpm fetch --frozen-lockfile", "RUN pnpm install --frozen-lockfile --offline"]);
  });

  it("bundles unminified, copies the client's one folder without the CLI's link, needs one OpenSSL 3 engine", () => {
    const runs = ofKind(instructions(file), "RUN");
    expect(runs.filter((l) => l.includes("esbuild"))).toEqual([
      "RUN pnpm --filter @app/ops exec esbuild src/bin/provision-subscription.ts --bundle --platform=node " +
        "--format=esm --target=node22 --external:@prisma/client --outfile=/out/provision-subscription.mjs",
    ]);
    const text = runs.join("\n");
    expect(text).toContain(
      "set -- node_modules/.pnpm/@prisma+client@* && " + 'if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then',
    );
    expect(text).toContain('&& rm "/out/node_modules/.pnpm/${1##*/}/node_modules/prisma" ');
    expect(text).toContain(
      '&& ln -s "../.pnpm/${1##*/}/node_modules/@prisma/client" /out/node_modules/@prisma/client ' +
        "&& find /out -name '*.ts' -delete",
    );
    expect(text).toContain("-name 'libquery_engine-debian-openssl-3.0.x.so.node' | grep -q .");
    expect(text).toContain(
      "! find node_modules/.pnpm -path '*/.prisma/client/*' -name 'libquery_engine-debian-openssl-1.1.x.so.node'",
    );
    expect(text).not.toMatch(/--minify|--define|--inject|--banner|--footer/);
  });

  it("leaves exactly the required lines out of its context", () => {
    const ignores = raw(`${file}.dockerignore`)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(ignores).toEqual(REQUIRED_IGNORES);
  });

  it("is checked in the ops-image job, every step bounded and every run confined, and run offline", () => {
    const limit = (s: Step): string => s.fields.get("timeout-minutes") ?? "";
    const unbounded = job().steps.filter((s) => !/^[1-9]\d*$/.test(limit(s)));
    expect(unbounded.map((s) => s.fields.get("name") ?? s.fields.get("uses"))).toEqual([]);
    // Every run but the scanners': confined, with another entrypoint only to inspect the image.
    const runs = dockerCommands(job())
      .filter(({ sub, command }) => sub === "run" && !/"\$(?:SYFT|GRYPE)_PIN"/.test(command))
      .map(({ command }) => command.slice(command.indexOf("docker run ")));
    expect(runs).toHaveLength(5);
    for (const command of runs) {
      const entry = / --entrypoint (\S+) /.exec(command)?.[1] ?? "";
      const offline = command.startsWith(`${confined} `);
      const widened = /--privileged|--cap-add|--user|\s-v\s|--volume|--mount|--network(?! none)|--net\b/.test(command);
      const ok = offline && ["", "id", "find", "dpkg-query", "node"].includes(entry) && !widened;
      expect(`${command}: ${ok}`).toBe(`${command}: true`);
    }
    // Each step whole, so no check and no run's arguments change unseen. Spaces collapsed, as `commands` reads
    // them: the last grep of the offline runs looks for four before "at".
    expect(step("Check the image's user, files, entrypoint and environment")).toEqual([
        "test \"$(docker image inspect -f '{{.Config.User}}' vtavision-ops:ci)\" = \"1000:1000\"",
        "test \"$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges" +
          " --entrypoint id vtavision-ops:ci -u)\" = \"1000\"",
        "test \"$(docker image inspect -f '{{json .Config.Entrypoint}}' vtavision-ops:ci)\" =" +
          " '[\"node\",\"/app/provision-subscription.mjs\"]'",
        "test \"$(docker image inspect -f '{{json .Config.Cmd}}' vtavision-ops:ci)\" = \"null\"",
        "names=\"$(docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' vtavision-ops:ci)\"",
        "test \"$(printf '%s\\n' \"$names\" | sed 's/=.*//' | LC_ALL=C sort | paste -sd ' ')\" = \"NODE_ENV" +
          " NODE_VERSION PATH SSL_CERT_DIR SSL_CERT_FILE YARN_VERSION\"",
        "find_app() {",
        "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges" +
          " --entrypoint find vtavision-ops:ci /app \"$@\"",
        "}",
        "find_app -maxdepth 5 -printf '%u:%g %m %y %p\\n'",
        "top=\"$(find_app -mindepth 1 -maxdepth 1 -printf '%y %P\\n')\"",
        "test \"$(printf '%s\\n' \"$top\" | LC_ALL=C sort)\" = \"$(printf 'd node_modules\\nf" +
          " provision-subscription.mjs')\"",
        "nm=\"$(find_app -mindepth 2 -maxdepth 3 -path '/app/node_modules/*' ! -path '*/.pnpm/*' -printf '%y" +
          " %P\\n')\"",
        "test \"$(printf '%s\\n' \"$nm\" | LC_ALL=C sort)\" = \"$(printf 'd node_modules/.pnpm\\nd" +
          " node_modules/@prisma\\nl node_modules/@prisma/client')\"",
        "pkgs=\"$(find_app -mindepth 3 -maxdepth 3 -path '/app/node_modules/.pnpm/*' -printf '%y %f\\n')\"",
        "test \"$(printf '%s\\n' \"$pkgs\" | sed -E 's/@[0-9].*$//')\" = \"d @prisma+client\"",
        "peers=\"$(find_app -mindepth 5 -maxdepth 5 -path '/app/node_modules/.pnpm/*/node_modules/*' -printf" +
          " '%y %f\\n')\"",
        "test \"$(printf '%s\\n' \"$peers\" | LC_ALL=C sort)\" = \"$(printf 'd .prisma\\nd @prisma')\"",
        "test \"$(find_app -name 'libquery_engine*' -printf '%f\\n')\" =" +
          " \"libquery_engine-debian-openssl-3.0.x.so.node\"",
        "loose=\"$(find_app ! -user 0 -o ! -group 0 -o ! -type l -perm /o=w)\"",
        "extra=\"$(find_app -name '*.ts' -o -path '*/node_modules/prisma' -o -path '*/.pnpm/prisma@*' -o" +
          " -name 'schema-engine*' -o -name migrations -o -name tsx -o -name 'tsx@*' -o -name apps)\"",
        "dead=\"$(find_app -xtype l)\"",
        "if [ -n \"$loose$extra$dead\" ]; then",
        "printf 'Not root-owned, or writable by others:\\n%s\\n' \"$loose\" >&2",
        "printf 'TypeScript, CLI, migrations, tsx or app:\\n%s\\nDead link:\\n%s\\n' \"$extra\" \"$dead\" >&2",
        "exit 1",
        "fi",
    ]);
    expect(step("Run the command offline")).toEqual([
        "args='--organization org_ci --plan premium --starts 2026-11-01T00:00:00+09:00",
        "--contract CI-PT9B --operator ci --reason ops-image'",
        "hidden='An argument holds an address with a user or password; it is not shown.'",
        "unset_url=\"Not started: DATABASE_URL is not set. Nothing was written; the job's configuration\"",
        "unset_url=\"$unset_url must change before it is run again.\"",
        "unreachable='Not completed (P1001): whether anything was written is not known.'",
        "unreachable=\"$unreachable Run it again with the same arguments: a replay writes nothing.\"",
        "ops() {",
        "log=\"$RUNNER_TEMP/ops-$1.log\"",
        "shift",
        "set +e",
        "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \"$@\" >" +
          " \"$log\" 2>&1",
        "code=$?",
        "set -e",
        "cat \"$log\"",
        "}",
        "ops none vtavision-ops:ci",
        "test \"$code\" -eq 2",
        "grep -qxF -- '--organization is required' \"$log\"",
        "grep -qxF 'Usage: provision-subscription \\' \"$log\"",
        "for given in x://u:p@h --x://u:p@h; do",
        "ops given vtavision-ops:ci \"$given\"",
        "test \"$code\" -eq 2",
        "grep -qxF \"$hidden\" \"$log\"",
        "if grep -qF 'u:p@h' \"$log\"; then",
        "echo \"The run printed the address it refused.\" >&2",
        "exit 1",
        "fi",
        "done",
        "ops unset vtavision-ops:ci $args",
        "test \"$code\" -eq 4",
        "grep -qxF \"$unset_url\" \"$log\"",
        "echo 'DATABASE_URL=postgresql://pt9b@127.0.0.1:1/pt9b' > \"$RUNNER_TEMP/plain.env\"",
        "ops plain --env-file \"$RUNNER_TEMP/plain.env\" vtavision-ops:ci $args",
        "test \"$code\" -eq 4",
        "grep -qF 'Not started: DATABASE_URL must hold sslmode=require in production: ' \"$log\"",
        "if grep -qE '127\\.0\\.0\\.1|pt9b' \"$log\"; then",
        "echo \"The run printed the address it refused.\" >&2",
        "exit 1",
        "fi",
        "tls='sslmode=require&sslaccept=strict&sslcert=/etc/ssl/certs/ca-certificates.crt'",
        "echo 'DATABASE_URL=postgresql://pt9b@127.0.0.1:1/pt9b?'\"$tls\" > \"$RUNNER_TEMP/ops.env\"",
        "ops options --env-file \"$RUNNER_TEMP/ops.env\" -e NODE_OPTIONS=--no-warnings vtavision-ops:ci $args",
        "test \"$code\" -eq 4",
        "grep -qF 'Not started: NODE_OPTIONS must not be set in production: ' \"$log\"",
        "ops unreachable --env-file \"$RUNNER_TEMP/ops.env\" vtavision-ops:ci $args",
        "test \"$code\" -eq 3",
        "grep -qxF \"$unreachable\" \"$log\"",
        "if grep -qE ' at |binaries\\.prisma\\.sh|127\\.0\\.0\\.1|pt9b|org_ci|CI-PT9B' \"$log\"; then",
        "echo \"The run printed a stack, fetched an engine or printed one of its own values.\" >&2",
        "exit 1",
        "fi",
    ]);
    expect(step("Print what the image holds")).toEqual([
        "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges" +
          " --entrypoint dpkg-query vtavision-ops:ci -W -f '${Package}\\t${Version}\\n'",
        "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges" +
          " --entrypoint node vtavision-ops:ci --version",
        "docker image inspect -f '{{.Size}} bytes' vtavision-ops:ci",
        "docker image inspect -f '{{json .Config.Labels}}' vtavision-ops:ci",
    ]);
  });
});

/**
 * The check image (PT-11a5, ADR-0227): the first-deployment checks bundled whole, no Prisma and `NODE_ENV` alone in
 * `ENV`; the bundle is the entrypoint, with no default arguments. Checked in its own job, the thirteenth check: its
 * files, the bundle's origins, then each unsafe start refused offline by its one line.
 */
describe("the check image", () => {
  const file = "apps/ops/checks.Dockerfile";
  const job = (): Job => readJob(raw(WORKFLOW), "checks-image");
  const step = (name: string): string[] =>
    commands(job().steps.find((s) => s.fields.get("name") === name)?.fields.get("run") ?? "");
  const confined = "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges";

  it("runs the bundle with no default arguments, NODE_ENV alone in ENV, nothing installed and no Prisma", () => {
    const last = finalStage(file);
    expect(ofKind(last, "ENTRYPOINT")).toEqual(['ENTRYPOINT ["node", "/app/first-deployment-checks.mjs"]']);
    expect(ofKind(last, "CMD")).toEqual([]);
    expect(ofKind(last, "ENV")).toEqual(["ENV NODE_ENV=production"]);
    expect(ofKind(last, "COPY")).toEqual(["COPY --from=build /out ./"]);
    expect(ofKind(last, "RUN")).toEqual([NO_NPM]);
    expect(last.filter((l) => /prisma|postgres|psql|apt-get|ca-certificates/i.test(l))).toEqual([]);
  });

  it("builds as the ops image does through the offline install, then bundles every dependency, unminified", () => {
    const stage = (text: string): string => text.slice(text.indexOf("FROM "), text.indexOf("--offline\n"));
    expect(stage(raw(file))).toBe(stage(raw("apps/ops/Dockerfile")));
    const runs = ofKind(instructions(file), "RUN");
    expect(runs.slice(0, 4)).toEqual(ofKind(instructions("apps/ops/Dockerfile"), "RUN").slice(0, 4));
    expect(runs.slice(4)).toEqual([
      "RUN pnpm --filter @app/ops exec esbuild src/bin/first-deployment-checks.ts --bundle --platform=node " +
        "--format=esm --target=node22 --outfile=/out/first-deployment-checks.mjs",
      NO_NPM,
    ]);
  });

  it("leaves exactly the required lines out of its context", () => {
    const ignores = raw(`${file}.dockerignore`)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(ignores).toEqual(REQUIRED_IGNORES);
  });

  it("is checked in the checks-image job, every step bounded and every run confined, and refused offline", () => {
    const limit = (s: Step): string => s.fields.get("timeout-minutes") ?? "";
    const unbounded = job().steps.filter((s) => !/^[1-9]\d*$/.test(limit(s)));
    expect(unbounded.map((s) => s.fields.get("name") ?? s.fields.get("uses"))).toEqual([]);
    // Every run but the scanners': confined, with another entrypoint only to inspect the image or read the bundle.
    const runs = dockerCommands(job())
      .filter(({ sub, command }) => sub === "run" && !/"\$(?:SYFT|GRYPE)_PIN"/.test(command))
      .map(({ command }) => command.slice(command.indexOf("docker run ")));
    expect(runs).toHaveLength(6);
    for (const command of runs) {
      const entry = / --entrypoint (\S+) /.exec(command)?.[1] ?? "";
      const offline = command.startsWith(`${confined} `);
      const widened = /--privileged|--cap-add|--user|\s-v\s|--volume|--mount|--network(?! none)|--net\b/.test(command);
      const ok = offline && ["", "id", "find", "cat", "dpkg-query", "node"].includes(entry) && !widened;
      expect(`${command}: ${ok}`).toBe(`${command}: true`);
    }
    // Each step whole, so no check and no run's arguments change unseen. Spaces collapsed, as `commands` reads them.
    expect(step("Check the image's user, files, entrypoint and environment")).toEqual([
      "test \"$(docker image inspect -f '{{.Config.User}}' vtavision-checks:ci)\" = \"1000:1000\"",
      "test \"$(docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges" +
        " --entrypoint id vtavision-checks:ci -u)\" = \"1000\"",
      "test \"$(docker image inspect -f '{{json .Config.Entrypoint}}' vtavision-checks:ci)\" =" +
        " '[\"node\",\"/app/first-deployment-checks.mjs\"]'",
      "test \"$(docker image inspect -f '{{json .Config.Cmd}}' vtavision-checks:ci)\" = \"null\"",
      "names=\"$(docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' vtavision-checks:ci)\"",
      "names=\"$(printf '%s\\n' \"$names\" | sed 's/=.*//' | LC_ALL=C sort)\"",
      "set_by_job='^(FIRST_DEPLOYMENT_CHECK_TARGET|GOOGLE_CLOUD_STORAGE_.*|NODE_EXTRA_CA_CERTS)$'",
      "if printf '%s\\n' \"$names\" | grep -E \"$set_by_job\"; then",
      "echo \"The image sets a name only its job may set.\" >&2",
      "exit 1",
      "fi",
      "test \"$(printf '%s\\n' \"$names\" | paste -sd ' ')\" = \"NODE_ENV NODE_VERSION PATH YARN_VERSION\"",
      "find_in() {",
      "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint" +
        " find vtavision-checks:ci \"$@\"",
      "}",
      "find_in /app -printf '%u:%g %m %y %p\\n'",
      "test \"$(find_in /app -mindepth 1 -printf '%U:%G %m %y %P\\n')\" = \"0:0 644 f" +
        " first-deployment-checks.mjs\"",
      "test \"$(find_in /app /tmp -maxdepth 0 -printf '%U:%G %m %p\\n')\" = \"$(printf '0:0 755 /app\\n0:0 1777" +
        " /tmp')\"",
    ]);
    expect(step("Read the bundle's origins")).toEqual([
      "bundle=\"$RUNNER_TEMP/first-deployment-checks.mjs\"",
      "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint" +
        " cat vtavision-checks:ci /app/first-deployment-checks.mjs > \"$bundle\"",
      "grep -oE 'https?://[A-Za-z0-9.-]+' \"$bundle\" | LC_ALL=C sort | uniq -c",
      "google='[a-z0-9.-]*(googleapis\\.com|google\\.com|google\\.internal|googleusercontent\\.com)'",
      "hosts=\"$(grep -oiE \"$google\" \"$bundle\" | LC_ALL=C sort -u | paste -sd ' ')\"",
      "test \"$hosts\" = \".googleapis.com googleapis.com metadata.google.internal storage.googleapis.com" +
        " www.googleapis.com\"",
      "test \"$(grep -oE 'www\\.googleapis\\.com[^\"]*' \"$bundle\")\" = \"www.googleapis.com/auth/\"",
      "if grep -iE 'secretmanager|@prisma/|PrismaClient|libquery_engine|schema-engine' \"$bundle\"; then",
      "echo \"The bundle names Secret Manager or holds Prisma.\" >&2",
      "exit 1",
      "fi",
    ]);
    expect(step("Refuse each unsafe start offline")).toEqual([
      "checks() {",
      "log=\"$RUNNER_TEMP/checks-$1.log\"",
      "shift",
      "set +e",
      "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \"$@\" >" +
        " \"$log\" 2>&1",
      "code=$?",
      "set -e",
      "cat \"$log\"",
      "}",
      "refused() {",
      "test \"$code\" -eq 2",
      "test \"$(cat \"$log\")\" = \"{\\\"refused\\\":[\\\"$1\\\"]}\"",
      "}",
      "google='-e FIRST_DEPLOYMENT_CHECK_TARGET=google -e GOOGLE_CLOUD_STORAGE_BUCKET=vtavision-ci",
      "-e CLOUD_RUN_EXECUTION=ci-run'",
      "job='-e CLOUD_RUN_JOB=vtv-checks-job'",
      "checks off vtavision-checks:ci",
      "refused off",
      "checks ci $google $job -e CI=true vtavision-checks:ci",
      "refused ci",
      "checks job $google vtavision-checks:ci",
      "refused not-check-job",
      "checks emulator -e FIRST_DEPLOYMENT_CHECK_TARGET=emulator -e GOOGLE_CLOUD_STORAGE_BUCKET=vtavision-ci -e" +
        " GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT=http://192.0.2.1:4443 vtavision-checks:ci",
      "refused emulator-endpoint",
      "checks argument $google $job vtavision-checks:ci --go",
      "refused argument",
      "checks options $google $job -e NODE_OPTIONS=--no-warnings vtavision-checks:ci",
      "refused trust-widening",
    ]);
    expect(step("Print what the image holds")).toEqual([
      "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint" +
        " dpkg-query vtavision-checks:ci -W -f '${Package}\\t${Version}\\n'",
      "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint" +
        " node vtavision-checks:ci --version",
      "docker image inspect -f '{{.Size}} bytes' vtavision-checks:ci",
      "docker image inspect -f '{{json .Config.Labels}}' vtavision-checks:ci",
    ]);
  });
});

/**
 * The name that turns the first-deployment checks on (C-7, F10, S11): a file outside the documents that holds it fails
 * here unless allowed by name, the suite's source and tests, the storage test's emulator run, this test and the
 * workflow, and the workflow holds it in three steps alone. Since PT-11a7 `vtv-checks-job`'s one env in `jobs.tf`
 * (ADR-0230), with `jobs.json`, which lists it, and the policy suite's plan fixture, which plans it.
 */
describe("the first-deployment checks' switch", () => {
  const NAME = "FIRST_DEPLOYMENT_CHECK_TARGET";
  const STORAGE_TEST = "tests/storage/first-deployment.gcs.test.ts";
  const SUITE = "apps/ops/src/first-deployment/";
  const [JOB_CODE, JOB_LIST, PLAN] = ["infra/tofu/jobs.tf", "infra/policy/jobs.json",
    "tests/infra/fixtures/plan-good.json"];
  const allowed = (file: string): boolean => file.startsWith(SUITE) ||
    [STORAGE_TEST, "tests/container-images.test.ts", WORKFLOW, JOB_CODE, JOB_LIST, PLAN].includes(file);

  it("is named only where the decisions allow it, outside the documents, and in three steps of the workflow", () => {
    const found = spawnSync("git", ["grep", "-l", "--untracked", "-F", NAME], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(found.status).toBe(0);
    const files = found.stdout.split("\n").filter((file) => file !== "" && !file.endsWith(".md"));
    expect(files.filter((file) => !allowed(file))).toEqual([]);
    expect(files).toEqual(expect.arrayContaining([WORKFLOW, STORAGE_TEST, `${SUITE}gate.ts`, JOB_CODE, JOB_LIST]));
    const naming = (file: string): string[] =>
      raw(file).split("\n").filter((line) => line.includes(NAME)).map((line) => line.trim());
    expect(naming(STORAGE_TEST)).toEqual([`${NAME}: "emulator",`]);
    // The check job's one env (PT-11a7, ADR-0230): its value, `google`, is on the next line of jobs.tf.
    expect(naming(JOB_CODE)).toEqual([`name  = "${NAME}"`]);
    expect(naming(JOB_LIST)).toEqual([`"plain": ["${NAME}", "GOOGLE_CLOUD_STORAGE_BUCKET"],`]);
    // The plan fixture names it twice: the job's planned env, then its configuration's.
    expect(naming(PLAN)).toEqual([`{"name": "${NAME}", "value": "google", "value_source": []},`,
      `"name": {"constant_value": "${NAME}"},`]);
    // Each line of the workflow that names it, by its job and step: checks-image's environment check and refusals
    // (ADR-0227), and production-mode's one run (PT-11a6).
    const lines = raw(WORKFLOW).split(/\r?\n/);
    const placed = lines.flatMap((line, at) => (line.includes(NAME) ? [at] : [])).map((at) => {
      // The nearest line above, at or before this one, that the test takes; -1 when there is none.
      const above = (test: (line: string) => boolean): number => {
        const back = lines.slice(0, at + 1).reverse().findIndex(test);
        return back < 0 ? -1 : at - back;
      };
      const job = above((line) => /^ {2}[\w-]+:$/.test(line));
      // A step starts at its dash; one that does not start with its name reads as unnamed, never as the step above.
      const step = above((line) => line.startsWith("      - "));
      const start = lines[step] ?? "";
      const name = start.startsWith("      - name: ") ? start.trim() : "an unnamed step";
      return `${(lines[job] ?? "").trim()} ${step > job ? name : "outside a step"}`;
    });
    expect(placed).toEqual([
      "checks-image: - name: Check the image's user, files, entrypoint and environment",
      "checks-image: - name: Refuse each unsafe start offline",
      "checks-image: - name: Refuse each unsafe start offline",
      "production-mode: - name: Run the check image once, as at G1",
    ]);
  });
});

/**
 * Our ClamAV image (PT-10a8, ADR-0218): the pin CI's ClamAV daemon runs, our clamd.conf alone, the pinned image's
 * clamav user by number and its unprivileged entrypoint, and nothing else; proved in the clamav-image job, the
 * twelfth check, with no network.
 */
describe("the ClamAV image", () => {
  const job = (): Job => readJob(raw(WORKFLOW), "clamav-image");
  const step = (name: string): string[] =>
    commands(job().steps.find((s) => s.fields.get("name") === name)?.fields.get("run") ?? "");
  const confined = "docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges";
  // CI's pin: the image of the storage job's one ClamAV service, the stand-in no other job runs since PT-10a9.
  const pin = (): string => {
    const storage = readJob(raw(WORKFLOW), "storage");
    const lines = raw(WORKFLOW).split(/\r?\n/).slice(storage.first, storage.last);
    const at = lines.flatMap((line, i) => (line === "      clamav:" ? [i] : []));
    const image = at.length === 1 ? /^ {8}image: (\S+)$/.exec(lines[(at[0] ?? 0) + 1] ?? "")?.[1] : undefined;
    return image ?? "none";
  };

  it("is the pinned image with our clamd.conf, run as its clamav user, unprivileged, and nothing else", () => {
    expect(raw(CLAMAV_DOCKERFILE).split(/\r?\n/)[0]).toBe("# check=error=true");
    expect(/^\s*#\s*(?:syntax|escape)\s*=/im.test(raw(CLAMAV_DOCKERFILE))).toBe(false);
    expect(PINNED.test(pin())).toBe(true);
    expect(raw(WORKFLOW).split(/\r?\n/).map((line) => line.trim())).toContain(`image: ${pin()}`);
    expect(instructions(CLAMAV_DOCKERFILE)).toEqual([
      `FROM ${pin()}`,
      "COPY infra/clamav/clamd.conf /etc/clamav/clamd.conf",
      "ENV CLAMAV_NO_FRESHCLAMD=true CLAMAV_NO_MILTERD=true CLAMD_STARTUP_TIMEOUT=180",
      "USER 100:101",
      'ENTRYPOINT ["/init-unprivileged"]',
    ]);
  });

  it("sends our clamd.conf alone to the build", () => {
    const ignores = raw(`${CLAMAV_DOCKERFILE}.dockerignore`)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(ignores).toEqual(["*", "!infra/clamav/clamd.conf"]);
  });

  it("is proved in the clamav-image job, every step within the owner's 30 minutes and every run offline", () => {
    // The job limit is the owner's answer to PT-10 Q1; the step limits sit inside it (ADR-0218 Decision 6).
    expect(job().keys.get("timeout-minutes")).toBe("30");
    const limits = job().steps.map((s) => [s.fields.get("name") ?? s.fields.get("uses"),
      s.fields.get("timeout-minutes")]);
    expect(limits).toEqual([["actions/checkout@v4", "5"], ["Build the ClamAV image", "10"],
      ["Check the image's user, entrypoint, environment and configuration", "3"],
      ["Run clamd with no network, and scan", "8"], ["Print what the image holds", "2"],
      ["Write the image's SBOM", "5"], ["Fetch the vulnerability database", "8"], ["Scan the SBOM", "3"],
      ["Stop clamd", "2"]]);
    // Every run but the scanners': the daemon detached, or the image confined with another entrypoint to look in;
    // and every exec into the daemon as its own user, with nothing more.
    const docker = dockerCommands(job()).filter(({ command }) => !/"\$(?:SYFT|GRYPE)_PIN"/.test(command));
    const runs = docker.filter(({ sub }) => sub === "run")
      .map(({ command }) => command.slice(command.indexOf("docker")));
    expect(runs).toEqual([
      `${confined} --entrypoint "$entry" vtavision-clamav:ci "$@"`,
      "docker run -d --name clamd --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt " +
        "no-new-privileges vtavision-clamav:ci",
      `${confined} --entrypoint apk vtavision-clamav:ci --no-network --repositories-file /dev/null info -v`,
      `${confined} --entrypoint clamd vtavision-clamav:ci --version`,
    ]);
    const execs = docker.filter(({ sub }) => sub === "exec").map(({ command }) => command);
    expect(execs.filter((command) => !/\bdocker exec (?:-i )?clamd [a-z]/.test(command))).toEqual([]);
  });

  it("checks the image's user, entrypoint, environment and clamd.conf as clamd reads it, step by step", () => {
    const inspect = (format: string): string => `docker image inspect -f '${format}' vtavision-clamav:ci`;
    expect(step("Check the image's user, entrypoint, environment and configuration")).toEqual([
      "look() {",
      'entry="$1"',
      "shift",
      `${confined} --entrypoint "$entry" vtavision-clamav:ci "$@"`,
      "}",
      `test "$(${inspect("{{.Config.User}}")})" = "100:101"`,
      'test "$(look id -u clamav):$(look id -g clamav)" = "100:101"',
      `test "$(${inspect("{{json .Config.Entrypoint}}")})" = '["/init-unprivileged"]'`,
      `test "$(${inspect("{{json .Config.Cmd}}")})" = "null"`,
      `test "$(${inspect("{{json .Config.Healthcheck}}")})" = ` +
        `'{"Test":["CMD-SHELL","clamdcheck.sh"],"StartPeriod":360000000000}'`,
      `names="$(${inspect("{{range .Config.Env}}{{println .}}{{end}}")})"`,
      `test "$(printf '%s\\n' "$names" | sed 's/=.*//' | LC_ALL=C sort | paste -sd ' ')" = ` +
        '"CLAMAV_NO_FRESHCLAMD CLAMAV_NO_MILTERD CLAMD_STARTUP_TIMEOUT PATH TZ"',
      "for set in CLAMAV_NO_FRESHCLAMD=true CLAMAV_NO_MILTERD=true CLAMD_STARTUP_TIMEOUT=180; do",
      `printf '%s\\n' "$names" | grep -qxF "$set"`,
      "done",
      'look cat /init-unprivileged > "$RUNNER_TEMP/init-unprivileged"',
      `grep -qF 'while [ ! -S "/tmp/clamd.sock" ]; do' "$RUNNER_TEMP/init-unprivileged"`,
      `grep -qF '"\${CLAMD_STARTUP_TIMEOUT:=1800}"' "$RUNNER_TEMP/init-unprivileged"`,
      'look cat /etc/clamav/clamd.conf > "$RUNNER_TEMP/clamd.conf"',
      'cmp "$RUNNER_TEMP/clamd.conf" infra/clamav/clamd.conf',
      'look clamconf > "$RUNNER_TEMP/clamconf.all"',
      `sed -n '/^Config file: clamd.conf$/,/^$/p' "$RUNNER_TEMP/clamconf.all" > "$RUNNER_TEMP/clamconf.txt"`,
      `grep -v '^#' infra/clamav/clamd.conf > "$RUNNER_TEMP/clamd.lines"`,
      "while read -r key value; do",
      'case "$value" in',
      'no) line="$key disabled" ;;',
      '*M) line="$key = \\"$((${value%M} * 1048576))\\"" ;;',
      '*) line="$key = \\"$value\\"" ;;',
      "esac",
      'if ! grep -qxF "$line" "$RUNNER_TEMP/clamconf.txt"; then',
      'echo "clamd does not read $key as written." >&2',
      "exit 1",
      "fi",
      'done < "$RUNNER_TEMP/clamd.lines"',
      `grep -qxF 'User disabled' "$RUNNER_TEMP/clamconf.txt"`,
      `grep -qxF 'LogFile disabled' "$RUNNER_TEMP/clamconf.txt"`,
    ]);
  });

  it("runs clamd unprivileged with no network, finds EICAR and passes 30 MiB, step by step", () => {
    const status = (field: string, id: string): string =>
      `test "$(docker exec clamd grep '^${field}:' "/proc/$pid/status" | tr -s '\\t ' ' ')" = "${field}: ${id}"`;
    expect(step("Run clamd with no network, and scan")).toEqual([
      "docker run -d --name clamd --network none --read-only --tmpfs /tmp --cap-drop ALL --security-opt " +
        "no-new-privileges vtavision-clamav:ci",
      "for try in $(seq 1 200); do",
      `if docker logs clamd 2>&1 | tr '\\r' '\\n' | grep -qxF 'socket found, clamd started.'; then`,
      "break",
      "fi",
      'if [ "$try" -eq 200 ]; then',
      "docker logs clamd",
      "exit 1",
      "fi",
      "sleep 1",
      "done",
      'docker logs clamd > "$RUNNER_TEMP/clamd.log" 2>&1',
      `grep -qF '(0/180)' "$RUNNER_TEMP/clamd.log"`,
      `if grep -qE 'Freshclamd|Updating initial database' "$RUNNER_TEMP/clamd.log"; then exit 1; fi`,
      "if docker exec clamd pidof freshclam; then exit 1; fi",
      'pid="$(docker exec clamd pidof clamd)"',
      status("Uid", "100 100 100 100"),
      status("Gid", "101 101 101 101"),
      `test -z "$(docker exec clamd ps -o user,group | sed 1d | grep -vx 'clamav *clamav')"`,
      'test "$(docker exec clamd ls /sys/class/net)" = "lo"',
      `docker exec clamd sh -c 'printf "TCPSocket 3310\\nTCPAddr 127.0.0.1\\n" > /tmp/tcp.conf'`,
      `test "$(docker exec clamd sh -c 'echo PING | nc 127.0.0.1 3310')" = "PONG"`,
      "scan() {",
      'docker exec -i clamd clamdscan --config-file=/tmp/tcp.conf --no-summary - > "$RUNNER_TEMP/scan.txt"',
      "}",
      "set +e",
      `printf '%s%s' 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR' '-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*' | scan`,
      "code=$?",
      "set -e",
      'test "$code" -eq 1',
      `grep -qx 'stream: .* FOUND' "$RUNNER_TEMP/scan.txt"`,
      "head -c 31457280 /dev/urandom | scan",
      'test "$(cat "$RUNNER_TEMP/scan.txt")" = "stream: OK"',
      'test "$(docker exec clamd pidof clamd)" = "$pid"',
    ]);
    expect(step("Stop clamd")).toEqual(["docker logs clamd || true", "docker rm -f clamd || true"]);
  });

  it("scans production-mode's uploads on 127.0.0.1, in the web container's network namespace (PT-10a9)", () => {
    const prod = readJob(raw(WORKFLOW), "production-mode");
    const named = (name: string): Step | undefined => prod.steps.find((s) => s.fields.get("name") === name);
    const lines = (name: string): string[] => commands(named(name)?.fields.get("run") ?? "");
    const START = "Start our clamd in the web app's network namespace";
    const names = prod.steps.map((s) => s.fields.get("name"));
    expect(names.slice(names.indexOf(START) - 1, names.indexOf(START) + 2)).toEqual([
      "Start the web app behind the front",
      START,
      "Check liveness, readiness, the names and the way out",
    ]);
    // The web app is told 127.0.0.1:3310, as the sidecar's web container will be, and no other ClamAV address:
    // nothing else in the job names a ClamAV setting.
    const all = prod.steps.flatMap((s) => commands(s.fields.get("run") ?? ""));
    expect(all.filter((c) => /CLAMAV/.test(c))).toEqual([
      'echo "CLAMAV_HOST=127.0.0.1"',
      'echo "CLAMAV_PORT=3310"',
    ]);
    // The clamav-image job's flags, limits and wait (ADR-0218 Decision 6); no other limit or count of tries.
    const status = (field: string, ids: string): string =>
      `test "$(docker exec clamd grep '^${field}:' "/proc/$pid/status" | tr -s '\\t ' ' ')" = "${field}: ${ids}"`;
    expect([named(START)?.fields.get("timeout-minutes"), ...lines(START)]).toEqual([
      "8",
      "docker run -d --name clamd --network container:web --read-only --tmpfs /tmp --cap-drop ALL --security-opt " +
        "no-new-privileges vtavision-clamav:ci",
      ...step("Run clamd with no network, and scan").slice(1, 11),
      "if docker exec clamd pidof freshclam; then exit 1; fi",
      'pid="$(docker exec clamd pidof clamd)"',
      status("Uid", "100 100 100 100"),
      status("Gid", "101 101 101 101"),
      `test -z "$(docker exec clamd ps -o user,group | sed 1d | grep -vx 'clamav *clamav')"`,
      'test "$(docker exec clamd readlink /proc/self/ns/net)" = "$(docker exec web readlink /proc/self/ns/net)"',
    ]);
    // Answered on loopback, refused on the web app's own address; the browser's uploads, EICAR among them, follow.
    const check = lines("Check liveness, readiness, the names and the way out");
    const at = check.findIndex((c) => c.includes("connect(3310, '127.0.0.1')"));
    expect(check.filter((c) => /^[^#].*(?:3310|clamav|clamd)/i.test(c))).toHaveLength(2);
    expect(check.slice(at)).toEqual([
      "docker exec web node -e \"const s = require('node:net').connect(3310, '127.0.0.1'); let a = '';",
      "s.on('connect', () => s.end('zPING\\0')).on('data', (d) => (a += d))",
      ".on('end', () => process.exit(a.startsWith('PONG') ? 0 : 1))\"",
      "docker exec web node -e \"require('node:net').connect(3310, require('node:os').hostname())",
      ".on('connect', () => process.exit(1))",
      ".on('error', (e) => { console.log(e.code); process.exit(e.code === 'ECONNREFUSED' ? 0 : 1); })\"",
    ]);
    expect(names.indexOf("Run the browser through the front")).toBeGreaterThan(names.indexOf(START));
    // And our clamd's own log holds the browser's EICAR, found in a stream from 127.0.0.1.
    expect(lines("Run the browser through the front").slice(2)).toEqual([
      'docker logs clamd > "$RUNNER_TEMP/rd11/clamd.log" 2>&1',
      "grep -qE 'instream\\(127\\.0\\.0\\.1@[0-9]+\\): Eicar-Test-Signature FOUND' \"$RUNNER_TEMP/rd11/clamd.log\"",
    ]);
    expect(lines("Stop the stand-ins")).toContain("docker logs clamd || true");
  });
});
