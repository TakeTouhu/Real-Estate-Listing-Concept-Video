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
      'locals {\n  module = {}\n  data   = "x"\n  dynamic = true\n}\n';
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([]);
  });

  // A load balancer's backend shares the keyword (PT-10a11, ADR-0219 "Built in PT-10a11"): only the label-less line
  // one level inside a backend service passes; a labelled one, another place or another resource stays refused.
  const service = (body: string): string => `resource "google_compute_backend_service" "x" {\n${body}}\n`;
  it.each([
    [service('  backend "gcs" {}\n'), ["a backend block"]],
    [service("  log_config {\n    backend {\n    }\n  }\n"), ["a backend block"]],
    [service("  backend{\n  }\n"), ["a backend block"]],
    [`${service("  backend {\n  }\n")}backend {\n}\n`, ["a backend block"]],
    ['resource "google_compute_url_map" "x" {\n  backend {\n  }\n}\n', ["a backend block"]],
    [`terraform {\n${service("  backend {\n  }\n")}}\n`, ["a backend block", "a terraform block outside versions.tf"]],
  ])("refuses a backend block but a backend service's own, %j", (text, problems) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual(problems.map((p) => `${ROOT}/extra.tf: ${p}`));
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: service("  backend {\n    group = \"x\"\n  }\n") }))).toEqual([]);
  });

  // P13's written half (PT-10a2, ADR-0214 Decision 5): the plan's JSON reads each of these as `var.region`, or the
  // last as an alias it does not plan, so only the text tells them apart.
  const bucket = (location: string): string => `resource "google_storage_bucket" "x" {\n  location = ${location}\n}\n`;
  it.each([
    bucket('lookup({ "zz-offline1" = "zz-offline1" }, var.region, "US")'),
    bucket("upper(var.region)"),
    bucket("(\n    var.region\n  )"),
    'locals {\n  x = { "region" = "US" }\n}\n',
    'provider "google" {\n  alias  = "us"\n  region = "us-central1"\n}\n',
    // Since PT-10a3: a key spelled with an escape or parentheses.
    'locals {\n  x = { "loc\\u0061tion" = "US" }\n}\n',
    'locals {\n  x = { "\\U00000072egion" = "US" }\n}\n',
    'locals {\n  x = { ("location") = "US" }\n}\n',
    // And the same keys across lines HCL reads as one.
    'locals {\n  x = { (\n    "location"\n  ) = "US" }\n}\n',
    'locals {\n  x = { ("location"\n  ) = "US" }\n}\n',
  ])("refuses a location or region written %j, not var.region alone", (text) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([`${ROOT}/extra.tf: a location not var.region`]);
  });

  // No root file holds a template or heredoc, comments included (PT-10a3): the rechecks spelled keys past a line
  // read with them, and each form is valid HCL in OpenTofu 1.13.11. A line ending inside a string is a second guard.
  const extra = (problem: string): string => `${ROOT}/extra.tf: ${problem}`;
  const [interpolation, directive] = [extra("a template interpolation"), extra("a template directive")];
  const [strip, heredoc] = [extra("a template strip marker"), extra("a heredoc")];
  const [quoted, located] = [extra("a line ending inside a string"), extra("a location not var.region")];
  it.each([
    ['locals {\n  x = { "loc${"${ # c\n"a"}"}tion" = "US" }\n}\n', [interpolation]],
    ['locals {\n  x = { "location ${~""}" = "US" }\n}\n', [interpolation]],
    ['locals {\n  x = { "loc ${~"ation"}" = "US" }\n}\n', [interpolation]],
    ['locals {\n  x = { "location${""~} " = "US" }\n}\n', [interpolation, strip]],
    ['locals {\n  x = { (<<EOT\nlocation${""~}\nEOT\n) = "US" }\n}\n', [interpolation, strip, heredoc]],
    ['locals {\n  x = { "loc${ # c\n  "a"}tion" = "US" }\n}\n', [interpolation, quoted]],
    ['locals {\n  x = { "reg${ // c\n  "i"}on" = "US" }\n}\n', [interpolation, quoted]],
    // Once [quoted, located], when a template of literals was read as its text; the outright refusal replaced that.
    ['locals {\n  x = { "${\n    "reg"}ion" = "US" }\n}\n', [interpolation, quoted]],
    ['output "x" {\n  value = "${upper(\n    "a")}"\n}\n', [interpolation, quoted]],
    [bucket('"${var.region}"'), [interpolation, located]],
    ['locals {\n  x = { "$${x}" = "US" }\n}\n', [interpolation]],
    ['locals {\n  x = { "%{if true}location%{endif}" = "US" }\n}\n', [directive]],
    ['locals {\n  x = { "%%{x}" = "US" }\n}\n', [directive]],
    ['locals {\n  x = <<EOT\nregion = "US"\nEOT\n}\n', [heredoc, located]],
    ['output "x" {\n  value = <<-EOT\n    a\n  EOT\n}\n', [heredoc]],
    ['locals {\n  # "${"loc"}ation" = "US"\n  x = 1\n}\n', [interpolation]],
  ])("refuses a template or heredoc, %j", (text, problems) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual(problems);
  });

  it.each([`${ROOT}/ci-fixture.tfvars`, `${ROOT}/.terraform.lock.hcl`])("refuses a template in %s too", (path) => {
    const text = `${readFileSync(join(REPO, path), "utf8")}# \${x}\n`;
    expect(preflight(copy({ [path]: text }))).toEqual([`${path}: a template interpolation`]);
  });

  // HCL reads a line break inside a for expression as a space (PT-10a3): in OpenTofu 1.13.11 each makes a `location`
  // or `region` key. So `=>` may not start a line, and a key on its arrow's line is read, as in the last.
  const arrow = extra("a for expression's => not on its key's line");
  it.each([
    ['locals {\n  x = { for k in ["x"] :\n    "location"\n    => "US" }\n}\n', [arrow]],
    ['locals {\n  x = { for k in ["x"] : "region"\n    => "asia" }\n}\n', [arrow]],
    ['locals {\n  x = { for k in ["x"] : (\n    "location"\n  )\n    # c\n    => "US" }\n}\n', [arrow]],
    ['locals {\n  x = { for k in ["x"] : "loc\\u0061tion"\n    => "US" }\n}\n', [arrow]],
    ['locals {\n  x = { for k in ["x"] : "location" =>\n    "US" }\n}\n', [located]],
  ])("refuses a for expression's key apart from its arrow, %j", (text, problems) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual(problems);
  });

  // The check reads the text `var.region`, which an iterator named `var` shadows (PT-10a3). In OpenTofu 1.13.11 the
  // for expressions set a location from the iterator, also with a line break before it; in the dynamic block
  // `var.region` is the iterator's attribute too, which it lacks, so that one fails validation.
  const iterator = extra("an iterator named var");
  const shadowed = 'zipmap(["region"], ["EU"])';
  it.each([
    `locals {\n  x = [for var in [${shadowed}] : {\n    location = var.region\n  }][0]\n}\n`,
    `locals {\n  x = { for k, var in { a = ${shadowed} } : k => {\n    location = var.region\n  } }\n}\n`,
    `locals {\n  x = [for\n    var in [${shadowed}] : {\n    location = var.region\n  }][0]\n}\n`,
    `locals {\n  x = [for k,\n    var in [${shadowed}] : {\n    location = var.region\n  }][0]\n}\n`,
    `locals {\n  x = [for é, var in [${shadowed}] : {\n    location = var.region\n  }][0]\n}\n`,
    `locals {\n  x = [for kñ,\n    var in [${shadowed}] : {\n    location = var.region\n  }][0]\n}\n`,
  ])("refuses an iterator named var, %j", (text) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([iterator]);
  });

  it("refuses an iterator named var in a dynamic block, and the dynamic block itself (PT-10a4)", () => {
    const text =
      'resource "google_secret_manager_secret" "x" {\n  replication {\n    user_managed {\n' +
      '      dynamic "replicas" {\n        for_each = [1]\n        iterator = var\n' +
      "        content {\n          location = var.region\n        }\n      }\n    }\n  }\n}\n";
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([iterator, extra("a dynamic block")]);
  });

  // A dynamic block is left out of the plan's configuration (measured in OpenTofu 1.13.11), so P7 would read what it
  // writes only through the planned value; the preflight refuses one in any root file (PT-10a4, ADR-0215 Decision 7).
  const rule = '      action {\n        type = "Delete"\n      }\n      condition {\n        age = 30\n      }\n';
  it.each([
    `resource "google_storage_bucket" "x" {\n  dynamic "lifecycle_rule" {\n    for_each = [1]\n    content {\n${rule}` +
      "    }\n  }\n}\n",
    'resource "google_storage_bucket" "x" {\n  dynamic"soft_delete_policy"{\n    for_each = []\n' +
      "    content {\n      retention_duration_seconds = 0\n    }\n  }\n}\n",
    'resource "google_storage_bucket" "x" {\n  lifecycle_rule {\n    dynamic "condition" {\n      for_each = [1]\n' +
      "      content {\n        age = 30\n      }\n    }\n  }\n}\n",
  ])("refuses a dynamic block, %j", (text) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([extra("a dynamic block")]);
  });

  // A file read copies the operator's machine into the plan, the state and Google, and a new-at-apply value hides text
  // from P2's scan; the root needs neither (PT-10a5). Any name starting `file` is refused, and a `-` before a name may
  // be subtraction.
  it.each([
    ['locals {\n  x = try(filebase64sha256("k.json"), "none")\n}\n', "filebase64sha256"],
    ['locals {\n  x = try(filebase64sha512("k.json"), "none")\n}\n', "filebase64sha512"],
    ['locals {\n  x = try(0-file("n"), 0)\n}\n', "file"],
    ['locals {\n  x = try(-file("n"), 0)\n}\n', "file"],
    ['locals {\n  x = abspath(path.module)\n}\n', "abspath"],
    ['locals {\n  x = pathexpand("~/k.json")\n}\n', "pathexpand"],
    ['locals {\n  x = templatestring(local.t, {})\n}\n', "templatestring"],
    ['locals {\n  x = bcrypt("p")\n}\n', "bcrypt"],
    ['locals {\n  x = try(file(pathexpand("~/.config/gcloud/creds.json")), "none")\n}\n', "file"],
    ['locals {\n  x = core::filebase64 ("k.json")\n}\n', "filebase64"],
    ['locals {\n  x = (templatefile\n    ("t.tftpl", {}))\n}\n', "templatefile"],
    ['locals {\n  x = replace(uuid(), "/.*/", "postgres")\n}\n', "uuid"],
    ['locals {\n  x = timestamp()\n}\n', "timestamp"],
  ])("refuses a call that reads the machine, renders a template or is new at each apply, %j", (text, name) => {
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([
      extra(`a call of ${name}(), refused in the root`),
    ]);
  });

  it("passes those names in a string, a comment or a longer name", () => {
    const text = 'locals {\n  # file("x") and uuid()\n  x = "file(y) timestamp()"\n  y = { filex = 1 }\n}\n';
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([]);
  });

  it("passes code spanning lines whose every line closes its strings", () => {
    const text =
      'locals {\n  x = merge(\n    { "a" = "b-x" }, # "an odd quote in a comment\n' +
      '    { b = upper(\n      "c"\n    ) }, // and "another\n  )\n  y = [\n    "a\\"b",\n    "d",\n  ]\n}\n';
    expect(preflight(copy({ [`${ROOT}/extra.tf`]: text }))).toEqual([]);
  });

  it("passes a location written var.region alone, at any depth, and the words inside a string", () => {
    const text =
      'resource "google_secret_manager_secret" "x" {\n  replication {\n    user_managed {\n' +
      '      replicas { location = var.region }\n    }\n  }\n  annotations = { note = "region = US" }\n}\n' +
      'locals {\n  x = { "loc\\u0061tion" = var.region }\n  w = { "\\u0024{x}" = "US" }\n' +
      '  v = "for var in x, iterator = var"\n}\n' +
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
