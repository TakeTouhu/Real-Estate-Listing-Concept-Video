import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { preflight, ROOT } from "../../infra/policy/preflight";

/**
 * The infrastructure job's preflight (PT-10a1, ADR-0212 Decision 4) and the files Git keeps: the repository passes,
 * and each way of making the job fetch or run other code, or keep state, fails on a copy of the root with one change.
 */
const REPO = join(__dirname, "..", "..");
const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A folder holding a copy of the root alone, with `files` written over it (an empty text deletes nothing). */
function copy(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "pt10a1-"));
  made.push(dir);
  cpSync(join(REPO, ROOT), join(dir, ROOT), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const root = (file: string): string => readFileSync(join(REPO, ROOT, file), "utf8");
const versions = root("versions.tf");
const lock = root(".terraform.lock.hcl");

describe("the infrastructure preflight", () => {
  it("passes the repository and a copy of its root", () => {
    expect(preflight(REPO)).toEqual([]);
    expect(preflight(copy())).toEqual([]);
  });

  const pinned = `${ROOT}/versions.tf: not the pinned terraform block`;
  const nullProvider = '    null = {\n      source = "hashicorp/null"\n    }\n    google = {';
  it.each([
    ["a second provider", versions.replace("    google = {", nullProvider), []],
    ["another version", versions.replace('"8.12.0"', '">= 8.12.0"'), []],
    ["another source", versions.replace("registry.opentofu.org/hashicorp/google", "hashicorp/google"), []],
    ["another tool", versions.replace('"1.13.11"', '"~> 1.13"'), []],
    ["a backend", versions.replace("  required_version", '  backend "gcs" {}\n\n  required_version'), ["backend"]],
    ["a cloud block", versions.replace("  required_version", "  cloud {\n  }\n\n  required_version"), ["cloud"]],
  ])("refuses %s in versions.tf", (_, text, blocks) => {
    const found = preflight(copy({ [`${ROOT}/versions.tf`]: text }));
    expect(found).toEqual([...blocks.map((block) => `${ROOT}/versions.tf: a ${block} block`), pinned]);
  });

  it.each([
    ['module "x" {\n  source = "./x"\n}\n', "a module block"],
    ['module x {\n  source = "git::https://example.invalid/x"\n}\n', "a module block"],
    ['resource "google_project_service" "x" {\n  provisioner "local-exec" {}\n}\n', "a provisioner block"],
    ['import {\n  to = google_project_service.x\n  id = "x"\n}\n', "a import block"],
    ['resource "null_resource" "x" {}\n', "resource null_resource, of another provider"],
    ['data "external" "x" {}\n', "data external, of another provider"],
    ['resource terraform_data x {}\n', "resource terraform_data, of another provider"],
    ['provider "aws" {}\n', "provider aws"],
    ['resource "google_project_service" "x" {\n  provider = google-beta\n}\n', "a provider meta-argument"],
    ['resource "google_project_service" "x" {\n  connection {}\n}\n', "a connection block"],
    ['ephemeral "random_password" "x" {}\n', "ephemeral random_password, of another provider"],
    ['module"x"{\n  source = "git::https://example.invalid/x"\n}\n', "a module block"],
    ["module {\n}\n", "a module block"],
    ['resource "google_project_service" "x" {\n  provisioner"local-exec"{}\n}\n', "a provisioner block"],
    ['resource"null_resource""x"{}\n', "resource null_resource, of another provider"],
    ['provider"aws"{}\n', "provider aws"],
    ['data "\\u0065xternal" "x" {}\n', "data \\u0065xternal, of another provider"],
    ['data "google_project" "x\\u0020" {\n}\n', "a data header, not plain"],
    ['resource "google_project_service" "x" { provider = aws }\n', "a resource header, not plain"],
    ['resource "google_project_service" "x" {provider=aws}\n', "a provider meta-argument"],
    ["terraform {\n}\n", "a terraform block outside versions.tf"],
    ['terraform{\n}\n', "a terraform block outside versions.tf"],
    ['/* module "x" {} */\n', "a block comment; use #"],
  ])("refuses %j in another root file", (text, problem) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toContain(`${ROOT}/extra.tf: ${problem}`);
  });

  it("reads a comment as no code, a # inside a string as part of it, and an argument as no block", () => {
    const text =
      '# module "x" {}\n// backend "gcs" {}\noutput "x" {\n  value = "a # b // c provider = x"\n}\n' +
      'locals {\n  module = {}\n  data   = "x"\n}\n';
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([]);
  });

  // P13's written half (PT-10a2, ADR-0214 Decision 5): the plan's JSON reads each of these as `var.region`, or the
  // last as an alias it does not plan, so only the text tells them apart.
  const bucket = (location: string): string => `resource "google_storage_bucket" "x" {\n  location = ${location}\n}\n`;
  it.each([
    bucket('lookup({ "zz-offline1" = "zz-offline1" }, var.region, "US")'),
    bucket("upper(var.region)"),
    bucket('"${var.region}"'),
    bucket("(\n    var.region\n  )"),
    'locals {\n  x = { "region" = "US" }\n}\n',
    'provider "google" {\n  alias  = "us"\n  region = "us-central1"\n}\n',
    // Since PT-10a3: a key spelled with an escape, a template of a literal or parentheses.
    'locals {\n  x = { "loc\\u0061tion" = "US" }\n}\n',
    'locals {\n  x = { "\\U00000072egion" = "US" }\n}\n',
    'locals {\n  x = { ("location") = "US" }\n}\n',
    'locals {\n  x = { "${"loc"}ation" = "US" }\n}\n',
    'locals {\n  x = { ("${ "reg" }${"ion"}") = var.region, "z" = "US" }\n}\n',
    // And the same keys across lines HCL reads as one.
    'locals {\n  x = { (\n    "location"\n  ) = "US" }\n}\n',
    'locals {\n  x = { ("location"\n  ) = "US" }\n}\n',
  ])("refuses a location or region written %j, not var.region alone", (text) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([`${ROOT}/extra.tf: a location not var.region`]);
  });

  it("refuses a template directive, which could spell any key", () => {
    const text = 'locals {\n  x = { "%{if true}location%{endif}" = "US" }\n}\n';
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([`${ROOT}/extra.tf: a template directive`]);
  });

  // A string runs past a line's end only inside an open `${`, where a `#` or `//` comment is quoted text to the
  // preflight and so stays in the joined line: the first two spell `location` and `region` in OpenTofu 1.13.11.
  const quoted = `${ROOT}/extra.tf: a line ending inside a string`;
  it.each([
    ['locals {\n  x = { "loc${ # c\n  "a"}tion" = "US" }\n}\n', [quoted]],
    ['locals {\n  x = { "reg${ // c\n  "i"}on" = "US" }\n}\n', [quoted]],
    ['locals {\n  x = { "${\n    "reg"}ion" = "US" }\n}\n', [quoted, `${ROOT}/extra.tf: a location not var.region`]],
    ['output "x" {\n  value = "${upper(\n    "a")}"\n}\n', [quoted]],
  ])("refuses a line ending inside a string, %j", (text, problems) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual(problems);
  });

  it("passes code spanning lines whose every line closes its strings", () => {
    const text =
      'locals {\n  x = merge(\n    { "a" = "${var.region}-x" }, # "an odd quote in a comment\n' +
      '    { b = upper(\n      "c"\n    ) }, // and "another\n  )\n  y = [\n    "a\\"b",\n    "d",\n  ]\n}\n';
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([]);
  });

  it("passes a location written var.region alone, at any depth, and the words inside a string", () => {
    const text =
      'resource "google_secret_manager_secret" "x" {\n  replication {\n    user_managed {\n' +
      '      replicas { location = var.region }\n    }\n  }\n  annotations = { note = "region = US" }\n}\n' +
      'locals {\n  x = { "loc\\u0061tion" = var.region }\n}\n' +
      'locals {\n  y = merge(\n    { z = 1 },\n    { location = var.region }\n  )\n}\n';
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([]);
  });

  it.each([
    `${ROOT}/override.tf`,
    `${ROOT}/main_override.tf`,
    `${ROOT}/main.tofu`,
    `${ROOT}/main.tf.json`,
    `${ROOT}/fake.auto.tfvars`,
    `${ROOT}/terraform.tfvars`,
    `${ROOT}/terraform.tfstate`,
    `${ROOT}/sub/main.tf`,
    `${ROOT}/.terraform/modules/x/main.tf`,
  ])("refuses %s in the root, which it reads as nothing else", (path) => {
    const [first = ""] = path.slice(ROOT.length + 1).split("/");
    expect(preflight(copy({ [path]: "\n" }))).toContain(`${ROOT}/${first}: not a root file this check reads`);
  });

  it.each(["infra/other/main.tf", "tests/infra/main.tofu", "docs/x.tf.json", "plan.tfplan", "x/.terraform.lock.hcl"])(
    "refuses %s outside the root",
    (path) => {
      expect(preflight(copy({ [path]: "\n" }))).toContain(`${path}: OpenTofu outside ${ROOT}`);
    },
  );

  it.each([
    ["a second provider", `${lock}\nprovider "registry.opentofu.org/hashicorp/null" {\n  version = "3.2.4"\n}\n`],
    ["another version", lock.replaceAll('"8.12.0"', '"8.11.0"')],
    ["no hash", lock.replace(/ {4}"[hz][1h]:.*\n/g, "")],
    ["no h1 hash", lock.replace(/ {4}"h1:.*\n/g, "")],
  ])("refuses a lock file with %s", (_, text) => {
    expect(preflight(copy({ [`${ROOT}/.terraform.lock.hcl`]: text }))).toEqual([
      `${ROOT}/.terraform.lock.hcl: not the pinned provider alone, with its hashes`,
    ]);
  });
});

describe("the files Git keeps", () => {
  const git = (...args: string[]): string => {
    const run = spawnSync("git", args, { cwd: REPO, encoding: "utf8" });
    expect(run.status).toBe(0);
    return run.stdout;
  };

  it("hold no state, plan, provider folder or input file but the fixture", () => {
    const kept = git("ls-files").split("\n");
    const written = /\.tfstate|\.tfplan$|(?:^|\/)plan\.json$|(?:^|\/)\.terraform\/|\.tfvars/;
    const tofu = kept.filter((path) => written.test(path));
    expect(tofu).toEqual([`${ROOT}/ci-fixture.tfvars`]);
  });

  it("ignore what OpenTofu writes and any other input file", () => {
    const paths = [
      `${ROOT}/.terraform/providers/x`,
      `${ROOT}/terraform.tfstate`,
      `${ROOT}/terraform.tfstate.backup`,
      `${ROOT}/ci.tfplan`,
      `${ROOT}/plan.json`,
      `${ROOT}/production.tfvars`,
      `${ROOT}/ci-fixture.tfvars`,
    ];
    const ignored = git("check-ignore", "--no-index", ...paths.slice(0, -1)).trim().split("\n");
    expect(ignored).toEqual(paths.slice(0, -1));
    const fixture = spawnSync("git", ["check-ignore", "--no-index", paths.at(-1) ?? ""], { cwd: REPO });
    expect(fixture.status).toBe(1);
  });
});
