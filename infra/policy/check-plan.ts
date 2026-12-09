/**
 * The infrastructure policy engine (PT-10a2, ADR-0214). It reads OpenTofu's plan JSON (`tofu show -json`) and the
 * provider's schema (`tofu providers schema -json`), and refuses what a rule forbids. Each refusal names its rule id,
 * an address and the problem. It prints no input's value: an API's name only in the form of a Google API's, and an
 * address as the plan writes it, so only an instance key the code took from an input would show one. A later
 * milestone adds the rule for what it builds, with its id.
 *
 * Like the preflight, it imports only `node:` built-ins and its own JSON lists, so the pinned Node.js image runs it by
 * type stripping with no network: `node infra/policy/check-plan.ts <plan.json> <schema.json> [--real]`. It prints each
 * refusal and exits 1, and refuses any other argument with exit 2; a file it cannot read as JSON is refused with one
 * fixed line, never a piece of it. `--fields <schema.json>` prints the field list `schema-fields.json` holds (PT-10a3).
 * Vitest imports the same rules. Since PT-10a5 P2 also reads the repository's `infra` and `tests/infra` folders as
 * text; since PT-10a8 P7 and P9 read our ClamAV image's two files; since PT-10a10 P3, P9, P10 and P14 read the web
 * service (ADR-0219); since PT-10a11 P4 reads the load balancer, and P13 admits its global types alone (ADR-0219,
 * "Built in PT-10a11"); since PT-10a12 P1, P3, P6, P7 and P14 read the migrate and ops jobs, P11 every image, and P12
 * takes `workloads` off too (ADR-0220); since PT-10a12b P6 and P8 read who may run the ops job and read its record, and
 * P16 two record buckets (ADR-0220, "Built in PT-10a12b"). Since PT-10a14 a third argument, `--real`, reads P12 for a
 * plan of real inputs: no input may hold a fake value or shape of CI's fixture, and every other rule reads both plans
 * alike (ADR-0221). Since PT-10b2 P1 admits the three monitoring types and P7 classifies their fields, each alert
 * threshold and severity the owner's; no monitoring resource is declared yet (ADR-0223). Since PT-10b3 P17 holds the
 * alert channels, email alone from `var.alert_recipients`, P1 refuses an uptime check and a snooze as triggers, P2 a
 * channel's `sensitive_labels`, and P13 names the three monitoring types global; P17 also reads `--real`, for the
 * recipients' hosts alone (ADR-0223, "Built in PT-10b3"). Since PT-10b4 P17 also holds the six counters of the upload
 * path's log lines, project-scoped, each filter as listed (ADR-0223, "Built in PT-10b4"). Since PT-10b5 P17 also
 * holds the alert policies `monitoring.json` lists, none before PT-10b7, and reads their runbooks' headings in
 * `docs/operator-procedures.md` (ADR-0223, "Built in PT-10b5"). Since PT-11b4 P2 holds ten containers, the tenth the
 * database server's CA, P6 holds its readers to the three workload accounts, and P8 lets the ops account read it
 * (ADR-0228). Since PT-11b5 P3 admits one volume, that CA read-only by a version's number, mounted at one directory
 * on the web container and each job's one container, and refuses any other volume or mount on them (ADR-0228).
 * Since PT-11b6b P1 admits the database's private DNS zone and record, the twelfth API, Cloud DNS, enabled; P15 holds
 * the two, P13 reads them as global with no place, and P7 their record's TTL as the owner's. Since PT-11a7 jobs.json
 * lists the check job, planned only with `first_deployment_checks` on too, so P1, P3, P6, P11 and P14 read it; P1
 * holds its OpenTofu guard against a destroy off, the other two's on, and P7 the owner's V44 and V45; and no rule
 * reads its delete alone with that input planned off, the apply removing it after G1 (ADR-0230). Since PT-11a8 P1
 * refuses `vpc_access` on the check job, written or planned; with --real P12 refuses that input on outside staging,
 * and admits `checks_image`'s digest of zeros while the job is not planned, every other image input's rule unchanged.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import approved from "../approved-values.json" with { type: "json" };
import apis from "./apis.json" with { type: "json" };
import iam from "./iam.json" with { type: "json" };
import inputs from "./inputs.json" with { type: "json" };
import jobs from "./jobs.json" with { type: "json" };
import logging from "./logging.json" with { type: "json" };
import monitoring from "./monitoring.json" with { type: "json" };
import notTime from "./not-time.json" with { type: "json" };
import types from "./resource-types.json" with { type: "json" };
import schemaFields from "./schema-fields.json" with { type: "json" };
import secrets from "./secrets.json" with { type: "json" };
import timeFields from "./time-fields.json" with { type: "json" };
import webEnv from "./web-env.json" with { type: "json" };

/** Each rule's id and what it holds. */
export const RULES = {
  P1: "No scheduler, trigger or other provider, and nothing OpenTofu itself runs (ADR-0054 Decision 7); " +
    "exactly the one service and the migrate and ops jobs with workloads on, none off, and the check job only with " +
    "first_deployment_checks on too; each job one task at a time, and OpenTofu's guard against a destroy on each " +
    "but the check job, whose delete alone with that input off is none planned; no vpc_access on the check job, " +
    "written or planned",
  P2: "No secret value or key anywhere: containers alone, the ten listed; secret names only by reference",
  P3: "Each image's own entrypoint: no command or args on the web image (ADR-0175 Decision 5) or a job's " +
    "one container, so the ops job's arguments are given for each run (ADR-0206 Decision 4); no sandbox, and no " +
    "volume but the database server's CA, read-only by a version's number at one directory of each reader",
  P4: "Web traffic only through the one global load balancer: HTTPS, port 80 redirecting, no CDN, bucket or run.app",
  P5: "Exactly one bucket: private, in the region, never destroyed by an apply; no public member anywhere",
  P6: "Exactly the listed accounts, custom roles and bindings; no key, and no project role but a runner's one view; " +
    "default accounts deprivileged; the database server's CA read by each workload account, by the accessor alone",
  P7: "Every time, retry, backup, retention and lifecycle value, and every alert threshold and severity, " +
    "the owner's, as listed; no OpenTofu timeouts",
  P8: "The ops run model (ADR-0206 Decision 4): one or two people run the ops job alone, by a role of run. " +
    "permissions with no update, delete or policy, and read its view alone; none on a secret; the ops account its " +
    "own and the database server's CA",
  P9: "Our ClamAV image: exactly the listed clamd.conf and image settings, on loopback, with no signature download; " +
    "the web service's sidecar from it, with no port, setting or command, the web app scanning on 127.0.0.1:3310",
  P10: "KEEP_ALIVE_TIMEOUT whole milliseconds above 0, on the web container alone (C-11)",
  P11: "Every container's image its own input alone, planned by digest in the project's own registry; no worker image",
  P12: "Exactly the listed inputs, none with a default, and CI's fixture holding their fixed fake values; " +
    "with --real, a plan of real inputs holding none of the fixture's fake values or shapes, but checks_image's " +
    "digest of zeros while the check job is not planned, and first_deployment_checks on in staging alone",
  P13: "Every location referencing var.region alone and planned in that region; global only the listed types, " +
    "the alert policy, log-based metric and notification channel among them, kept by Cloud Monitoring with no place, " +
    "and the database's private DNS zone and record, kept by Cloud DNS with no place",
  P14: "The web container's and each job's environment exactly web-env.json's and jobs.json's names; each secret " +
    "from its own container, by number",
  P15: "Exactly one Cloud SQL instance and database: PostgreSQL 16 Enterprise, private, never deleted, in the " +
    "region, its server CA mode Google's shared CA, GOOGLE_MANAGED_CAS_CA, written and planned, with no CA pool; " +
    "its private name: exactly one private DNS zone, seen from the one network alone, named from the instance, " +
    "and in it exactly one A record holding the instance's private IP alone, with no routing policy",
  P16: "Exactly the listed log buckets, two of them records, sinks, exclusions and view: in the region, unlocked, " +
    "no token URL kept",
  P17: "Monitoring as listed: with workloads on, one email channel per alert_recipients entry, from that input " +
    "alone, by count; none off; its texts as monitoring.json lists them; with --real, no recipient under a reserved " +
    "or local name; with workloads on, exactly the listed log counters, project-scoped DELTA INT64 counts on the " +
    "listed filter, labelled by code or route alone; none off; with workloads on, exactly the listed alert policies, " +
    "none off, each one threshold condition of the listed shape, severity, filter and texts, sending to the channel " +
    "resource whole, within the Google limits P17.5 lists, naming its runbook's heading in docs/operator-procedures.md",
} as const;
export type RuleId = keyof typeof RULES;
/** How P12 reads the inputs (PT-10a14, ADR-0221): CI's fixture plan, the default, or a plan of real inputs. */
export type Mode = "ci" | "real";
/** The one argument that asks for real-plan mode, given third, after the plan and the schema (ADR-0221). */
export const REAL = "--real";

/** One refusal: the rule, the address it is about, and the problem. */
export interface Refusal {
  readonly rule: RuleId;
  readonly address: string;
  readonly problem: string;
}

/** The one provider (ADR-0212 Decision 1). */
const PROVIDER = "registry.opentofu.org/hashicorp/google";
/** A resource's fields that start or trigger work, refused when written or planned (P1). */
const TRIGGER_FIELDS = ["start_execution_token", "run_execution_token", "rotation", "topics"];
/** The fields that name where something is kept or runs (P13). */
const LOCATION_FIELDS = new Set(["location", "region"]);
/** A Google API's name, the one form of a planned API name a refusal prints (P1). */
const API_NAME = /^[a-z0-9-]+\.googleapis\.com$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const object = (value: unknown): Record<string, unknown> => (isObject(value) ? value : {});
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
/** An object's own keys and values, so a name such as `__proto__` is never read from the prototype. */
const own = (value: unknown): Map<string, unknown> => new Map(Object.entries(object(value)));
/** Written or planned: neither null nor an empty block list. */
const isSet = (value: unknown): boolean =>
  value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0);
/** An expression in the configuration holding a constant or references; a computed one may hold neither. */
const isExpression = (value: unknown): boolean =>
  isObject(value) && ("references" in value || "constant_value" in value);

const configuration = (plan: unknown): Record<string, unknown> => object(object(plan).configuration);
const rootModule = (plan: unknown): Record<string, unknown> => object(configuration(plan).root_module);
/** The resources and data sources the code declares, each once. */
const declared = (plan: unknown): Record<string, unknown>[] => list(rootModule(plan).resources).map(object);
/**
 * Each planned instance, with its values after the change; since PT-11a7 not the check job's delete alone with
 * `first_deployment_checks` planned off, which no rule reads as planned (ADR-0230 Decision 5).
 */
const changes = (plan: unknown): Record<string, unknown>[] =>
  list(object(plan).resource_changes).map(object).filter((c) => !removesChecks(plan, c));
const after = (change: Record<string, unknown>): Record<string, unknown> => object(object(change.change).after);

/** P1: the type allowlist, the provider, modules, provisioners, the fields that trigger work and the APIs. */
function p1(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P1", address, problem });
  for (const [key, provider] of Object.entries(object(configuration(plan).provider_config))) {
    const name = text(object(provider).full_name);
    if (name !== PROVIDER) refuse(`provider.${key}`, `the provider ${name || "unnamed"}, not ${PROVIDER}`);
  }
  for (const name of Object.keys(object(rootModule(plan).module_calls))) refuse(`module.${name}`, "a module");

  for (const resource of [...declared(plan), ...changes(plan)]) {
    const address = text(resource.address);
    const type = text(resource.type);
    const kind = resource.mode === "data" ? `data.${type}` : type;
    if (!types.allowed.includes(kind)) {
      const trigger = types.triggers.some((prefix) => type.startsWith(prefix));
      refuse(address, `${kind}, ${trigger ? "a scheduler, trigger or event type" : "not on resource-types.json"}`);
    }
    if (list(resource.provisioners).length > 0) refuse(address, "a provisioner");
    if ("provider_name" in resource && resource.provider_name !== PROVIDER) {
      refuse(address, `the provider ${text(resource.provider_name) || "unnamed"}, not ${PROVIDER}`);
    }
    const written = object(resource.expressions);
    for (const field of TRIGGER_FIELDS) {
      if (field in written || isSet(after(resource)[field])) refuse(address, `${field}, which starts or triggers work`);
    }
  }

  // The APIs this code enables are exactly apis.json, the list G1 compares the project with, and destroying the code
  // leaves each on (ADR-0212 Decision 6; PT-10a3).
  const enabled = new Set<string>();
  for (const change of changes(plan).filter((c) => c.type === "google_project_service" && c.mode === "managed")) {
    if (!isObject(object(change.change).after)) {
      refuse(text(change.address), "an API with no planned values, such as one destroyed");
      continue;
    }
    if (after(change).disable_on_destroy !== false) refuse(text(change.address), "disable_on_destroy, not false");
    const service = after(change).service;
    if (typeof service !== "string") refuse(text(change.address), "an API not known when planned");
    else if (!apis.includes(service)) {
      refuse(text(change.address), `${API_NAME.test(service) ? `the API ${service}` : "an API"}, not on apis.json`);
    }
    else enabled.add(service);
  }
  for (const api of apis.filter((name) => !enabled.has(name))) {
    refuse("google_project_service", `the API ${api}, on apis.json but not enabled`);
  }

  // C-17 (PT-10a10, ADR-0219): exactly one Cloud Run service, the web service at its own address, with `workloads`
  // on, and none with it off. Since PT-10a12 (ADR-0220) the same of each job of jobs.json, at its own address; since
  // PT-11a7 (ADR-0230) the check job's also needs `first_deployment_checks` on.
  const workloads = object(object(object(plan).variables).workloads).value;
  const checks = object(object(object(plan).variables)[CHECKS_ON]).value;
  const services = changes(plan).filter((c) => c.type === SERVICE && c.mode === "managed");
  const state = workloads ? "on, not exactly one" : "off, not none";
  if (typeof workloads !== "boolean") refuse("var.workloads", "not planned true or false");
  else if (services.length !== (workloads ? 1 : 0)) {
    refuse(SERVICE, `${services.length} planned with workloads ${state}`);
  }
  for (const resource of [...declared(plan), ...changes(plan)].filter((r) => r.type === SERVICE)) {
    if (base(text(resource.address)) !== WEB) refuse(text(resource.address), `a Cloud Run service other than ${WEB}`);
  }
  const planned = changes(plan).filter((c) => c.type === JOB && c.mode === "managed");
  for (const resource of [...declared(plan), ...planned].filter((r) => r.type === JOB)) {
    if (!JOBS.has(base(text(resource.address)))) refuse(text(resource.address), "a Cloud Run job not on jobs.json");
  }
  if (typeof checks !== "boolean") refuse(`var.${CHECKS_ON}`, "not planned true or false");
  for (const address of typeof workloads === "boolean" ? JOBS.keys() : []) {
    if (address === CHECKS && typeof checks !== "boolean") continue;
    const count = planned.filter((c) => base(text(c.address)) === address).length;
    const gated = address === CHECKS && workloads;
    const why = !gated ? `workloads ${state}` : checks ? `workloads and ${CHECKS_ON} on, not exactly one` :
      `${CHECKS_ON} off, not none`;
    if (count !== (workloads && (!gated || checks) ? 1 : 0)) refuse(address, `${count} planned with ${why}`);
  }
  // Each job keeps the name the record's filter names (ADR-0217) and runs one task at a time; the migrate and ops
  // jobs keep OpenTofu's guard against a destroy and the check job does not, the input turned off removing it
  // (ADR-0230).
  for (const change of planned.filter((c) => JOBS.has(base(text(c.address))) && isObject(object(c.change).after))) {
    const [address, values] = [text(change.address), after(change)];
    if (values.name !== jobOf(base(address)).name) refuse(address, "name, not jobs.json's");
    for (const [path, value] of jobShape(base(address))) {
      const set = at(values, path.split("."));
      if (set.length === 0 || !set.every((v) => v === value)) refuse(address, `${path}, not planned as ${value}`);
    }
  }
  // The check job has no path to the database's network (C-8, S2; PT-11a8): no `vpc_access`, written or planned.
  for (const resource of [...declared(plan), ...planned].filter((r) => base(text(r.address)) === CHECKS)) {
    const node = "expressions" in resource ? resource.expressions : after(resource);
    if (at(node, ["template", "template", "vpc_access"]).some(isSet)) {
      refuse(text(resource.address), "vpc_access, a path to the database's network");
    }
  }
  return found;
}

/** The one bucket's type, the settings it may not have, and a member that would open anything to the public (P5). */
const BUCKET = "google_storage_bucket";
const NOT_ON_BUCKET = ["cors", "website", "custom_placement_config"];
const PUBLIC = /(?<!\w)all(?:Authenticated)?Users(?!\w)/;
/** Every string at or below `node`. */
const strings = (node: unknown): string[] =>
  typeof node === "string" ? [node] : Array.isArray(node) || isObject(node) ? Object.values(node).flatMap(strings) : [];

/**
 * P5 (PT-10a4, ADR-0215): exactly one bucket is planned; it has uniform access, public access prevention enforced,
 * no force destroy and the deletion policy `PREVENT`, is planned in the region and never destroyed or replaced, and
 * has no CORS, website, custom placement or locked retention, written or planned; and no resource names `allUsers` or
 * `allAuthenticatedUsers`, written or planned.
 */
function p5(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P5", address, problem });
  const buckets = changes(plan).filter((c) => c.type === BUCKET && c.mode === "managed");
  if (buckets.length !== 1) refuse(BUCKET, `${buckets.length} planned, not exactly one bucket`);
  const region = text(object(object(object(plan).variables).region).value).toLowerCase();
  for (const change of buckets) {
    const address = text(change.address);
    const values = after(change);
    const written = object(declared(plan).find((resource) => resource.address === base(address))?.expressions);
    if (list(object(change.change).actions).includes("delete")) refuse(address, "destroyed or replaced by this plan");
    if (!isObject(object(change.change).after)) continue;
    const required = [
      ["uniform_bucket_level_access", true],
      ["public_access_prevention", "enforced"],
      ["force_destroy", false],
      ["deletion_policy", "PREVENT"],
    ] as const;
    for (const [field, value] of required) {
      if (values[field] !== value) refuse(address, `${field}, not ${String(value)}`);
    }
    const location = values.location;
    if (typeof location !== "string" || location.toLowerCase() !== region || region === "") {
      refuse(address, "location, not planned as the region");
    }
    for (const field of NOT_ON_BUCKET) {
      if (field in written || isSet(values[field])) refuse(address, `${field}, written or planned`);
    }
    const lock = ["retention_policy", "is_locked"];
    const locked = [...at(values, lock), ...at(object(change.change).after_unknown, lock)];
    if (locked.includes(true)) refuse(address, "a locked retention policy");
  }
  for (const resource of [...declared(plan), ...changes(plan)]) {
    const member = [...strings(resource.expressions), ...strings(after(resource))].find((s) => PUBLIC.test(s));
    if (member !== undefined) refuse(text(resource.address), `${PUBLIC.exec(member)?.[0] ?? ""}, a public member`);
  }
  return found;
}

/** The types that hold a secret's value or an account's key, in the plan and the state (P2). */
const SECRET_TYPES = new Set(["google_secret_manager_secret_version", "google_service_account_key", "google_sql_user"]);
/**
 * The fields that hold a value no plan may carry (P2). Since PT-10b3 a channel's `sensitive_labels` block, where the
 * pinned provider takes a token, a password or a service key (ADR-0223 Decision 5); an email channel needs none.
 */
const SECRET_FIELDS = ["root_password", "root_password_wo", "secret_data", "sensitive_labels"];
/**
 * What no planned or written string and no scanned file may hold (P2, C-9): a PEM block, a URL with a password, a
 * PostgreSQL URL, a Google API key, an OAuth access token or an account's key file. No pattern matches its own text.
 */
const LEAKS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z0-9 ]+-----/, "a PEM block"],
  [/[a-z][a-z0-9+.-]*:\/\/[^\s/?#@"'`]*:[^\s/?#@"'`]*@/i, "a URL with a password"],
  [/postgres(?:ql)?:\/\//i, "a PostgreSQL URL"],
  [/AIza[0-9A-Za-z_-]{35}/, "a Google API key"],
  [/ya29\.[0-9A-Za-z_-]+/, "an OAuth access token"],
  [/"private_key"\s*:/, "an account's key file"],
];
const BANNED_ENV = new RegExp(secrets.bannedEnv.join("|"), "i");
const PROVIDER_ENV = new RegExp(secrets.providerEnv, "i");
const leaks = (node: unknown): string[] =>
  LEAKS.filter(([pattern]) => strings(node).some((s) => pattern.test(s))).map(([, kind]) => kind);
/**
 * A planned `project` other than `var.project_id`, or one written in the code and still unknown when planned: an
 * expression only known at apply could name any project. One neither written nor known is the provider's, so the
 * input's.
 */
const elsewhere = (plan: unknown, change: Record<string, unknown>): boolean => {
  const project = after(change).project;
  if (typeof project === "string") return project !== text(object(object(object(plan).variables).project_id).value);
  const address = base(text(change.address));
  return "project" in object(declared(plan).find((resource) => resource.address === address)?.expressions);
};

/** Each environment entry of each container below `node`, at any depth: a service's and a job's (P2). */
function environment(node: unknown): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(environment);
  return [...own(node)].flatMap(([key, value]) =>
    key === "containers" ? list(value).flatMap((item) => list(object(item).env).map(object)) : environment(value),
  );
}

/**
 * P2 (PT-10a5, C-9): no type or field that holds a secret's value or a key; no input marked sensitive; the secret
 * containers are exactly the ten of `secrets.json` (the tenth since PT-11b4, ADR-0228), in the project, none named
 * for a provider; a container's secret name comes only from a secret, and a plain value never has a secret's or a
 * banned name; no provider's setting in either form; and no planned or written string, and no file under `infra` or
 * `tests/infra` but the two skipped paths, holds a leak, and no entry there is a link. It prints a file's path, an
 * address or an environment name, never what matched.
 */
function p2(plan: unknown, lists: Lists): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P2", address, problem });
  for (const resource of [...declared(plan), ...changes(plan)]) {
    const address = text(resource.address);
    if (SECRET_TYPES.has(text(resource.type))) refuse(address, `${kindOf(resource)}, which holds a value or a key`);
    for (const field of SECRET_FIELDS) {
      if (field in object(resource.expressions) || isSet(after(resource)[field])) refuse(address, `${field}, a value`);
    }
    for (const kind of leaks([resource.expressions, after(resource)])) refuse(address, kind);
  }
  for (const kind of leaks(plan).filter((k) => !found.some((refusal) => refusal.problem === k))) refuse("plan", kind);
  for (const [name, variable] of own(rootModule(plan).variables)) {
    if (object(variable).sensitive === true) refuse(`var.${name}`, "an input marked sensitive");
  }

  const planned = new Set<string>();
  for (const change of changes(plan).filter((c) => c.type === "google_secret_manager_secret" && c.mode === "managed")) {
    const [address, id] = [text(change.address), after(change).secret_id];
    if (elsewhere(plan, change)) refuse(address, "a secret container in another project");
    else if (typeof id !== "string") refuse(address, "a secret container not known when planned");
    else if (id.split(/[^A-Za-z0-9]+/).some((word) => secrets.providers.includes(word.toLowerCase()))) {
      refuse(address, "a secret container named for a provider");
    } else if (!secrets.containers.includes(id)) refuse(address, "a secret container not on secrets.json");
    else if (planned.has(id)) refuse(address, `${id}, a secret container planned twice`);
    else planned.add(id);
  }
  for (const id of secrets.containers.filter((name) => !planned.has(name))) {
    refuse("google_secret_manager_secret", `${id}, on secrets.json but not planned`);
  }

  for (const change of changes(plan)) {
    for (const entry of environment(after(change))) {
      const [address, name] = [text(change.address), text(entry.name)];
      const secret = list(entry.value_source).some((source) => isSet(object(source).secret_key_ref));
      if (PROVIDER_ENV.test(name)) refuse(address, `${name}, a provider's setting`);
      else if (secret && !secrets.env.includes(name)) refuse(address, `${name}, from a secret, not on secrets.json`);
      else if (!secret && secrets.env.includes(name)) refuse(address, `${name}, a secret's name as a plain value`);
      else if (!secret && BANNED_ENV.test(name)) refuse(address, `${name}, a banned name as a plain value`);
    }
  }
  for (const [file, content] of lists.files()) {
    if (content === null) refuse(file, "a link or other entry that is not a plain file, unread");
    else for (const [pattern, kind] of LEAKS) if (pattern.test(content)) refuse(file, kind);
  }
  return found;
}

/** The two binding types P6 reads, both adding one member to one resource; any other IAM type is refused. */
const BINDINGS = new Set(["google_secret_manager_secret_iam_member", "google_storage_bucket_iam_member"]);
/** The project's audit log settings, the one project-level IAM type P6 allows, exactly as `iam.json` lists them. */
const AUDIT = "google_project_iam_audit_config";
const IAM_TYPE = /_iam_(?:member|binding|policy|audit_config)$/;
/** A workload account's member: its id, then the project's id. */
const ACCOUNT =
  /^serviceAccount:([a-z][a-z0-9-]{4,28}[a-z0-9])@([a-z][a-z0-9-]{4,28}[a-z0-9])\.iam\.gserviceaccount\.com$/;
/** Roles and permissions no account may hold, whatever iam.json says (plan section 10, P6). */
const NEVER_ROLE = /^roles\/(?:owner|editor|viewer|iam\.serviceAccount(?:User|TokenCreator))$|admin/i;
const NEVER_PERMISSION = /^storage\.buckets\.|\.setIamPolicy$|^iam\.serviceAccounts\./;
/** The container holding the database server's CA certificate, public, read by each workload account (ADR-0228). */
const SERVER_CA = "database-server-ca";
/** The one role on it, for each workload account (P6). */
const ACCESSOR = "roles/secretmanager.secretAccessor";
/** A role as it may be printed: a predefined role or a custom role's id, never a project's id. */
const shown = (role: string): string => (/^(?:roles\/)?[A-Za-z0-9_.]+$/.test(role) ? role : "a role");
/**
 * The runners' bindings (PT-10a12b, ADR-0220 "Built in PT-10a12b"), each at its address with its role and the one
 * resource it is on: the runner role on the ops job, and the view accessor on the project conditioned to the view.
 */
const RUNNERS = own(iam.runners);
const lineOf = (address: string): { role: string; on: string } =>
  ({ role: text(object(RUNNERS.get(address)).role), on: text(object(RUNNERS.get(address)).on) });

/**
 * P6 (PT-10a5, C-15, C-20): the workload accounts, the custom role's permissions and the bindings are exactly
 * `iam.json`'s, each in the project; each binding adds one listed account to one planned bucket or secret, never
 * another project's secret of the same name, with no condition; no role or
 * permission on the never list; no key, project-level binding or other IAM type; the project's default accounts
 * deprivileged once, restoring nothing; and every Cloud Run service or job runs as an account. It never prints a
 * member. Since PT-10a6 a custom role's stage is GA or unset, so no binding is made inactive by a disabled role.
 * Since PT-10a7 the project's audit configs turn on exactly the log types `iam.json` lists for each of its services,
 * each service once, with no member exempt (C-24, ADR-0217). Since PT-10a10 a Cloud Run resource's account is known
 * when planned and a listed account of the project, and the web service's is the web account (ADR-0219). Since
 * PT-10a12 each job's is its own account of jobs.json, and a Cloud Run resource not on that list of who runs as whom
 * is refused (ADR-0220). Since PT-10a12b the custom roles include the ops job's runner role, and iam.json's `runners`
 * binds each person of `var.ops_runners` once, with workloads on and none off, by its listed role to its one
 * resource: the runner role on the ops job with no condition, so no expiry (ADR-0207 Q1), and the log view accessor
 * on the project with one condition, naming the ops view's resource alone, Google's way of granting one view
 * (inferred; ADR-0220 "Built in PT-10a12b"). Any other project-level binding is refused. Since PT-11b4 the database
 * server's CA container is read by exactly the accounts of `iam.json`, each by the secret accessor role alone, so
 * every workload can verify the server (ADR-0228); a reader missing or a binding wider is refused even when
 * `iam.json` lists it.
 */
function p6(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P6", address, problem });
  const project = text(object(object(object(plan).variables).project_id).value);
  const managed = (type: string): Record<string, unknown>[] =>
    changes(plan).filter((c) => c.type === type && c.mode === "managed");
  for (const resource of [...declared(plan), ...changes(plan)].filter((r) => r.mode === "managed")) {
    const [address, type] = [text(resource.address), text(resource.type)];
    if (type === "google_service_account_key") refuse(address, "an account key");
    else if (type === AUDIT) {
      const exempt = at(resource.expressions, ["audit_log_config", "exempted_members"]).length > 0;
      const planned = at(after(resource), ["audit_log_config", "exempted_members"]);
      if (exempt || planned.some((members) => list(members).length > 0)) {
        refuse(address, "an audit config exempting members");
      }
    } else if (RUNNERS.has(base(address))) {
      // A runner's binding, read below (PT-10a12b).
    } else if (type.startsWith("google_project_iam_") && IAM_TYPE.test(type)) {
      refuse(address, "a project-level binding");
    } else if ([...RUNNERS.keys()].some((a) => typeOf(a) === type)) {
      refuse(address, `${type}, not at the address iam.json lists`);
    } else if (IAM_TYPE.test(type) && !BINDINGS.has(type)) refuse(address, `${type}, an IAM type P6 does not allow`);
  }

  const accounts = new Set<string>();
  for (const change of managed("google_service_account")) {
    const id = after(change).account_id;
    // An account taken over when it already exists keeps whatever keys and grants were made outside the code.
    // Unset plans null and passes; a value unknown when planned is absent and refused. A delete plans no `after`.
    const ignore = after(change).create_ignore_already_exists;
    if (object(change.change).after !== null && ignore !== false && ignore !== null) {
      const why = "create_ignore_already_exists not false or unset, so an existing account taken over";
      refuse(text(change.address), why);
    }
    if (elsewhere(plan, change)) refuse(text(change.address), "an account in another project");
    else if (typeof id === "string" && accounts.has(id)) {
      refuse(text(change.address), `${id}, an account planned twice`);
    }
    else if (typeof id === "string" && iam.accounts.includes(id)) accounts.add(id);
    else refuse(text(change.address), "an account not on iam.json");
  }
  for (const id of iam.accounts.filter((a) => !accounts.has(a))) refuse("google_service_account", `${id}, not planned`);

  const roles = own(iam.roles);
  const custom = new Set<string>();
  for (const change of managed("google_project_iam_custom_role")) {
    const [address, id] = [text(change.address), text(after(change).role_id)];
    const permissions = list(after(change).permissions).map(text).sort();
    for (const permission of permissions.filter((p) => NEVER_PERMISSION.test(p))) {
      refuse(address, `${permission}, a permission no account may hold`);
    }
    // A role disabled or deprecated leaves its bindings inactive or on the way out (PT-10a6, ADR-0216); unset plans GA.
    const stage = after(change).stage;
    if (object(change.change).after !== null && stage !== "GA" && stage !== null) {
      refuse(address, "a custom role whose stage is not GA or unset");
    }
    if (elsewhere(plan, change)) refuse(address, "a custom role in another project");
    else if (!roles.has(id)) refuse(address, "a custom role not on iam.json");
    else {
      if (!same(permissions, list(roles.get(id)).map(text).sort())) refuse(address, "permissions not iam.json's");
      custom.add(id);
    }
  }
  for (const id of [...roles.keys()].filter((r) => !custom.has(r))) {
    refuse("google_project_iam_custom_role", `${id}, not planned`);
  }

  // Each planned bucket and secret by the name a binding gives it, and each listed binding as one line.
  const targets = new Map<string, string>([
    ...managed(BUCKET).map((c): [string, string] => [`bucket ${text(after(c).name)}`, text(c.address)]),
    ...managed("google_secret_manager_secret").filter((c) => !elsewhere(plan, c)).map((c): [string, string] =>
      [`secret ${text(after(c).secret_id)}`, text(c.address)]),
  ]);
  const listed = [...own(iam.bindings)].flatMap(([account, granted]) =>
    [...own(granted)].flatMap(([role, on]) => list(on).map((target) => `${role} for ${account} on ${text(target)}`)),
  );
  const bound = new Set<string>();
  const caAddress = targets.get(`secret ${SERVER_CA}`);
  const readers = new Set<string>();
  for (const change of changes(plan).filter((c) => c.mode === "managed" && BINDINGS.has(text(c.type)))) {
    const [address, values] = [text(change.address), after(change)];
    const [, id = "", owner = ""] = ACCOUNT.exec(text(values.member)) ?? [];
    const role = text(values.role).replace(`projects/${project}/roles/`, "");
    const named = change.type === "google_storage_bucket_iam_member" ? `bucket ${text(values.bucket)}` :
      `secret ${text(values.secret_id).replace(`projects/${project}/secrets/`, "")}`;
    const target = targets.get(named);
    if (NEVER_ROLE.test(role)) refuse(address, `${shown(role)}, a role no account may hold`);
    if (isSet(values.condition)) refuse(address, "a binding with a condition");
    if (owner !== project || !iam.accounts.includes(id)) refuse(address, "a member not a workload account on iam.json");
    else if (elsewhere(plan, change)) refuse(address, "a binding on another project's secret");
    else if (target === undefined) refuse(address, "a binding on no planned bucket or secret");
    else {
      const binding = `${shown(role)} for ${id} on ${target}`;
      if (!listed.includes(binding)) refuse(address, `${binding}, not on iam.json`);
      bound.add(binding);
      if (target !== caAddress) continue;
      if (role === ACCESSOR) readers.add(id);
      else refuse(address, `${shown(role)} on ${SERVER_CA}, not the accessor role`);
    }
  }
  for (const binding of listed.filter((b) => !bound.has(b))) refuse("iam.json", `${binding}, not planned`);
  if (caAddress !== undefined) {
    for (const id of iam.accounts.filter((a) => !readers.has(a))) refuse(caAddress, `${id}, not reading ${SERVER_CA}`);
  }

  const variables = object(object(plan).variables);
  const [runners, region] = [list(object(variables.ops_runners).value).map(text), text(object(variables.region).value)];
  const workloads = object(variables.workloads).value;
  for (const listedAt of RUNNERS.keys()) {
    const { role, on } = lineOf(listedAt);
    const planned = managed(typeOf(listedAt)).filter((c) => base(text(c.address)) === listedAt);
    const people = new Set<string>();
    for (const change of planned) {
      const [address, values] = [text(change.address), after(change)];
      if (list(object(change.change).actions).includes("delete")) refuse(address, "destroyed or replaced");
      if (!isObject(object(change.change).after)) continue;
      const member = text(values.member);
      if (!runners.includes(member)) refuse(address, "a member not one of var.ops_runners");
      else if (people.has(member)) refuse(address, "a runner bound twice");
      people.add(member);
      const granted = text(values.role).replace(`projects/${project}/roles/`, "");
      if (granted !== role) refuse(address, `${shown(granted)}, not ${role}`);
      if (elsewhere(plan, change)) refuse(address, "a binding in another project");
      const conditions = list(values.condition).map(object);
      if (typeOf(on) === JOB) {
        const where = text(values.location).toLowerCase() === region.toLowerCase() && region !== "";
        if (values.name !== jobOf(on).name || !where) refuse(address, `not on ${on}`);
        if (conditions.length > 0) refuse(address, "a binding with a condition, such as an expiry");
        continue;
      }
      // The view's resource name, built from the project, the region, its bucket's id and its name (inferred form).
      const view = own(own(logging.views).get(on));
      const bucket = text(own(own(logging.buckets).get(text(view.get("bucket")))).get("id"));
      const exact = `resource.name == "projects/${project}/locations/${region}/buckets/${bucket}/views/` +
        `${text(view.get("name"))}"`;
      if (conditions.length !== 1 || conditions[0]?.expression !== exact) {
        refuse(address, `${role}, not conditioned to ${on} alone`);
      }
    }
    if (typeof workloads === "boolean" && planned.length !== (workloads ? runners.length : 0)) {
      const state = workloads ? "on, not one per runner" : "off, not none";
      refuse(listedAt, `${planned.length} planned with workloads ${state}`);
    }
  }

  const logged = own(iam.audit);
  const audited = new Set<string>();
  for (const change of managed(AUDIT)) {
    const [address, service] = [text(change.address), text(after(change).service)];
    const types = list(after(change).audit_log_config).map((config) => text(object(config).log_type)).sort();
    const shown = API_NAME.test(service) ? service : "a service";
    if (list(object(change.change).actions).includes("delete")) {
      refuse(address, "an audit config destroyed or replaced");
    }
    if (!isObject(object(change.change).after)) continue;
    if (elsewhere(plan, change)) refuse(address, "an audit config of another project");
    else if (!logged.has(service)) refuse(address, `${shown}, an audit config not on iam.json`);
    else if (audited.has(service)) refuse(address, `${service}, an audit config planned twice`);
    else {
      const listed = list(logged.get(service)).map(text).sort();
      if (!same(types, listed)) refuse(address, `${service}, log types not iam.json's`);
      audited.add(service);
    }
  }
  for (const service of [...logged.keys()].filter((s) => !audited.has(s))) refuse(AUDIT, `${service}, not planned`);

  const defaults = managed("google_project_default_service_accounts");
  const deprived = defaults.filter((c) => {
    const values = after(c);
    const kept = !list(object(c.change).actions).includes("delete");
    return kept && values.action === "DEPRIVILEGE" && values.restore_policy === "NONE" && values.project === project;
  });
  if (defaults.length !== 1 || deprived.length !== 1) {
    refuse("google_project_default_service_accounts", "the default accounts not deprivileged once, restoring nothing");
  }

  for (const change of changes(plan).filter((c) => /^google_cloud_run_v2_(?:service|job)$/.test(text(c.type)))) {
    const path = change.type === "google_cloud_run_v2_job" ? ["template", "template", "service_account"] :
      ["template", "service_account"];
    const unknown = at(object(change.change).after_unknown, path, (v) => v === true).includes(true);
    const account = at(after(change), path).find((v) => typeof v === "string" && v !== "");
    const [, id = "", owner = ""] = ACCOUNT.exec(`serviceAccount:${text(account)}`) ?? [];
    const expected = RUNS_AS.get(base(text(change.address)));
    if (unknown) refuse(text(change.address), "a Cloud Run resource whose account is not known when planned");
    else if (account === undefined) refuse(text(change.address), "a Cloud Run resource without service_account");
    else if (expected === undefined) refuse(text(change.address), "a Cloud Run resource no account is listed for");
    else if (owner !== project || !iam.accounts.includes(id) || id !== expected) {
      refuse(text(change.address), "a Cloud Run resource not running as its own account on iam.json");
    }
  }
  return found;
}

/** One person, as `variables.tf` validates each of `var.ops_runners` (ADR-0207 Q1; P8). */
const PERSON = /^user:[^@:\s]+@[^@:\s]+$/;
/** What the runner role may never hold, whatever iam.json says (C-16, P8.1). */
const NOT_RUNNING = /update|delete|setIamPolicy/i;

/**
 * P8 (PT-10a12b, ADR-0220 "Built in PT-10a12b"; plan P8, C-16, C-23): the ops run model, a check for each line of
 * ADR-0206 Decision 4. `var.ops_runners` plans one or two different people, each `user:` (ADR-0207 Q1). (1) Arguments
 * only: each permission of a runner's custom role is a `run.` one and none updates, deletes or sets a policy; that a
 * run with overrides may also set its environment, task count and task timeout cannot be held by IAM (inferred), and
 * is the owner's accepted residual risk (ADR-0207 Q1, PT-10 Q11). (2, 3) A member that is not a workload account, or
 * one written from `var.ops_runners`, is bound only at iam.json's runner addresses, and there by the runner role on
 * the ops job, never a predefined role or another job; nothing binds one on the migrate job, an account, the bucket
 * or the project but the view. A public member is P5's. (4) None is on a secret, so no runner receives the
 * credential through IAM. (5) The ops account is bound to read its own secret alone, and since PT-11b4 the database
 * server's CA, a public certificate P6 gives every workload account (ADR-0228). Lines 6 and 7 are P1's and P7's
 * (V12, V13). It prints no member. A member written through a local derived from `var.ops_runners` is read only
 * when planned: with `workloads` on, P6 and P8 refuse its planned member; CI plans both states.
 */
function p8(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P8", address, problem });
  const variables = object(object(plan).variables);
  const project = text(object(variables.project_id).value);
  const given = object(variables.ops_runners).value;
  const people = list(given).map(text);
  if (!Array.isArray(given) || people.length < 1 || people.length > 2 || new Set(people).size !== people.length ||
    !people.every((person) => PERSON.test(person))) {
    refuse("var.ops_runners", "not one or two different people, each user:");
  }
  const lines = [...RUNNERS.keys()].map(lineOf);
  const custom = new Set(lines.map((line) => line.role).filter((role) => !role.startsWith("roles/")));
  const roles = changes(plan).filter((c) => c.type === "google_project_iam_custom_role" && c.mode === "managed");
  for (const change of roles) {
    if (!custom.has(text(after(change).role_id))) continue;
    for (const permission of list(after(change).permissions).map(text)) {
      const name = /^[A-Za-z0-9_.]+$/.test(permission) ? permission : "a permission";
      if (!permission.startsWith("run.")) refuse(text(change.address), `${name}, not a run. permission`);
      else if (NOT_RUNNING.test(permission)) refuse(text(change.address), `${name}, updating, deleting or a policy's`);
    }
  }

  const [opsJob = ""] = lines.filter((line) => typeOf(line.on) === JOB).map((line) => line.on);
  const jobName = (address: string): unknown => jobOf(address).name;
  const opsAccount = `serviceAccount:${text(jobOf(opsJob).account)}@${project}.iam.gserviceaccount.com`;
  const opsSecret = text(own(jobOf(opsJob).secrets).get("DATABASE_URL"));
  for (const resource of [...declared(plan), ...changes(plan)].filter((r) => r.mode === "managed")) {
    const [address, type, written] = [text(resource.address), text(resource.type), "expressions" in resource];
    if (!IAM_TYPE.test(type) || type === AUDIT) continue;
    const values = written ? {} : after(resource);
    const members = [values.member, ...list(values.members)].map(text).filter((m) => m !== "");
    // A public member is P5's; any other but a workload account's is a person's or a group's.
    const person = members.some((m) => !m.startsWith("serviceAccount:") && !PUBLIC.test(m)) ||
      (written && strings(resource.expressions).includes("var.ops_runners"));
    const line = RUNNERS.has(base(address)) ? lineOf(base(address)) : undefined;
    const role = text(values.role).replace(`projects/${project}/roles/`, "");
    const named = [...JOBS.keys()].find((a) => jobName(a) === values.name);
    const job = named === undefined ? "another job" : `the ${named.slice(named.lastIndexOf(".") + 1)} job`;
    if (line !== undefined && typeOf(line.on) === JOB && !written) {
      if (role.startsWith("roles/")) refuse(address, `${shown(role)}, a predefined role for a runner, never widened`);
      if (named !== opsJob) refuse(address, `a runner on ${job}`);
    } else if (person && line === undefined) {
      const what = type.startsWith("google_secret_manager_") ? "a secret, so the credential" :
        type.startsWith("google_cloud_run_v2_job_") ? (written ? "a job" : job) :
          type.startsWith("google_project_") ? "the project beyond the ops view" :
            type.startsWith("google_service_account_") ? "an account" :
              type.startsWith("google_storage_") ? "the bucket" : type;
      refuse(address, `a person bound on ${what}`);
    }
    if (!written && members.includes(opsAccount)) {
      const secret = text(values.secret_id).replace(`projects/${project}/secrets/`, "");
      const itsOwn = type === "google_secret_manager_secret_iam_member" && [opsSecret, SERVER_CA].includes(secret) &&
        values.role === ACCESSOR && members.length === 1;
      if (!itsOwn) refuse(address, `the ops account bound beyond reading ${opsSecret} and ${SERVER_CA}`);
    }
  }
  return found;
}

/** The Cloud SQL types, the one network and its peering, and the database flags no instance may set (P15). */
const INSTANCE = "google_sql_database_instance";
const DATABASE = "google_sql_database";
const NETWORK = "google_compute_network.this";
const PEERING = "google_service_networking_connection.private_services";
/** PostgreSQL's own time limits, each left at 0, no limit, as CI runs (V22). */
const NO_FLAG = new Set(["statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout"]);
/**
 * The server CA mode (PT-11b6, ADR-0229): Google's shared CA, whose server certificate names the instance's DNS name
 * (inferred), since Prisma's strict mode refuses a certificate naming no host (ADR-0226). Written, so no provider or
 * API default can choose it, and planned as written.
 */
const SERVER_CA_MODE = "GOOGLE_MANAGED_CAS_CA";
const SERVER_CA_MODE_PATH = "settings.ip_configuration.server_ca_mode";
/** Each planned value the one instance must hold, by its path. */
const INSTANCE_VALUES: readonly (readonly [string, unknown])[] = [
  ["database_version", "POSTGRES_16"],
  ["deletion_protection", true],
  ["settings.edition", "ENTERPRISE"],
  ["settings.deletion_protection_enabled", true],
  ["settings.ip_configuration.ipv4_enabled", false],
  ["settings.ip_configuration.ssl_mode", "ENCRYPTED_ONLY"],
  [SERVER_CA_MODE_PATH, SERVER_CA_MODE],
  ["settings.insights_config.query_insights_enabled", false],
];
/**
 * What the one instance may not hold, written or planned set: a replica's or a read pool's settings, whose time values
 * no entry lists and whose replica password a state would keep, the managed connection pool, and any path in but the
 * one network's, Private Service Connect or Google's services' private path, and a CA pool, which only the customer's
 * own CA mode reads (PT-11b6, ADR-0229). Each is refused when written, or when planned with a value: neither null,
 * unknown nor an empty list.
 */
const NOT_ON_INSTANCE = [
  "master_instance_name",
  "replica_configuration",
  "settings.connection_pool_config",
  "settings.read_pool_auto_scale_config",
  "settings.replication_lag_max_seconds",
  "settings.ip_configuration.enable_private_path_for_google_cloud_services",
  "settings.ip_configuration.psc_config",
  "settings.ip_configuration.server_ca_pool",
];

/**
 * P15 (PT-10a6, ADR-0216): exactly one Cloud SQL instance and one database on it are planned, neither destroyed or
 * replaced, and each with the deletion policy `PREVENT`; the instance holds each of `INSTANCE_VALUES` as planned:
 * PostgreSQL 16 on the Enterprise edition with both deletion guards on, no public address and no Query Insights; it
 * has no authorized network, written or planned; its private network is written as the one network's and it waits for
 * the peering; it and its backups are planned in the region; nothing in `NOT_ON_INSTANCE` is written or planned set;
 * no database flag in `NO_FLAG` is written or planned; and since PT-11b6 (ADR-0229) its server CA mode is written once
 * as the constant `SERVER_CA_MODE` alone, and planned so by `INSTANCE_VALUES`. Since PT-11b6b it also holds the
 * database's private name (`privateName`).
 */
function p15(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P15", address, problem });
  const region = text(object(object(object(plan).variables).region).value).toLowerCase();
  const inRegion = (value: unknown): boolean =>
    region !== "" && typeof value === "string" && value.toLowerCase() === region;
  const managed = (type: string): Record<string, unknown>[] =>
    changes(plan).filter((c) => c.type === type && c.mode === "managed");
  const [instances, databases] = [managed(INSTANCE), managed(DATABASE)];
  if (instances.length !== 1) refuse(INSTANCE, `${instances.length} planned, not exactly one instance`);
  if (databases.length !== 1) refuse(DATABASE, `${databases.length} planned, not exactly one database`);
  for (const change of [...instances, ...databases]) {
    const address = text(change.address);
    if (list(object(change.change).actions).includes("delete")) refuse(address, "destroyed or replaced by this plan");
    if (isObject(object(change.change).after) && after(change).deletion_policy !== "PREVENT") {
      refuse(address, "deletion_policy, not PREVENT");
    }
  }
  const names = instances.map((c) => after(c).name);
  for (const change of databases.filter((c) => isObject(object(c.change).after))) {
    if (!names.includes(after(change).instance)) refuse(text(change.address), "a database on no planned instance");
  }

  for (const change of instances.filter((c) => isObject(object(c.change).after))) {
    const [address, values] = [text(change.address), after(change)];
    const resource = object(declared(plan).find((r) => r.address === base(address)));
    const written = object(resource.expressions);
    for (const [path, value] of INSTANCE_VALUES) {
      const planned = at(values, path.split("."));
      if (planned.length === 0 || !planned.every((v) => v === value)) refuse(address, `${path}, not ${String(value)}`);
    }
    if (!same(at(written, SERVER_CA_MODE_PATH.split(".")), [{ constant_value: SERVER_CA_MODE }])) {
      refuse(address, `${SERVER_CA_MODE_PATH}, not written as ${SERVER_CA_MODE}`);
    }
    if (!inRegion(values.region)) refuse(address, "region, not planned as the region");
    const backups = at(values, ["settings", "backup_configuration", "location"]);
    if (backups.length === 0 || !backups.every(inRegion)) refuse(address, "backup location, not planned as the region");
    const networks = ["settings", "ip_configuration", "authorized_networks"];
    if (at(written, networks).length > 0 || at(values, networks).some(isSet)) refuse(address, "an authorized network");
    const network = at(written, ["settings", "ip_configuration", "private_network"]).map((e) => object(e).references);
    // Every reference is the one network or an attribute of it: a conditional naming another network is refused.
    const refs = network.length === 1 ? list(network[0]).map(text) : [];
    if (refs.length === 0 || !refs.every((ref) => ref === NETWORK || ref.startsWith(`${NETWORK}.`))) {
      refuse(address, "private_network, not the network's");
    }
    if (!list(resource.depends_on).includes(PEERING)) refuse(address, "not waiting for the private services peering");
    for (const path of NOT_ON_INSTANCE.map((field) => field.split("."))) {
      const set = at(written, path).length > 0 || at(values, path).some(isSet);
      if (set) refuse(address, `${path.join(".")}, written or planned`);
    }
    const flags = [...at(values, ["settings", "database_flags", "name"]),
      ...at(written, ["settings", "database_flags", "name"]).map((e) => object(e).constant_value)];
    for (const flag of new Set(flags.map(text).filter((name) => NO_FLAG.has(name)))) {
      refuse(address, `${flag}, a database time limit`);
    }
  }
  privateName(plan, refuse);
  return found;
}

/**
 * The database's private name (PT-11b6b, ADR-0229's shared CA): one private Cloud DNS zone and one A record in it,
 * each at its own address and always planned, like the instance. Google names a private services access instance
 * with a name ending in `sql-psa.goog.` and says to resolve it in a private zone of the VPC network
 * (`configure-ssl-instance`, read 2026-12-08).
 */
const [ZONE, RECORD] = ["google_dns_managed_zone", "google_dns_record_set"];
const [ZONE_AT, RECORD_AT] = [`${ZONE}.database`, `${RECORD}.database`];
const PSA_NAME = /^[a-z0-9.-]+\.sql-psa\.goog\.$/;
/** Ways in or out the zone may not hold, written or planned set: forwarding, peering and a GKE cluster's view. */
const NOT_ON_ZONE = ["forwarding_config", "peering_config", "private_visibility_config.gke_clusters"];
/** Blocks Google computes, refused when written: a plan with state may hold them as Google reports them. */
const NOT_WRITTEN_ON_ZONE = ["dnssec_config", "cloud_logging_config"];
/** An expression of `from`'s `attribute` alone: no constant, and exactly that attribute and `from` referenced. */
const writtenAs = (expression: unknown, from: string, attribute: string): boolean => {
  const refs = list(object(expression).references).map(text);
  return !("constant_value" in object(expression)) && same([...refs].sort(), [from, `${from}.${attribute}`]);
};
/** A planned name: Google's private services access form, or unknown until the instance exists. */
const psaName = (change: Record<string, unknown>, field: string): boolean => {
  const value = after(change)[field];
  return typeof value === "string" ? PSA_NAME.test(value) : object(object(change.change).after_unknown)[field] === true;
};

/**
 * P15's private name (PT-11b6b): exactly one zone and one record are declared and planned, at `ZONE_AT` and
 * `RECORD_AT`; the zone is written and planned private, its name written from the instance's `dns_names` alone and
 * planned in Google's form or unknown, seen from exactly one network, written as the one network's `id`; nothing in
 * `NOT_ON_ZONE` is written or planned set and nothing in `NOT_WRITTEN_ON_ZONE` is written; the record is written as
 * the zone's `name` and at its `dns_name`, of type `A`, its data the instance's `private_ip_address` alone, planned as
 * one address, the instance's once both are known, with no routing policy. Its TTL is P7's, the owner's.
 */
function privateName(plan: unknown, refuse: (address: string, problem: string) => void): void {
  const instance = `${INSTANCE}.main`;
  for (const [type, address] of [[ZONE, ZONE_AT], [RECORD, RECORD_AT]] as const) {
    const planned = changes(plan).filter((c) => c.type === type && c.mode === "managed");
    if (planned.length !== 1) refuse(type, `${planned.length} planned, not exactly one`);
    for (const r of [...declared(plan).filter((d) => d.type === type && d.mode === "managed"), ...planned]) {
      if (text(r.address) !== address) refuse(text(r.address), `not ${address}`);
    }
  }
  const written = (address: string): Record<string, unknown> =>
    object(declared(plan).find((r) => r.address === address)?.expressions);
  const [zone, record] = [written(ZONE_AT), written(RECORD_AT)];
  if (!same(zone.visibility, { constant_value: "private" })) refuse(ZONE_AT, "visibility, not written as private");
  if (!writtenAs(zone.dns_name, instance, "dns_names")) {
    refuse(ZONE_AT, `dns_name, not written from ${instance}.dns_names alone`);
  }
  const networks = at(zone, ["private_visibility_config", "networks", "network_url"]);
  if (networks.length !== 1 || !writtenAs(networks[0], NETWORK, "id")) {
    refuse(ZONE_AT, "networks, not the network's alone");
  }
  for (const path of NOT_ON_ZONE.map((field) => field.split("."))) {
    const set = at(zone, path).length > 0 || changes(plan).some((c) => c.address === ZONE_AT && at(after(c), path)
      .some(isSet));
    if (set) refuse(ZONE_AT, `${path.join(".")}, written or planned`);
  }
  for (const field of NOT_WRITTEN_ON_ZONE.filter((f) => f in zone)) refuse(ZONE_AT, `${field}, written`);
  if (!writtenAs(record.managed_zone, ZONE_AT, "name")) {
    refuse(RECORD_AT, `managed_zone, not written as ${ZONE_AT}.name`);
  }
  if (!writtenAs(record.name, ZONE_AT, "dns_name")) refuse(RECORD_AT, `name, not written as ${ZONE_AT}.dns_name`);
  if (!same(record.type, { constant_value: "A" })) refuse(RECORD_AT, "type, not written as A");
  if (!writtenAs(record.rrdatas, instance, "private_ip_address")) {
    refuse(RECORD_AT, `rrdatas, not written as ${instance}.private_ip_address alone`);
  }
  if ("routing_policy" in record) refuse(RECORD_AT, "routing_policy, written");
  const ip = after(changes(plan).find((c) => c.address === instance) ?? {}).private_ip_address;

  for (const change of changes(plan).filter((c) => isObject(object(c.change).after))) {
    const [address, values] = [text(change.address), after(change)];
    if (address === ZONE_AT) {
      if (values.visibility !== "private") refuse(address, "visibility, not planned as private");
      if (!psaName(change, "dns_name")) refuse(address, "dns_name, not planned as a private services access name");
      if (at(values, ["private_visibility_config", "networks"]).flatMap(list).length > 1) {
        refuse(address, "networks, more than one planned");
      }
    }
    if (address !== RECORD_AT) continue;
    if (values.type !== "A") refuse(address, "type, not planned as A");
    if (!psaName(change, "name")) refuse(address, "name, not planned as a private services access name");
    const unknown = object(object(change.change).after_unknown).rrdatas === true;
    if (!(Array.isArray(values.rrdatas) ? values.rrdatas.length === 1 : unknown)) {
      refuse(address, "rrdatas, not planned as one address");
    }
    const [planned] = list(values.rrdatas);
    if (typeof planned === "string" && typeof ip === "string" && planned !== ip) {
      refuse(address, "rrdatas, not planned as the instance's private IP");
    }
    if (isSet(values.routing_policy)) refuse(address, "routing_policy, planned");
  }
}

/** The logging types P16 reads, each planned exactly as `logging.json` lists it by address. */
const [LOG_BUCKET, SINK, EXCLUSION, VIEW] = ["google_logging_project_bucket_config", "google_logging_project_sink",
  "google_logging_project_exclusion", "google_logging_log_view"] as const;
const LOGGING = [[LOG_BUCKET, logging.buckets], [SINK, logging.sinks], [EXCLUSION, logging.exclusions],
  [VIEW, logging.views]] as const;
/** A listed filter, kept in parts so that each line of `logging.json` stays short. */
const filterOf = (parts: unknown): string => list(parts).map(text).join(" ");

/**
 * P16 (PT-10a7, ADR-0217): exactly the log buckets, sinks, `_Default` exclusions and log views `logging.json` lists,
 * each at its address, in the project, and neither destroyed nor replaced. A bucket has its listed id, is planned in
 * the region and unlocked, and each record bucket's deletion policy is `PREVENT` (since PT-10a12b two, `vtv-records`
 * and `vtv-ops-records`, ADR-0220 "Built in PT-10a12b"); a sink's destination and a view's
 * bucket reference their listed bucket and no other resource, and are planned known as that bucket's; each has its
 * listed name and filter; a sink or an exclusion is not disabled, and a sink has no writer of its own; and every
 * sink, listed or not, excludes exactly the request logs whose URL holds a token, by an exclusion not disabled
 * (C-14). A filter is compared, never printed.
 */
function p16(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P16", address, problem });
  const variables = object(object(plan).variables);
  const [project, region] = [text(object(variables.project_id).value), text(object(variables.region).value)];
  const buckets = own(logging.buckets);
  const token = filterOf(logging.tokenUrls);
  for (const [type, listing] of LOGGING) {
    const planned = new Set<string>();
    for (const change of changes(plan).filter((c) => c.type === type && c.mode === "managed")) {
      const [address, values] = [text(change.address), after(change)];
      const listed = own(own(listing).get(address));
      const written = object(declared(plan).find((resource) => resource.address === base(address))?.expressions);
      if (list(object(change.change).actions).includes("delete")) refuse(address, "destroyed or replaced by this plan");
      if (!own(listing).has(address)) refuse(address, `${type}, not on logging.json`);
      else if (elsewhere(plan, change)) refuse(address, "in another project");
      // Every sink, listed or not, drops the request logs whose address holds a signed token (C-14).
      const exclusions = list(values.exclusions).map(object);
      if (type === SINK && (exclusions.length !== 1 || !exclusions.every((e) => e.filter === token && !e.disabled))) {
        refuse(address, "exclusions other than the token URLs' alone");
      }
      if (!own(listing).has(address) || !isObject(object(change.change).after)) continue;
      planned.add(address);
      const id = type === LOG_BUCKET ? "bucket_id" : "name";
      if (values[id] !== listed.get(type === LOG_BUCKET ? "id" : "name")) refuse(address, `${id}, not listed`);
      if (type !== LOG_BUCKET && values.filter !== filterOf(listed.get("filter"))) {
        refuse(address, "filter, not logging.json's");
      }
      if (type === LOG_BUCKET) {
        const location = values.location;
        if (region === "" || typeof location !== "string" || location.toLowerCase() !== region.toLowerCase()) {
          refuse(address, "location, not planned as the region");
        }
        if (values.locked !== false) refuse(address, "a locked bucket, or one not planned unlocked");
        if (listed.get("prevent") === true && values.deletion_policy !== "PREVENT") {
          refuse(address, "deletion_policy, not PREVENT");
        }
        continue;
      }
      if (values.disabled === true) refuse(address, "disabled");
      if (type === EXCLUSION) continue;
      // Built from the project, the region and the bucket's id, so the plan knows it and it is compared whole; the
      // bucket's reference orders the apply. An unknown one, such as a function of the bucket's `id`, is refused.
      const bucket = text(listed.get("bucket"));
      const field = type === SINK ? "destination" : "bucket";
      const refs = list(object(written[field]).references).map(text);
      const ours = (ref: string): boolean => ref === bucket || ref.startsWith(`${bucket}.`);
      const where = `projects/${project}/locations/${region}/buckets/${text(own(buckets.get(bucket)).get("id"))}`;
      const target = type === SINK ? `logging.googleapis.com/${where}` : where;
      const known = values[field];
      if (!refs.some(ours) || !refs.every((ref) => ours(ref) || ref === "var.project_id" || ref === "var.region") ||
        typeof known !== "string" || known.toLowerCase() !== target.toLowerCase()) {
        refuse(address, `${field}, not ${bucket}`);
      }
      if (type === VIEW) continue;
      if ("custom_writer_identity" in written || isSet(values.custom_writer_identity)) {
        refuse(address, "a writer identity of its own");
      }
    }
    for (const address of Object.keys(listing).filter((a) => !planned.has(a))) {
      refuse(address, "on logging.json, not planned");
    }
  }
  return found;
}

/** The one input CI also plans as false, from a second file, so the bootstrap's first apply is checked (C-17). */
const BOTH_WAYS = "workloads";

/**
 * What no input of a real plan may hold (PT-10a14, ADR-0221 Decision 2): the fixture's project id or region, or CI's
 * dummy token, inside any of its strings; a host under RFC 2606's `example.com`, `example.net` or `example.org`, or
 * named or under `invalid` or `localhost` (CI's earlier `ci.invalid` among them), as a part of a string between `@`,
 * `/`, `:` and spaces; a digest of one digit repeated, such as the fixture's zeros; a project id holding `google`,
 * which Google refuses (inferred, PT-10 plan section 5), as the fixture's does; and a region of the fixture's `zz-`
 * shape.
 */
const FAKE_TEXT = [inputs.project_id, inputs.region, "offline-plan-not-a-token"];
const FAKE_HOST = /(?:^|\.)(?:example\.(?:com|net|org)|invalid|localhost)\.?$/i;
const FAKE_DIGEST = /sha256:([0-9a-f])\1{63}(?![0-9a-f])/i;
const FAKE_SHAPE = new Map([["project_id", /google/i], ["region", /^zz-/i]]);
/**
 * Whether an input's value holds a fake value or shape of the fixture's. A digest of one digit repeated is refused only
 * where its container is planned (`planned`): off, the image input stands unused (CTO, ADR-0221 Decision 4; for
 * `checks_image`, also with the check job's input `first_deployment_checks` off, PT-11a8).
 */
const fake = (name: string, value: unknown, planned: boolean): boolean => strings(value).some((s) =>
  FAKE_TEXT.some((t) => s.includes(t)) || s.split(/[@/:\s]+/).some((part) => FAKE_HOST.test(part)) ||
  (planned && FAKE_DIGEST.test(s)) || FAKE_SHAPE.get(name)?.test(s) === true);
/**
 * The check job's image input, whose digest of zeros is admitted while the job is not planned, with `workloads` or
 * `first_deployment_checks` planned off (PT-11a8, plan P11), and the one environment that input may be on in (S9).
 */
const [CHECKS_IMAGE, STAGING] = ["checks_image", "staging"] as const;
/** A value's JSON kind, so a real input is planned as the fixture's type: a list, a map, a string, a number. */
const kind = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "list" : typeof value);

/**
 * P12: the declared inputs are exactly the fixed set, none has a default, and each value is the fixture's; since
 * PT-10a12 `workloads` may also be false, CI's second plan (ADR-0220). Since PT-10a14, in real-plan mode (ADR-0221),
 * each value is planned as the fixture's kind, a map with the fixture's keys, and holds none of its fake values or
 * shapes; `workloads` may be true or false. What each input's validation in `variables.tf` requires is OpenTofu's,
 * which plans nothing when one fails; P1, P8, P11, P13 and P14 read the inputs they use in both modes. Since PT-11a8,
 * under `--real`, P12 also refuses `first_deployment_checks` on outside staging, as that input's validation does
 * (ADR-0230 Decision 2), and admits `checks_image`'s digest of one digit repeated while the check job is not planned.
 */
function p12(plan: unknown, mode: Mode): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (name: string, problem: string): void =>
    void found.push({ rule: "P12", address: `var.${name}`, problem });
  const fixed = own(inputs);
  const variables = own(rootModule(plan).variables);
  const given = own(object(plan).variables);
  const workloads = object(given.get(BOTH_WAYS)).value !== false;
  // Unplanned only when planned off: any other value of the input is refused by P1 and below (PT-11a8).
  const checks = workloads && object(given.get(CHECKS_ON)).value !== false;
  const staging = object(given.get("environment")).value === STAGING;
  for (const name of [...new Set([...variables.keys(), ...fixed.keys()])].sort()) {
    if (!fixed.has(name)) refuse(name, "an input not on inputs.json");
    else if (!variables.has(name)) refuse(name, "an input on inputs.json, not declared");
    else {
      const variable = object(variables.get(name));
      if ("default" in variable || variable.required !== true) refuse(name, "a default");
      // Compared, never printed: a value here could be a real one.
      const [value, fixture] = [object(given.get(name)).value, fixed.get(name)];
      const off = name === BOTH_WAYS && value === false;
      if (mode === "real") {
        if (kind(value) !== kind(fixture)) refuse(name, "not planned as the kind of value its input takes");
        else if (isObject(fixture) && !same(Object.keys(object(value)).sort(), Object.keys(fixture).sort())) {
          refuse(name, "a map whose keys are not the fixture's");
        } else if (fake(name, value, name === CHECKS_IMAGE ? checks : workloads)) {
          refuse(name, "a fake value or shape of CI's fixture");
        }
        // OpenTofu's own validation refuses the same (ADR-0230 Decision 2); held here too (C-8, S9; PT-11a8).
        if (name === CHECKS_ON && value === true && !staging) refuse(name, "on, with environment not staging");
      } else if (!off && JSON.stringify(value) !== JSON.stringify(fixture)) {
        refuse(name, "not the fixture's fixed fake value");
      }
    }
  }
  return found;
}

/** Each path below `node` whose `location` or `region` expression references anything but `var.region` alone. */
function notRegion(node: unknown, path: string[]): string[] {
  if (Array.isArray(node)) return node.flatMap((item) => notRegion(item, path));
  return Object.entries(object(node)).flatMap(([key, value]) => {
    const here = [...path, key];
    // The plan keeps an expression's references, not its text: a name, a local or a computed value is refused here,
    // and a function of `var.region` alone, such as `upper(var.region)`, by the preflight's reading of the text.
    if (LOCATION_FIELDS.has(key) && !Array.isArray(value)) {
      const expression = object(value);
      const only = JSON.stringify(expression.references) === '["var.region"]' && !("constant_value" in expression);
      return only ? [] : [here.join(".")];
    }
    return isExpression(value) ? [] : notRegion(value, here);
  });
}

/** Each path below `node` planned outside `region`, compared without case, or replicated automatically. */
function outside(node: unknown, path: string[], region: string): string[] {
  if (Array.isArray(node)) return node.flatMap((item) => outside(item, path, region));
  return Object.entries(object(node)).flatMap(([key, value]) => {
    const here = [...path, key];
    // A null location, one left to Google's default, is not refused here (ADR-0214 Decision 5).
    if (LOCATION_FIELDS.has(key) && !isObject(value) && !Array.isArray(value)) {
      const kept = value === null || (typeof value === "string" && value.toLowerCase() === region.toLowerCase());
      return kept ? [] : [`${here.join(".")}, planned outside the region`];
    }
    const automatic = key === "replication" && list(value).some((item) => isSet(object(item).auto));
    const replicated = automatic ? [`${here.join(".")}.auto, replicated outside the region`] : [];
    return [...replicated, ...outside(value, here, region)];
  });
}

/**
 * The Compute types P13 admits with no place of their own: the network and its peered range (ADR-0215), and the load
 * balancer's global types, the owner's answer to PT-10 Q5(a): one global entrance that stores nothing (PT-10a11).
 * The serverless NEG is regional, so its region is P13's like any other.
 */
const GLOBAL = new Set(["google_compute_network", "google_compute_global_address", "google_compute_backend_service",
  "google_compute_url_map", "google_compute_ssl_policy", "google_compute_managed_ssl_certificate",
  "google_compute_target_https_proxy", "google_compute_target_http_proxy", "google_compute_global_forwarding_rule"]);
/** A Compute resource's place, written or planned: a region, a location or a zone. */
const PLACED = ["region", "location", "zone"];

/**
 * P13: each configuration of the provider, an alias included, and every written location reference `var.region`
 * alone; every planned location is in the region. Since PT-10a11 a Compute resource planned with no place of its own
 * is of a `GLOBAL` type, so no other global type passes for having no location. The alert policy, the log-based
 * metric and the notification channel are global too, not by `GLOBAL`: they have no place field, so nothing here
 * gates them, and Cloud Monitoring keeps their configuration, the recipients' addresses and the alert text with it,
 * globally (ADR-0223 Decision 7, "Built in PT-10b3"); whether the owner accepts that is their Q4, before any apply.
 * The database's private DNS zone and record (PT-11b6b) are global the same way: Cloud DNS keeps them with no place
 * field, holding the instance's DNS name and private IP alone, and P15 holds each.
 */
function p13(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P13", address, problem });
  const providers = [...own(configuration(plan).provider_config)].filter(([, p]) => object(p).full_name === PROVIDER);
  if (providers.length === 0) refuse("provider.google", "region, not var.region");
  for (const [key, provider] of providers) {
    const region = object(object(provider).expressions).region ?? {};
    if (notRegion({ region }, []).length > 0) refuse(`provider.${key}`, "region, not var.region");
  }
  for (const resource of declared(plan)) {
    for (const path of notRegion(resource.expressions, [])) refuse(text(resource.address), `${path}, not var.region`);
  }
  const region = text(object(object(object(plan).variables).region).value);
  if (region === "") refuse("var.region", "no planned region");
  for (const change of changes(plan)) {
    for (const problem of outside(after(change), [], region)) refuse(text(change.address), problem);
    const [type, values] = [text(change.type), object(object(change.change).after)];
    const written = object(declared(plan).find((r) => r.address === base(text(change.address)))?.expressions);
    const placed = PLACED.some((key) => key in values || key in written ||
      key in object(object(change.change).after_unknown));
    if (type.startsWith("google_compute_") && isObject(object(change.change).after) && !placed && !GLOBAL.has(type)) {
      refuse(text(change.address), `${type}, global, not the network's or the entrance's (Q5(a))`);
    }
  }
  return found;
}

/** What P7 reads (PT-10a3): the owner's list, the classification, the field list, and each cited decision's text. */
export interface Lists {
  readonly approved: unknown;
  readonly time: unknown;
  readonly notTime: unknown;
  readonly fields: unknown;
  readonly cite: (file: string) => string | undefined;
  /**
   * What P2's text scan reads (PT-10a5): each entry's path from the repository's root, and its text; null for a link
   * or any other entry that is neither a plain file nor a folder, which is refused unread.
   */
  readonly files: () => ReadonlyMap<string, string | null>;
  /**
   * A file of the repository by its path from the root, or nothing (PT-10a8): our ClamAV image's two files, and
   * since PT-10b5 the runbooks' file, `docs/operator-procedures.md` (P17.6).
   */
  readonly read: (file: string) => string | undefined;
  /** What P17.4 to P17.6 read (PT-10b5): `monitoring.json`'s alert policies by address, none before PT-10b7. */
  readonly policies: unknown;
}
const REPO = fileURLToPath(new URL("../../", import.meta.url));
/**
 * The folders P2 reads, and the two it skips, each at its one path: the provider a local `tofu init` fetches into the
 * root, and the negative fragments (F20). CI's init runs in a copy outside the repository.
 */
const SCANNED = ["infra", "tests/infra"];
const UNSCANNED = new Set(["infra/tofu/.terraform", "tests/infra/negative"]);
/** Each entry below `dir`, a plain file read once; a link is never followed, so nothing outside is read. */
function tree(dir: string): [string, string | null][] {
  return readdirSync(`${REPO}${dir}`, { withFileTypes: true }).flatMap((entry): [string, string | null][] => {
    const path = `${dir}/${entry.name}`;
    if (UNSCANNED.has(path)) return [];
    if (entry.isDirectory()) return tree(path);
    return [[path, entry.isFile() ? readFileSync(`${REPO}${path}`, "utf8") : null]];
  });
}
let scanned: ReadonlyMap<string, string | null> | undefined;
/** A file of the repository by its path from the root, or nothing. */
function repoFile(file: string): string | undefined {
  try {
    return readFileSync(`${REPO}${file}`, "utf8");
  } catch {
    return undefined;
  }
}
/** The repository's own lists, its decision records and its scanned files, read from the repository's root. */
export const LISTS: Lists = {
  approved,
  time: timeFields,
  notTime,
  fields: schemaFields,
  cite: repoFile,
  files: () => (scanned ??= new Map(SCANNED.flatMap(tree))),
  read: repoFile,
  policies: monitoring.policies,
};

/**
 * The widened name lint (C-7, S5): a path one of whose words, split at `.` and `_`, is one of the first group or
 * starts with a stem of the second may be a time, retry, retention, window or lifecycle field, so it must be
 * classified in `time-fields.json` or, with a reason, in `not-time.json`.
 */
export const TIME_LIKE = new RegExp(
  "(?:^|[._])(?:(?:time|times|sec|secs|ms|age|ttl|days?|hours?|weeks?|months?|years?|start|soft|track|alive|cron|" +
    "versioning)(?=$|[._])|timeout|second|millis|minute|period|interval|window|delay|deadline|duration|expir|" +
    "retr[iy]|retain|retention|backoff|attempt|threshold|eject|drain|fresh|rotat|backup|maintenance|lifecycle|" +
    "cleanup|destroy|delet|schedul|hourly|daily|weekly|monthly|stale|lock|date)",
);
/** OpenTofu's own wait for an apply step, refused whether written or planned: never a value of the owner's list. */
const TIMEOUTS = "timeouts";
/** At most this many lines may a decision cite, so a citation points at the answer, not at a whole record. */
const SPAN = 10;
const ENTRY = {
  id: /^V\d+[a-z]?$/,
  address: /^(?:data\.)?google_[a-z0-9_]+\.[A-Za-z_][\w-]*$/,
  path: /^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/,
  decision: /^(docs\/decisions\/\d{4}-[a-z0-9-]+\.md):([1-9]\d*)(?:-([1-9]\d*))?$/,
  name: /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/,
  key: /^[A-Za-z][A-Za-z0-9_]*$/,
};
/**
 * Our ClamAV image's two files (PT-10a8, ADR-0218): our clamd.conf, a `Key value` per line, and the `NAME=value`
 * pairs of the image's `ENV` lines. A setting is the owner's, whose value is on the list under `file:` and the path
 * (P7), or the CTO's, written exactly as below (P9); nothing else may be written, and nothing twice.
 */
const [CLAMD_CONF, CLAMAV_IMAGE] = ["infra/clamav/clamd.conf", "infra/clamav/Dockerfile"];
const FILES = new Set([CLAMD_CONF, CLAMAV_IMAGE].map((file) => `file:${file}`));
/**
 * The owner's settings in a container's environment (PT-10a10, ADR-0219): `env:<container>/<name>`, a container of the
 * web service and an environment name, whose entry's path is `value` (ADR-0214 Decision 8's form).
 */
const ENVS = new Set(["env:web/KEEP_ALIVE_TIMEOUT"]);
const OWNED = new Map([
  [CLAMD_CONF, ["ReadTimeout", "CommandReadTimeout", "SendBufTimeout", "IdleTimeout", "MaxScanTime", "SelfCheck"]],
  [CLAMAV_IMAGE, ["CLAMD_STARTUP_TIMEOUT", "CLAMAV_NO_FRESHCLAMD"]],
]);
/**
 * Plan section 8.2 and C-12: in the foreground; the socket the image's entrypoint waits for; TCP on loopback alone;
 * the size limits at ADR-0163 Decision 6's floors, a file past one reported, so its scan fails and may be retried;
 * broken media not alerted; ClamAV's fuzzy hash and queue defaults. No `User` and no `LogFile` line. The image's
 * mail filter off, as its entrypoint's own default.
 */
const FIXED = new Map([
  [CLAMD_CONF, new Map([["Foreground", "yes"], ["LocalSocket", "/tmp/clamd.sock"], ["TCPSocket", "3310"],
    ["TCPAddr", "127.0.0.1"], ["StreamMaxLength", "100M"], ["MaxFileSize", "100M"], ["MaxScanSize", "400M"],
    ["AlertExceedsMax", "yes"], ["AlertBrokenMedia", "no"], ["ScanImageFuzzyHash", "yes"], ["MaxThreads", "10"],
    ["MaxQueue", "100"], ["MaxConnectionQueueLength", "200"]])],
  [CLAMAV_IMAGE, new Map([["CLAMAV_NO_MILTERD", "true"]])],
]);
/** A file's settings in order, each `[key, value]`; none when the file cannot be read. */
function written(file: string, lists: Lists): [string, string][] {
  const lines = (lists.read(file) ?? "").split(/\r?\n/).map((line) => line.trim());
  const settings = lines.filter((line) => line !== "" && !line.startsWith("#"));
  if (file === CLAMD_CONF) return settings.map((line) => [line.split(/\s/)[0] ?? "", line.replace(/^\S+\s*/, "")]);
  return settings.filter((line) => /^ENV\s/i.test(line)).flatMap((line) => line.slice(4).trim().split(/\s+/))
    .map((pair) => (pair.includes("=") ? [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)] :
      [pair, ""]));
}

/**
 * Each kind's exact keys: `value` written and equal, `absent` never written, `fixed` Google's alone. Any kind may also
 * hold `name` (PT-10a7, ADR-0217): the entry is then about the one block of the path's block list whose `name` it is,
 * such as a database flag, and a time field in such a list is covered block by block.
 */
const KEYS = new Map([
  ["value", "address,decision,id,kind,path,value"],
  ["fixed", "address,decision,id,kind,path,value"],
  ["absent", "address,decision,google,id,kind,path"],
]);
interface Entry {
  readonly id: string;
  readonly address: string;
  readonly path: string;
  readonly kind: string;
  readonly value: unknown;
  readonly name?: string | undefined;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** A planned instance's address without its key: its resource's address in the configuration. */
const base = (address: string): string => address.split("[")[0] ?? address;
const kindOf = (resource: Record<string, unknown>): string =>
  resource.mode === "data" ? `data.${text(resource.type)}` : text(resource.type);
/** Each value at `path` below `node`, through block lists; `stop` ends the walk at a node it holds. */
function at(node: unknown, path: readonly string[], stop: (value: unknown) => boolean = () => false): unknown[] {
  const [head, ...rest] = path;
  if (head === undefined) return [node];
  if (Array.isArray(node)) return node.flatMap((item) => at(item, path, stop));
  if (stop(node)) return [node];
  const map = own(node);
  return map.has(head) ? at(map.get(head), rest, stop) : [];
}

/** A block's `name`: the constant written, or the value planned; empty when neither is a string (PT-10a7). */
const blockName = (block: unknown, written: boolean): string =>
  text(written ? object(object(block).name).constant_value : object(block).name);
/** Each block of the block lists at `path` below `node`. */
const blocks = (node: unknown, path: readonly string[]): unknown[] => at(node, path).flatMap(list);
/**
 * Where on a path the block list a name picks ends: a Cloud Run container, by its name (PT-10a10), or else the block
 * holding the path's last field, such as a database flag.
 */
const namedAt = (path: readonly string[]): number =>
  path[0] === "template" && path[1] === "containers" && path.length > 2 ? 2 : path.length - 1;
/** Each value at `path` below `node`; for a named entry only in the blocks of the path's list named `name`. */
function within(node: unknown, path: readonly string[], name: string | undefined, written: boolean): unknown[] {
  if (name === undefined) return at(node, path);
  const named = blocks(node, path.slice(0, namedAt(path))).filter((block) => blockName(block, written) === name);
  return named.flatMap((block) => at(block, path.slice(namedAt(path))));
}

/** Each leaf path of a schema block: its attributes, a nested attribute's own, and each nested block's. */
function leaves(block: unknown, prefix: string): string[] {
  const attributes = [...own(object(block).attributes)].flatMap(([name, attribute]) => {
    const nested = object(object(attribute).nested_type).attributes;
    return isObject(nested) ? leaves({ attributes: nested }, `${prefix}${name}.`) : [`${prefix}${name}`];
  });
  const blocks = [...own(object(block).block_types)].flatMap(([name, nested]) =>
    leaves(object(nested).block, `${prefix}${name}.`),
  );
  return [...attributes, ...blocks].sort();
}

/** The provider schema's leaf paths of each allowlisted type, keyed as `resource-types.json` keys it (C-7). */
export function fieldList(schema: unknown): Record<string, string[]> {
  const provider = object(own(object(schema).provider_schemas).get(PROVIDER));
  const fields: Record<string, string[]> = {};
  for (const key of [...types.allowed].sort()) {
    const data = key.startsWith("data.");
    const found = own(data ? provider.data_source_schemas : provider.resource_schemas).get(key.replace(/^data\./, ""));
    if (found !== undefined) fields[key] = leaves(object(found).block, "");
  }
  return fields;
}

/** Why a decision does not hold the owner's answer for `entry`, or nothing when it does (C-8). */
function uncited(entry: Entry, decision: string, cite: Lists["cite"]): string | undefined {
  const [, file = "", from = "", to = from] = ENTRY.decision.exec(decision) ?? [];
  const [first, last] = [Number(from), Number(to)];
  if (file === "") return "a decision not cited as docs/decisions/<record>.md:<line>[-<line>]";
  if (last < first || last - first >= SPAN) return `a decision citing more than ${SPAN} lines`;
  const lines = cite(file)?.split(/\r?\n/) ?? [];
  if (lines.length < last) return "a decision citing lines its record does not have";
  const held = lines.slice(first - 1, last).map((line) => line.trim()).join(" ");
  if (/proposal/i.test(held)) return "a decision citing a proposal, not the owner's answer";
  // The value is a token of its own, outside the id, a date or a decimal: `V10` alone does not hold the value 1.
  const id = `(?<!\\w)${entry.id}(?!\\w)`;
  const rest = held.replace(new RegExp(id, "g"), " ");
  const token = (word: string): RegExp =>
    new RegExp(`(?<![\\w.-])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w]|[.-]\\w)`);
  const valued = token(entry.kind === "absent" ? "absent" : String(entry.value)).test(rest);
  const named = entry.name === undefined || token(entry.name).test(held);
  const whole = new RegExp(id).test(held) && valued && named;
  return whole ? undefined : "a decision whose lines do not hold its id and value";
}

/** The owner's list, each entry checked for its shape and its citation; only a sound entry is returned. */
function entries(lists: Lists, refuse: (address: string, problem: string) => void): Entry[] {
  if (!Array.isArray(lists.approved)) refuse("approved-values.json", "not a list");
  const sound: Entry[] = [];
  const seen = new Set<string>();
  for (const item of list(lists.approved)) {
    const entry = object(item);
    const [id, kind, address, path] = [text(entry.id), text(entry.kind), text(entry.address), text(entry.path)];
    const named = "name" in entry;
    const name = named ? text(entry.name) : undefined;
    const field = `${address} ${path} ${name ?? ""}`;
    const value = entry.value === "" ? false : ["string", "number", "boolean"].includes(typeof entry.value);
    const keys = Object.keys(entry).filter((key) => key !== "name").sort().join();
    const problem =
      (!ENTRY.id.test(id) && "an entry with no V-id") ||
      (!KEYS.has(kind) && "a kind other than value, absent or fixed") ||
      (keys !== KEYS.get(kind) && `not exactly the keys of an entry of kind ${kind}`) ||
      (!ENTRY.address.test(address) && !FILES.has(address) && !ENVS.has(address) &&
        "an address other than a resource's or data source's in the root, a listed file's or environment setting's") ||
      (!(FILES.has(address) ? ENTRY.key : ENTRY.path).test(path) &&
        (FILES.has(address) ? "a key other than a setting's" : "a path other than a schema field's")) ||
      (FILES.has(address) && kind !== "value" && "a file's entry of a kind other than value") ||
      (ENVS.has(address) && (kind !== "value" || path !== "value") &&
        "an environment setting's entry of a kind or path other than value") ||
      (named && (!ENTRY.name.test(name ?? "") || !path.includes(".")) && "a name other than a block's in a list") ||
      (seen.has(field) && "a field listed twice") ||
      (kind === "absent" ? text(entry.google) === "" && "an absent entry not naming Google's behaviour" : !value &&
        "a value other than a string, a number or true or false") ||
      uncited({ id, kind, address, path, value: entry.value, name }, text(entry.decision), lists.cite);
    seen.add(field);
    if (problem) refuse(ENTRY.id.test(id) ? id : "approved-values.json", problem);
    else sound.push({ id, kind, address, path, value: entry.value, ...(named ? { name } : {}) });
  }
  return sound;
}

/** The time fields of each allowlisted type, after the field list and its classification are checked (C-7). */
function classified(
  schema: unknown,
  lists: Lists,
  refuse: (address: string, problem: string) => void,
): Map<string, string[]> {
  const generated = new Map(Object.entries(fieldList(schema)));
  const [fields, time, notTimed] = [own(lists.fields), own(lists.time), own(lists.notTime)];
  for (const key of new Set([...fields.keys(), ...time.keys(), ...notTimed.keys()])) {
    if (!types.allowed.includes(key)) refuse(key, "listed or classified, not on resource-types.json");
  }
  const timed = new Map<string, string[]>();
  for (const key of types.allowed) {
    const listed = list(fields.get(key)).map(text);
    const real = generated.get(key);
    if (real === undefined) refuse(key, "not in the provider's schema");
    const unlisted = (real ?? []).filter((path) => !listed.includes(path));
    for (const path of unlisted) refuse(key, `${path}, not in schema-fields.json`);
    for (const path of listed.filter((p) => !real?.includes(p))) refuse(key, `${path}, not in the provider's schema`);
    const [times, reasons] = [list(time.get(key)).map(text), own(notTimed.get(key))];
    for (const path of [...times, ...reasons.keys()].filter((p) => !listed.includes(p))) {
      refuse(key, `${path}, classified, not in schema-fields.json`);
    }
    for (const path of listed) {
      const [flagged, wait] = [TIME_LIKE.test(path), path.startsWith(`${TIMEOUTS}.`)];
      const [timeField, reason] = [times.includes(path), reasons.has(path)];
      if (wait && (timeField || reason)) refuse(key, `${path}, OpenTofu's own wait, classified`);
      else if (timeField && reason) refuse(key, `${path}, classified twice`);
      else if (flagged && !wait && !timeField && !reason) refuse(key, `${path}, a time-like field not classified`);
      else if (reason && !flagged) refuse(key, `${path}, in not-time.json, not flagged as time-like`);
      else if (reason && text(reasons.get(path)) === "") refuse(key, `${path}, in not-time.json with no reason`);
    }
    timed.set(key, times.filter((path) => listed.includes(path) && !reasons.has(path)));
  }
  return timed;
}

/**
 * P7 (PT-10a3, C-6 to C-8): the field list is the provider schema's and every time-like field is classified; every
 * time field written or planned not null has an entry on the owner's list; a `value` entry is written as a constant
 * in its resource block and planned as listed; an `absent` or `fixed` one is not written; no entry is stale, and
 * each cites the owner's answer; and no `timeouts` block is written or planned. Since PT-10a7 an entry may name one
 * block of a list, such as one database flag, and such a list's blocks are each covered by an entry of their name.
 * Since PT-10a8 an entry may name a setting of our ClamAV image's files: written there as listed, and every owner's
 * setting of those files is written there and has an entry.
 */
function p7(plan: unknown, schema: unknown, lists: Lists): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P7", address, problem });
  const timed = classified(schema, lists, refuse);
  const owners = entries(lists, refuse);
  const listed = new Set(owners.filter((e) => e.name === undefined).map((entry) => `${entry.address} ${entry.path}`));
  const named = new Map<string, Set<string>>();
  for (const { address, path, name } of owners.filter((e) => e.name !== undefined)) {
    named.set(`${address} ${path}`, new Set([...(named.get(`${address} ${path}`) ?? []), name ?? ""]));
  }
  const resources = new Map(declared(plan).map((resource) => [text(resource.address), resource]));

  for (const entry of owners.filter((e) => FILES.has(e.address))) {
    const file = entry.address.slice("file:".length);
    const values = written(file, lists).filter(([key]) => key === entry.path);
    if (!OWNED.get(file)?.includes(entry.path)) refuse(entry.id, `${entry.path}, not an owner's setting of ${file}`);
    else if (values.length === 0) refuse(entry.id, `${entry.path}, not written in ${file}`);
    else if (!values.every(([, value]) => value === String(entry.value))) {
      refuse(entry.id, `${entry.path}, not written as listed in ${file}`);
    }
  }
  for (const [file, keys] of OWNED) {
    const listedKeys = owners.filter((e) => e.address === `file:${file}`).map((e) => e.path);
    const writtenKeys = written(file, lists).map(([key]) => key);
    // A listed setting not written is refused by its entry above; one neither listed nor written is refused here.
    for (const key of keys.filter((k) => !listedKeys.includes(k))) {
      refuse(file, writtenKeys.includes(key) ? `${key}, an owner's setting written, not listed` :
        `${key}, an owner's setting not written`);
    }
  }
  // A container's environment setting (PT-10a10): written on that container of the web service as the listed constant,
  // and planned as listed on each instance; an owner's setting with no entry is refused, written or not.
  for (const entry of owners.filter((e) => ENVS.has(e.address))) {
    const [container = "", name = ""] = entry.address.slice("env:".length).split("/");
    if (!resources.has(WEB)) refuse(entry.id, `${WEB}, not in the plan`);
    for (const [address, written, containers] of webService(plan)) {
      const values = envOf(containers, container, written).filter(([key]) => key === name).map(([, value]) => value);
      const [where, done] = [written ? entry.id : address, written ? "written" : "planned"];
      if (values.length === 0) refuse(where, `${name}, not ${done} on the ${container} container`);
      else if (!values.every((v) => (written ? constant(v) : v) === String(entry.value))) {
        refuse(where, `${name}, not ${done} as listed`);
      }
    }
  }
  for (const address of [...ENVS].filter((a) => !owners.some((e) => e.address === a))) {
    const [container = "", name = ""] = address.slice("env:".length).split("/");
    const set = webService(plan).some(([, written, c]) => envOf(c, container, written).some(([key]) => key === name));
    refuse(address, `an owner's setting ${set ? "written, not listed" : "neither written nor listed"}`);
  }
  for (const entry of owners.filter((e) => !FILES.has(e.address) && !ENVS.has(e.address))) {
    const resource = resources.get(entry.address);
    const path = entry.path.split(".");
    const field = entry.name === undefined ? entry.path : `${entry.path} of ${entry.name}`;
    const type = entry.address.slice(0, entry.address.lastIndexOf("."));
    if (!timed.get(type)?.includes(entry.path)) refuse(entry.id, `${entry.path}, not a time field of ${type}`);
    else if (resource === undefined) refuse(entry.id, `${entry.address}, not in the plan`);
    else if (entry.kind !== "value") {
      const written = within(resource.expressions, path, entry.name, true).length > 0;
      if (written) refuse(entry.id, `${field}, written, but listed ${entry.kind}`);
    } else {
      const written = within(resource.expressions, path, entry.name, true);
      const constant = (e: unknown): boolean =>
        isObject(e) && "constant_value" in e && !("references" in e) && same(e.constant_value, entry.value);
      if (written.length === 0) refuse(entry.id, `${field}, left to Google's default, not written`);
      else if (!written.every(constant)) refuse(entry.id, `${field}, not written as the listed constant`);
      for (const change of changes(plan).filter((c) => base(text(c.address)) === entry.address)) {
        const planned = within(after(change), path, entry.name, false).filter((v) => v !== null);
        const unknown = at(object(change.change).after_unknown, path, (v) => v === true).includes(true);
        if (unknown || planned.length === 0 || !planned.every((v) => same(v, entry.value))) {
          refuse(text(change.address), `${field}, not planned as listed`);
        }
      }
    }
  }

  /**
   * Each time field at `path` below `node` with no entry: the field, or in a named list each block not listed, by its
   * name only when the code writes that name as a constant, so a name taken from an input is never printed.
   */
  const unlisted = (node: unknown, address: string, path: string, written: boolean): string[] => {
    const [steps, names] = [path.split("."), named.get(`${address} ${path}`)];
    const cut = namedAt(steps);
    const constants = blocks(resources.get(address)?.expressions, steps.slice(0, cut)).map((b) => blockName(b, true));
    const present = (v: unknown): boolean => written || (v !== null && v !== undefined);
    if (listed.has(`${address} ${path}`)) return [];
    if (names === undefined) return at(node, steps).some(present) ? [path] : [];
    return blocks(node, steps.slice(0, cut))
      .filter((block) => at(block, steps.slice(cut)).some(present))
      .map((block) => blockName(block, written))
      .filter((name) => !names.has(name))
      .map((name) => `${path} of ${constants.includes(name) && name !== "" ? name : "a block named by no constant"}`);
  };
  // A job's container has no probe (PT-10a12, ADR-0220): Google plans the block unknown, so its time fields are
  // classified as none in not-time.json, and a probe written or planned set is refused here, as no entry lists it.
  for (const resource of [...declared(plan), ...changes(plan)].filter((r) => r.type === JOB)) {
    const written = "expressions" in resource;
    const probe = containersOf(written ? resource.expressions : after(resource))
      .some((c) => (written ? "startup_probe" in c : isSet(c.startup_probe)));
    if (probe) refuse(text(resource.address), "a startup probe on a job's container, which no entry lists");
  }
  for (const resource of declared(plan)) {
    const address = text(resource.address);
    if (TIMEOUTS in object(resource.expressions)) refuse(address, "a timeouts block, OpenTofu's own wait");
    for (const path of timed.get(kindOf(resource)) ?? []) {
      for (const field of unlisted(resource.expressions, address, path, true)) {
        refuse(address, `${field}, a time field written, not listed`);
      }
    }
  }
  for (const change of changes(plan)) {
    const address = text(change.address);
    if (isSet(after(change)[TIMEOUTS])) refuse(address, "a timeouts block, OpenTofu's own wait");
    for (const path of timed.get(kindOf(change)) ?? []) {
      const unknown = at(object(change.change).after_unknown, path.split("."), (v) => v === true).includes(true);
      const fields = unlisted(after(change), base(address), path, false);
      if (unknown && !listed.has(`${base(address)} ${path}`)) fields.push(path);
      for (const field of fields) refuse(address, `${field}, a time field planned, not listed`);
    }
  }
  return found;
}

/** The one web service (PT-10a10, ADR-0219): its type, its address, its two containers and the account it runs as. */
const SERVICE = "google_cloud_run_v2_service";
const WEB = `${SERVICE}.web`;
const [WEB_APP, SIDECAR] = ["web", "clamav"];
/**
 * The jobs (PT-10a12, ADR-0220), each at its address in jobs.json with its name, account, one container, image input,
 * plain names and secrets; since PT-11a7 the check job among them (ADR-0230).
 */
const JOB = "google_cloud_run_v2_job";
const JOBS = own(jobs);
const jobOf = (address: string): { name?: unknown; account?: unknown; container?: unknown; image?: unknown;
  plain?: unknown; secrets?: unknown } => object(JOBS.get(address));
/**
 * The first-deployment check job (PT-11a7, ADR-0230), planned only with the input `first_deployment_checks` on as
 * well, with no OpenTofu guard against a destroy: the input turned off after G1 removes it.
 */
const [CHECKS, CHECKS_ON] = [`${JOB}.checks`, "first_deployment_checks"] as const;
/**
 * That removal: the check job's change, by our provider, a delete alone with nothing planned after, with the input
 * planned off (ADR-0230 Decision 5). With the input on, a replacement or any other resource's delete, a change is
 * read as before.
 */
const removesChecks = (plan: unknown, change: Record<string, unknown>): boolean => {
  const actions = list(object(change.change).actions);
  return object(object(object(plan).variables)[CHECKS_ON]).value === false && change.mode === "managed" &&
    change.type === JOB && change.provider_name === PROVIDER && base(text(change.address)) === CHECKS &&
    actions.length === 1 && actions[0] === "delete" && object(change.change).after === null;
};
/** What each job must plan: one task, never two at once, and OpenTofu's guard against a destroy, but the check job. */
const jobShape = (address: string): readonly (readonly [string, unknown])[] =>
  [["template.task_count", 1], ["template.parallelism", 1], ["deletion_protection", address !== CHECKS]];
/** Who runs as whom (P6): the web service as the web account, each job as its own (C-20). */
const RUNS_AS = new Map([[WEB, "vtv-web-run"], ...[...JOBS.keys()].map((a): [string, string] =>
  [a, text(jobOf(a).account)])]);
/** Where the web app finds clamd, inside the instance (plan section 8.3; P9). */
const CLAMAV_ENV = new Map([["CLAMAV_HOST", "127.0.0.1"], ["CLAMAV_PORT", "3310"]]);
/** A digest's image reference, the one form an image input may plan (P9). */
const DIGEST = /@sha256:[0-9a-f]{64}$/;
/** A written expression's constant, when it holds one and no reference. */
const constant = (expression: unknown): unknown =>
  isObject(expression) && !("references" in expression) ? expression.constant_value : undefined;
/** A written expression's references. */
const refs = (expression: unknown): string[] => list(object(expression).references).map(text);
/** Each container of a Cloud Run service's or job's configuration or planned values. */
const containersOf = (node: unknown): Record<string, unknown>[] =>
  [...at(node, ["template", "containers"]), ...at(node, ["template", "template", "containers"])]
    .flatMap(list).map(object);
/** A Cloud Run resource as written, then as each instance plans it: its address, whether written, its containers. */
function workload(plan: unknown, address: string): [string, boolean, Record<string, unknown>[]][] {
  const written = declared(plan).filter((r) => r.address === address).map((r) => r.expressions);
  const planned = changes(plan).filter((c) => c.mode === "managed" && base(text(c.address)) === address);
  return [
    ...written.map((e): [string, boolean, Record<string, unknown>[]] => [address, true, containersOf(e)]),
    ...planned.filter((c) => isObject(object(c.change).after))
      .map((c): [string, boolean, Record<string, unknown>[]] => [text(c.address), false, containersOf(after(c))]),
  ];
}
const webService = (plan: unknown): [string, boolean, Record<string, unknown>[]][] => workload(plan, WEB);
/** Each environment entry's name and its written expression or planned value, on the containers named `name`. */
const envOf = (containers: Record<string, unknown>[], name: string, written: boolean): [string, unknown][] =>
  containers.filter((c) => blockName(c, written) === name).flatMap((c) => list(c.env).map(object))
    .map((e): [string, unknown] => [blockName(e, written), e.value]);
/** An environment name as a refusal may print it. */
const envName = (name: string): string => (/^[A-Z][A-Z0-9_]*$/.test(name) ? name : "a name not written as one");

/**
 * The database server's CA as each reader mounts it (PT-11b5, ADR-0228; B-12): one secret volume of its container,
 * one item at a version's number, never `latest`, its mode 292 (octal 0444, read alone) for the volume and the item,
 * mounted at one directory with no sub-path. A production address's `sslcert` names `CA_DIRECTORY/CA_FILE`.
 */
const [CA_DIRECTORY, CA_FILE, CA_MODE] = ["/database-server-ca", "server-ca.pem", 292] as const;
/** Each resource mounting the CA, with its one container that mounts it: the web and the two jobs (P3). */
const CA_MOUNTED = new Map<string, unknown>([[WEB, WEB_APP],
  ...[`${JOB}.migrate`, `${JOB}.ops`].map((a): [string, unknown] => [a, jobOf(a).container])]);
/** A value with each object's keys in order, so two blocks compare whatever order their keys print in. */
const ordered = (value: unknown): unknown => Array.isArray(value) ? value.map(ordered) : isObject(value) ?
  Object.fromEntries(Object.keys(value).sort().map((key) => [key, ordered(value[key])])) : value;
/** The CA's one volume exactly, written or planned; written, every value a constant or the one reference. */
function caVolume(volume: unknown, written: boolean): boolean {
  const fixed = (v: unknown): unknown => ({ constant_value: v });
  const ref = `google_secret_manager_secret.this["${SERVER_CA}"]`;
  const version = written ? { references: [`var.secret_versions["${SERVER_CA}"]`, "var.secret_versions"] } :
    at(volume, ["secret", "items", "version"]).find((v) => /^[1-9][0-9]*$/.test(text(v)));
  const item = { path: written ? fixed(CA_FILE) : CA_FILE, version, mode: written ? fixed(CA_MODE) : CA_MODE };
  const expected = written ? { name: fixed(SERVER_CA), secret: [{ default_mode: fixed(CA_MODE), items: [item],
    secret: { references: [`${ref}.secret_id`, ref, "google_secret_manager_secret.this"] } }] } :
    { name: SERVER_CA, cloud_sql_instance: [], empty_dir: [], gcs: [], nfs: [],
      secret: [{ default_mode: CA_MODE, items: [item], secret: SERVER_CA }] };
  return version !== undefined && same(ordered(volume), ordered(expected));
}
/** The CA's one mount, written or planned: its volume at the directory, with no sub-path. */
const caMount = (written: boolean): unknown => written ?
  { name: { constant_value: SERVER_CA }, mount_path: { constant_value: CA_DIRECTORY } } :
  { name: SERVER_CA, mount_path: CA_DIRECTORY, sub_path: null };

/**
 * P3 (PT-10a10, ADR-0219; ADR-0175 Decision 5): the web service's web container runs `var.web_image` alone, and no
 * container whose image is `var.web_image`, written or planned, has a `command` or `args`, so the image's own
 * entrypoint runs. Its jobs' half (PT-10a12, ADR-0220; ADR-0206 Decision 4): each job of jobs.json runs exactly its
 * one listed container, with no `command` and no `args`, written or planned: the migrate image runs its own
 * `migrate deploy`, and the ops job stores no arguments, which an operator gives for each run. And no Cloud Run
 * resource runs or mounts anything beside its listed containers (ADR-0220 Decision 9): no sandbox, whose templates no
 * other rule reads, no container launching one, and no volume, which could mount a secret or the bucket outside the
 * environment P14 lists; none written, none planned. Since PT-11b5 the web service and the two jobs each have exactly
 * one volume, the database server's CA as `caVolume` holds it, and their one listed container exactly its one mount,
 * written and planned: a wider mode, a second item, a version not a number, a sub-path, a second volume or mount,
 * or a volume of the bucket or any other kind is refused (ADR-0228; F18). The sidecar's mounts are P9's.
 */
function p3(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P3", address, problem });
  const image = object(object(object(plan).variables).web_image).value;
  for (const [address, written, containers] of webService(plan)) {
    const web = containers.filter((c) => blockName(c, written) === WEB_APP);
    if (written && !web.every((c) => same(refs(c.image), ["var.web_image"]) && constant(c.image) === undefined)) {
      refuse(address, "the web container's image, not var.web_image alone");
    }
  }
  for (const resource of [...declared(plan), ...changes(plan)]) {
    const written = "expressions" in resource;
    for (const c of containersOf(written ? resource.expressions : after(resource))) {
      const web = written ? refs(c.image).includes("var.web_image") : c.image === image && typeof image === "string";
      for (const field of ["command", "args"].filter((f) => web && (written ? f in c : isSet(c[f])))) {
        refuse(text(resource.address), `${field} on the web image, not its own entrypoint`);
      }
    }
  }
  for (const listed of JOBS.keys()) {
    for (const [address, written, containers] of workload(plan, listed)) {
      if (!same(containers.map((c) => blockName(c, written)), [jobOf(listed).container])) {
        refuse(address, "containers other than its one listed container");
      }
      for (const c of containers) {
        for (const field of ["command", "args"].filter((f) => (written ? f in c : isSet(c[f])))) {
          refuse(address, `${field} stored on a job's container, not its image's own`);
        }
      }
    }
  }
  const run = [...declared(plan), ...changes(plan)].filter((r) => (r.type === SERVICE || r.type === JOB) &&
    ("expressions" in r || isObject(object(r.change).after)));
  for (const resource of run) {
    const [address, written] = [text(resource.address), "expressions" in resource];
    const node = written ? resource.expressions : after(resource);
    const templates = [...blocks(node, ["template"]), ...blocks(node, ["template", "template"])].map(object);
    const has = (field: string): boolean => templates.some((t) => (written ? field in t : isSet(t[field])));
    const reader = CA_MOUNTED.get(base(address));
    const volumes = templates.flatMap((t) => list(t.volumes));
    if (has("sandboxes")) refuse(address, "a sandbox, which no other rule reads");
    if (reader === undefined && has("volumes")) refuse(address, "a volume, which could mount a secret or the bucket");
    else if (reader !== undefined && (volumes.length !== 1 || !caVolume(volumes[0], written))) {
      refuse(address, "volumes, not the database server's CA alone, read-only by a version's number");
    }
    for (const c of containersOf(node).filter((c) => reader !== undefined && blockName(c, written) === reader)) {
      const mounts = list(c.volume_mounts);
      if (mounts.length !== 1 || !same(ordered(mounts[0]), ordered(caMount(written)))) {
        refuse(address, `volume_mounts, not the CA's one mount at ${CA_DIRECTORY}`);
      }
    }
    if (containersOf(node).some((c) => (written ? "sandbox_launcher" in c : c.sandbox_launcher === true))) {
      refuse(address, "sandbox_launcher on a container, which would launch a sandbox");
    }
  }
  return found;
}

/** The load balancer (PT-10a11, ADR-0219 "Built in PT-10a11"), each resource at its one address. */
const [NEG, BACKEND, MAP, REDIRECT, TLS, CERT, HTTPS, HTTP, ADDRESS, RULE_443, RULE_80] = [
  "google_compute_region_network_endpoint_group.web", "google_compute_backend_service.web",
  "google_compute_url_map.web", "google_compute_url_map.redirect", "google_compute_ssl_policy.web",
  "google_compute_managed_ssl_certificate.web", "google_compute_target_https_proxy.web",
  "google_compute_target_http_proxy.redirect", "google_compute_global_address.web",
  "google_compute_global_forwarding_rule.https", "google_compute_global_forwarding_rule.http"] as const;
const ENTRANCE: readonly string[] = [NEG, BACKEND, MAP, REDIRECT, TLS, CERT, HTTPS, HTTP, ADDRESS, RULE_443, RULE_80];
/** The peered range for Cloud SQL (ADR-0215), a global address that is not the entrance's. */
const PEERED = "google_compute_global_address.private_services";
const typeOf = (address: string): string => address.slice(0, address.lastIndexOf("."));
/** Each setting written as a constant and planned as this value. */
const HOLDS: readonly (readonly [string, string, unknown])[] = [
  [WEB, "ingress", "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"], [WEB, "default_uri_disabled", true],
  [WEB, "invoker_iam_disabled", true], [NEG, "network_endpoint_type", "SERVERLESS"],
  [BACKEND, "load_balancing_scheme", "EXTERNAL_MANAGED"], [BACKEND, "enable_cdn", false],
  [BACKEND, "log_config.enable", false], [REDIRECT, "default_url_redirect.https_redirect", true],
  [TLS, "profile", "MODERN"], [TLS, "min_tls_version", "TLS_1_2"], [HTTPS, "tls_early_data", "DISABLED"],
  [RULE_443, "load_balancing_scheme", "EXTERNAL_MANAGED"], [RULE_443, "port_range", "443"],
  [RULE_80, "load_balancing_scheme", "EXTERNAL_MANAGED"], [RULE_80, "port_range", "80"],
];
/** Each field written as a reference to that resource alone, so the chain runs from each rule to the service. */
const WIRED: readonly (readonly [string, string, string])[] = [
  [NEG, "cloud_run.service", WEB], [BACKEND, "backend.group", NEG], [MAP, "default_service", BACKEND],
  [HTTPS, "url_map", MAP], [HTTPS, "ssl_certificates", CERT], [HTTPS, "ssl_policy", TLS], [HTTP, "url_map", REDIRECT],
  [RULE_443, "target", HTTPS], [RULE_443, "ip_address", ADDRESS], [RULE_80, "target", HTTP],
  [RULE_80, "ip_address", ADDRESS],
];
/**
 * What each may not have, written or planned set: another target than the service, or a tag or URL mask routing to
 * another revision or service; a Cloud Armor policy (V11), a request header of its own, a health check or outlier
 * detection (V10), a CDN's settings, IAP or security settings, whose fields can hold a secret or key (P2); any
 * route or request header on the HTTPS map but its one backend; on the redirect map anything but the redirect to
 * HTTPS on the same host and path; a certificate other than the managed one, or mutual TLS; an address of another
 * kind than Google's external default.
 */
const NEVER: readonly (readonly [string, readonly string[]])[] = [
  [NEG, ["app_engine", "cloud_function", "psc_target_service", "subnetwork", "cloud_run.tag", "cloud_run.url_mask"]],
  [BACKEND, ["security_policy", "edge_security_policy", "custom_request_headers", "health_checks",
    "outlier_detection", "cdn_policy", "iap", "security_settings"]],
  [MAP, ["default_url_redirect", "default_route_action", "host_rule", "path_matcher", "header_action"]],
  [REDIRECT, ["default_service", "default_route_action", "host_rule", "path_matcher", "header_action",
    ...["host_redirect", "path_redirect", "prefix_redirect"].map((field) => `default_url_redirect.${field}`)]],
  [HTTPS, ["certificate_map", "certificate_manager_certificates", "server_tls_policy"]],
  [ADDRESS, ["address_type", "purpose", "network"]],
  [RULE_443, ["backend_service"]], [RULE_80, ["backend_service"]],
];
/** Ways in or out that P4 refuses whatever their settings: each type's pattern and why. */
const NOT_IN: readonly (readonly [RegExp, string])[] = [
  [/^google_cloud_run_domain_mapping$/, "a domain mapping, a way in other than the load balancer"],
  [/^google_cloud_run_(?:v2_)?service_iam_/, "an invoker binding on a Cloud Run service, whose check is off"],
  [/^google_compute_backend_bucket$/, "a backend bucket, content served from storage"],
  [/^google_compute_(?:region_)?security_policy/, "a Cloud Armor policy (V11)"],
];

/**
 * P4 (PT-10a11, ADR-0219 "Built in PT-10a11"; plan P4, C-14, Q5(a), Q9): with `workloads` on, exactly the entrance's
 * resources are planned, each once, and none with it off; the web service keeps its load balancer ingress with its
 * `run.app` address and invoker check off; each of `HOLDS` is written and planned as listed, each of `WIRED` written
 * as that reference alone, and none of `NEVER` written or planned set; the backend has one backend; the certificate
 * names `var.domain` alone, written and planned; and no type of `NOT_IN` is declared or planned. It prints addresses,
 * fields and listed values, never an input's value.
 */
function p4(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P4", address, problem });
  const variables = object(object(plan).variables);
  const workloads = object(variables.workloads).value;
  const planned = changes(plan).filter((c) => c.mode === "managed");
  for (const type of new Set(ENTRANCE.map(typeOf))) {
    const ours = ENTRANCE.filter((a) => typeOf(a) === type);
    const bases = planned.filter((c) => c.type === type).map((c) => base(text(c.address))).filter((a) => a !== PEERED);
    for (const address of new Set(bases.filter((a) => !ours.includes(a)))) {
      refuse(address, `a ${type} not the entrance's`);
    }
    if (typeof workloads !== "boolean") continue;
    for (const address of ours) {
      const count = bases.filter((a) => a === address).length;
      const state = workloads ? "on, not exactly one" : "off, not none";
      if (count !== (workloads ? 1 : 0)) refuse(address, `${count} planned with workloads ${state}`);
    }
  }
  const resources = new Map(declared(plan).map((r) => [text(r.address), object(r.expressions)]));
  const instances = (address: string): Record<string, unknown>[] =>
    planned.filter((c) => base(text(c.address)) === address && isObject(object(c.change).after));
  for (const [address, path, value] of HOLDS) {
    const steps = path.split(".");
    const written = at(resources.get(address), steps);
    if (written.length === 0 || !written.every((e) => constant(e) === value)) {
      refuse(address, `${path}, not written as ${String(value)}`);
    }
    for (const change of instances(address)) {
      const values = at(after(change), steps);
      if (values.length === 0 || !values.every((v) => v === value)) {
        refuse(text(change.address), `${path}, not planned as ${String(value)}`);
      }
    }
  }
  const alone = (ref: string, target: string): boolean =>
    ref === target || ref.startsWith(`${target}[`) || ref.startsWith(`${target}.`);
  for (const [address, path, target] of WIRED) {
    const written = at(resources.get(address), path.split("."));
    const wired = written.length === 1 && constant(written[0]) === undefined && refs(written[0]).length > 0 &&
      refs(written[0]).every((ref) => alone(ref, target));
    if (!wired) refuse(address, `${path}, not written as ${target}'s alone`);
  }
  for (const [address, paths] of NEVER) {
    for (const path of paths.map((p) => p.split("."))) {
      const set = at(resources.get(address), path).length > 0 ||
        instances(address).some((c) => at(after(c), path).some(isSet));
      if (set) refuse(address, `${path.join(".")}, written or planned`);
    }
  }
  const backends = [list(resources.get(BACKEND)?.backend), ...instances(BACKEND).map((c) => list(after(c).backend))];
  if (backends.some((b) => b.length !== 1)) refuse(BACKEND, "not exactly one backend");
  const domain = object(variables.domain).value;
  const domains = at(resources.get(CERT), ["managed", "domains"]);
  const named = domains.length === 1 && same(refs(domains[0]), ["var.domain"]) && constant(domains[0]) === undefined &&
    instances(CERT).every((c) => same(at(after(c), ["managed", "domains"]), [[domain]]));
  if (!named) refuse(CERT, "managed.domains, not var.domain alone");
  for (const resource of [...declared(plan), ...planned]) {
    for (const [, why] of NOT_IN.filter(([pattern]) => pattern.test(text(resource.type)))) {
      refuse(text(resource.address), why);
    }
  }
  return found;
}

/**
 * P10 (PT-10a10, ADR-0219; C-11): `KEEP_ALIVE_TIMEOUT` is set on the web service's web container alone, written as a
 * constant and planned as whole milliseconds above 0, so Next.js's `server.js` reads it; that it equals V2 is P7's.
 */
function p10(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P10", address, problem });
  const NAME = "KEEP_ALIVE_TIMEOUT";
  for (const [address, written, containers] of webService(plan)) {
    for (const [, value] of envOf(containers, WEB_APP, written).filter(([key]) => key === NAME)) {
      const v = written ? constant(value) : value;
      if (typeof v !== "string" || !/^[0-9]+$/.test(v) || Number(v) <= 0) {
        refuse(address, `${NAME}, not ${written ? "written" : "planned"} as whole milliseconds above 0`);
      }
    }
  }
  for (const resource of [...declared(plan), ...changes(plan)]) {
    const written = "expressions" in resource;
    for (const c of containersOf(written ? resource.expressions : after(resource))) {
      const web = base(text(resource.address)) === WEB && blockName(c, written) === WEB_APP;
      if (!web && list(c.env).some((e) => blockName(e, written) === NAME)) {
        refuse(text(resource.address), `${NAME}, set on a container other than the web service's web container`);
      }
    }
  }
  return found;
}

/**
 * P14 (PT-10a10, ADR-0219; C-10, S4): the web service's web container's environment names are written as constants
 * and are exactly `web-env.json`'s, each once, written and planned; a plain name has a value and no source; a secret
 * name has no value and its source is its own container of `web-env.json` and that container's number in
 * `var.secret_versions`, referenced alone and planned as a number, never `latest`. Since PT-10a12 the same holds of
 * each job's one container and its names in `jobs.json`, a secret's name alone (ADR-0220); since PT-11a7 a job's
 * plain names too, the check job's two (ADR-0230). It prints a name only in an environment name's form, and never a
 * value.
 */
function p14(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P14", address, problem });
  const listed: [string, unknown, string, string[], Map<string, unknown>][] = [
    [WEB, WEB_APP, "web-env.json", webEnv.plain, own(webEnv.secrets)],
    ...[...JOBS.keys()].map((a): [string, unknown, string, string[], Map<string, unknown>] =>
      [a, jobOf(a).container, "jobs.json", list(jobOf(a).plain).map(text), own(jobOf(a).secrets)]),
  ];
  for (const [resource, name, file, plain, secretOf] of listed) {
    const names = [...plain, ...secretOf.keys()].sort();
    for (const [address, written, containers] of workload(plan, resource)) {
      const env = containers.filter((c) => blockName(c, written) === name).flatMap((c) => list(c.env).map(object));
      const seen = env.map((e) => blockName(e, written));
      for (const missing of names.filter((n) => !seen.includes(n))) refuse(address, `${missing}, on ${file}, not set`);
      for (const [i, key] of seen.entries()) {
        const entry = env[i] ?? {};
        if (seen.indexOf(key) !== i) refuse(address, `${envName(key)}, set more than once`);
        else if (!names.includes(key)) refuse(address, `${envName(key)}, not on ${file}`);
        const source = list(entry.value_source).flatMap((v) => list(object(v).secret_key_ref)).map(object);
        const container = text(secretOf.get(key));
        if (!secretOf.has(key)) {
          if (source.length > 0 || (written ? !isExpression(entry.value) : typeof entry.value !== "string")) {
            refuse(address, `${envName(key)}, not a plain value`);
          }
          continue;
        }
        const ref = `google_secret_manager_secret.this["${container}"]`;
        const version = `var.secret_versions["${container}"]`;
        const fromIt = (found: string[], one: string, more: string[]): boolean =>
          found.includes(one) && found.every((r) => r === one || more.includes(r));
        const [secret, number] = [source[0]?.secret, source[0]?.version];
        const ok = source.length === 1 && (written ?
          !("value" in entry) && fromIt(refs(number), version, ["var.secret_versions"]) &&
            fromIt(refs(secret), ref, [`${ref}.secret_id`, "google_secret_manager_secret.this"]) :
          [undefined, null, ""].includes(entry.value as string | null | undefined) && secret === container &&
            /^[1-9][0-9]*$/.test(text(number)));
        if (!ok) refuse(address, `${key}, not from ${container} by a version's number alone`);
      }
    }
  }
  return found;
}

/** The one image repository (ADR-0215 Decision 3), whose path in the region and project every image is in (P11). */
const REPOSITORY = "google_artifact_registry_repository.images";
/** An image's name below the repository and its digest, the one form P11 admits. */
const IMAGE = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*@sha256:[0-9a-f]{64}$/;
/** Each Cloud Run resource's containers, by name, and the one image input each runs (P11). */
const IMAGES = new Map<string, Map<unknown, string>>([
  [WEB, new Map([[WEB_APP, "var.web_image"], [SIDECAR, "var.clamav_image"]])],
  ...[...JOBS.keys()].map((a): [string, Map<unknown, string>] =>
    [a, new Map([[jobOf(a).container, text(jobOf(a).image)]])]),
]);

/**
 * P11 (PT-10a12, ADR-0220; plan P11): each Cloud Run container's image is written as its own image input alone, and
 * planned known, by a full digest, in the project's own registry path: `<region>-docker.pkg.dev/<project>/` and the
 * one repository's planned id, the region and project being the planned inputs'; no image's name and no input
 * reference (`var.` and a name holding `worker`) names a worker, which has no image here (C9). It prints an address
 * and a listed container's name, never an image.
 */
function p11(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P11", address, problem });
  const variables = object(object(plan).variables);
  const [project, region] = [text(object(variables.project_id).value), text(object(variables.region).value)];
  const ids = changes(plan).filter((c) => c.mode === "managed" && c.address === REPOSITORY)
    .map((c) => after(c).repository_id);
  const id = ids.length === 1 && typeof ids[0] === "string" ? ids[0] : "";
  // With no repository, project or region planned no image can be in their path: refused once, here.
  const known = id !== "" && project !== "" && region !== "";
  if (!known) refuse(REPOSITORY, "no one repository, project and region planned");
  const path = `${region}-docker.pkg.dev/${project}/${id}/`;
  for (const resource of [...declared(plan), ...changes(plan)]) {
    const [address, written] = [text(resource.address), "expressions" in resource];
    const inputs = IMAGES.get(base(address));
    for (const c of containersOf(written ? resource.expressions : after(resource))) {
      const name = blockName(c, written);
      const shown = inputs?.has(name) === true ? `the ${name} container` : "a container";
      const input = inputs?.get(name);
      if (written && (input === undefined || !same(refs(c.image), [input]) || constant(c.image) !== undefined)) {
        refuse(address, `${shown}'s image, not its own image input alone`);
      }
      if (written) continue;
      const image = c.image;
      const rest = typeof image === "string" && image.startsWith(path) ? image.slice(path.length) : "";
      if (typeof image !== "string") refuse(address, `${shown}'s image, not known when planned`);
      else if (known && !IMAGE.test(rest)) {
        refuse(address, `${shown}'s image, not by digest in the project's own registry repository`);
      } else if (/worker/i.test(rest.slice(0, rest.indexOf("@")))) refuse(address, `${shown}'s image, a worker's`);
    }
    const worker = strings(resource.expressions).some((s) => /^var\.\w*worker/i.test(s));
    if (worker) refuse(address, "a reference to a worker's input");
  }
  return found;
}

/**
 * P9's file half (PT-10a8, ADR-0218): each of our ClamAV image's files is readable, each of its settings is the
 * owner's or the CTO's and written once, every CTO setting is written as listed, and the image turns freshclam's
 * daemon off. It prints a key only when it is a setting's name, and a listed value, never another.
 *
 * Its plan half (PT-10a10, ADR-0219; plan section 8.6, C-25): the web service has exactly the web and the ClamAV
 * containers, each once; the sidecar runs `var.clamav_image` alone, planned by its digest, with no port, environment,
 * command, args or volume of its own, so the image's entrypoint and settings run, and its startup probe asks TCP 3310;
 * the web container waits for it alone, and its `CLAMAV_HOST` and `CLAMAV_PORT` are written and planned as loopback's
 * 127.0.0.1 and 3310.
 */
function p9(plan: unknown, lists: Lists): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P9", address, problem });
  for (const [file, fixed] of FIXED) {
    if (lists.read(file) === undefined) refuse(file, "not a file of the repository");
    const settings = written(file, lists);
    const keys = settings.map(([key]) => key);
    for (const key of new Set(keys)) {
      const name = ENTRY.key.test(key) ? key : "a setting";
      if (keys.indexOf(key) !== keys.lastIndexOf(key)) refuse(file, `${name}, written more than once`);
      if (!fixed.has(key) && !OWNED.get(file)?.includes(key)) refuse(file, `${name}, not a listed setting`);
    }
    for (const [key, value] of fixed) {
      if (!settings.some(([k, v]) => k === key && v === value)) refuse(file, `${key}, not written as ${value}`);
    }
  }
  if (!written(CLAMAV_IMAGE, lists).some(([key, value]) => key === "CLAMAV_NO_FRESHCLAMD" && value === "true")) {
    refuse(CLAMAV_IMAGE, "CLAMAV_NO_FRESHCLAMD, not true: freshclam's daemon would start");
  }

  const image = object(object(object(plan).variables).clamav_image).value;
  for (const [address, written, containers] of webService(plan)) {
    const names = containers.map((c) => blockName(c, written)).sort();
    if (!same(names, [SIDECAR, WEB_APP])) refuse(address, "containers other than the web and ClamAV containers, once");
    for (const c of containers.filter((c) => blockName(c, written) === SIDECAR)) {
      const ours = written ? same(refs(c.image), ["var.clamav_image"]) && constant(c.image) === undefined :
        c.image === image && DIGEST.test(text(image));
      if (!ours) {
        refuse(address, `the ClamAV container's image, not var.clamav_image ${written ? "alone" : "by digest"}`);
      }
      for (const field of ["ports", "env", "command", "args", "volume_mounts"]) {
        if (written ? field in c : isSet(c[field])) refuse(address, `${field} on the ClamAV container`);
      }
      const port = at(c, ["startup_probe", "tcp_socket", "port"]).map((v) => (written ? constant(v) : v));
      if (!same(port, [3310])) refuse(address, "the ClamAV container's startup probe, not TCP on 3310");
    }
    for (const c of containers.filter((c) => blockName(c, written) === WEB_APP)) {
      const after = written ? constant(c.depends_on) : c.depends_on;
      if (!same(after, [SIDECAR])) refuse(address, "the web container, not waiting for the ClamAV container alone");
    }
    const env = envOf(containers, WEB_APP, written);
    for (const [name, value] of CLAMAV_ENV) {
      const values = env.filter(([key]) => key === name).map(([, v]) => (written ? constant(v) : v));
      if (values.length === 0 || !values.every((v) => v === value)) refuse(address, `${name}, not ${value}`);
    }
  }
  return found;
}

/** The alert channels' type and what `monitoring.json` lists of them: one address, kind, label and two texts. */
const CHANNEL = "google_monitoring_notification_channel";
const LISTED = monitoring.channel;
/** The most recipients: Google's limit of channels on one policy (ADR-0223 Decision 8). */
const MOST_RECIPIENTS = 16;
/** One recipient, as `variables.tf` validates each of `var.alert_recipients`: no prefix, space, `/` or `:`. */
const RECIPIENT = /^[^@:/\s]+@[^@:/\s]+$/;
/**
 * A host no mail reaches (S2, ADR-0223 Decision 8): one named or under the reserved or local top-level names `test`,
 * `example`, `invalid`, `localhost`, `local` and `internal`, or `home.arpa`. Real-plan mode refuses a recipient's
 * alone; every other input keeps ADR-0221's rule, P12's.
 */
const UNDELIVERED = /(?:^|\.)(?:test|example|invalid|localhost|local|internal|home\.arpa)\.?$/i;
/** The references a channel's `count` and `labels` hold, each exactly and with no constant (C-3). */
const COUNT_FROM = ["var.alert_recipients", "var.workloads"];
const LABEL_FROM = ["count.index", "var.alert_recipients"];
const onlyFrom = (expression: unknown, names: readonly string[]): boolean =>
  !("constant_value" in object(expression)) && same(list(object(expression).references).map(text).sort(), names);

/**
 * P17 (PT-10b3, ADR-0223 Decisions 4 and 8, "Built in PT-10b3"): P17.1, the alert channels. `var.alert_recipients`
 * plans 1 to 16 different addresses, each name@host. Each channel is declared at monitoring.json's one address, its
 * `count` from `var.workloads` and `var.alert_recipients` alone and no `for_each`, so no address is ever part of a
 * resource's; `type` written as the listed constant; `labels` from `var.alert_recipients` and `count.index` alone,
 * so never a literal address; no `sensitive_labels` or `user_labels` written; `enabled` written, if at all, true.
 * With `workloads` on one channel is planned per recipient, none off, each planned email and enabled, its labels the
 * one listed key, holding its own recipient, so a credential in `labels` is refused too, with no sensitive or user
 * label, and its display name and description as listed. In real-plan mode no recipient's host is a reserved or
 * local name. It prints no address. Since PT-10b4 also P17.2 and P17.3, the counters (`counters`), and since PT-10b5
 * P17.4 to P17.6, the policies (`policies`).
 */
function p17(plan: unknown, mode: Mode, lists: Lists): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (address: string, problem: string): void => void found.push({ rule: "P17", address, problem });
  const variables = object(object(plan).variables);
  const given = object(variables.alert_recipients).value;
  const recipients = list(given).map(text);
  if (!Array.isArray(given) || recipients.length < 1 || recipients.length > MOST_RECIPIENTS ||
    new Set(recipients).size !== recipients.length || !recipients.every((r) => RECIPIENT.test(r))) {
    refuse("var.alert_recipients", `not 1 to ${MOST_RECIPIENTS} different addresses, each name@host`);
  }
  // Compared, never printed: in real-plan mode an address is a person's.
  if (mode === "real" && recipients.some((r) => UNDELIVERED.test(r.slice(r.lastIndexOf("@") + 1)))) {
    refuse("var.alert_recipients", "a recipient under a reserved or local name, which no mail reaches");
  }
  const other = `a channel other than ${LISTED.address}`;
  for (const resource of declared(plan).filter((r) => r.type === CHANNEL)) {
    const [address, written] = [text(resource.address), own(resource.expressions)];
    if (address !== LISTED.address) refuse(address, other);
    if ("for_each_expression" in resource) refuse(address, "for_each, which puts each key in an address");
    if (!onlyFrom(resource.count_expression, COUNT_FROM)) {
      refuse(address, "count, not from var.workloads and var.alert_recipients alone");
    }
    if (!same(written.get("type"), { constant_value: LISTED.type })) {
      refuse(address, `type, not written as ${LISTED.type}`);
    }
    if (!onlyFrom(written.get("labels"), LABEL_FROM)) {
      refuse(address, "labels, not from var.alert_recipients and count.index alone");
    }
    for (const field of ["sensitive_labels", "user_labels"].filter((f) => written.has(f))) {
      refuse(address, `${field}, written`);
    }
    if (written.has("enabled") && !same(written.get("enabled"), { constant_value: true })) {
      refuse(address, "enabled, written other than true");
    }
  }
  const planned = changes(plan).filter((c) => c.type === CHANNEL && c.mode === "managed");
  for (const change of planned.filter((c) => isObject(object(c.change).after))) {
    const [address, values] = [text(change.address), after(change)];
    const index = typeof change.index === "number" ? change.index : -1;
    const labels = own(values.labels);
    if (base(address) !== LISTED.address) refuse(address, other);
    if (values.type !== LISTED.type) refuse(address, `type, not planned as ${LISTED.type}`);
    if (!same([...labels.keys()], [LISTED.label])) refuse(address, `labels, not ${LISTED.label} alone`);
    else if (labels.get(LISTED.label) !== recipients[index]) {
      refuse(address, `${LISTED.label}, not its own recipient of var.alert_recipients`);
    }
    if (values.enabled === false) refuse(address, "enabled, planned false");
    for (const field of ["sensitive_labels", "user_labels"].filter((f) => isSet(values[f]) && !same(values[f], {}))) {
      refuse(address, `${field}, planned`);
    }
    if (values.display_name !== LISTED.display_name.replace("%d", String(index + 1))) {
      refuse(address, "display_name, not as monitoring.json lists it");
    }
    if (values.description !== LISTED.description) refuse(address, "description, not as monitoring.json lists it");
  }
  const workloads = object(variables.workloads).value;
  const counted = planned.filter((c) => base(text(c.address)) === LISTED.address && isObject(object(c.change).after));
  if (typeof workloads === "boolean" && counted.length !== (workloads ? recipients.length : 0)) {
    const state = workloads ? "on, not one per recipient" : "off, not none";
    refuse(LISTED.address, `${counted.length} planned with workloads ${state}`);
  }
  counters(plan, refuse);
  policies(plan, lists, refuse);
  return found;
}

/** The log-based counters and what `monitoring.json` lists of each, by its address (P17.2, P17.3). */
const METRIC = "google_logging_metric";
const METRICS = own(monitoring.metrics);
/** The labels a counter may carry, each extracted from its own field of the line: bounded, no customer data (B-5). */
const EXTRACTED = new Map([["code", "EXTRACT(jsonPayload.code)"], ["route", "EXTRACT(jsonPayload.route)"]]);

/**
 * P17.2 and P17.3 (PT-10b4, ADR-0223 Decision 8, "Built in PT-10b4"): the counters. Each is declared at a listed
 * address, its `count` from `var.workloads` alone and no `for_each`, and no `bucket_name` is written. With `workloads`
 * on each listed counter is planned once, none off. Each planned one has its listed name, is in the project and
 * project-scoped, with no `bucket_name`, so it counts lines excluded from `_Default` (C-5); not disabled; one
 * descriptor, `DELTA` and `INT64`, with no value extractor, bucket options, description or display name; its labels
 * exactly the listed ones, each a `STRING` `code` or `route` extracted from that field of the line; and its filter
 * `monitoring.json`'s whole (P17.3), which names the service, the severity and the component (C-14). A filter is
 * compared, never printed.
 */
function counters(plan: unknown, refuse: (address: string, problem: string) => void): void {
  const unlisted = "a counter not on monitoring.json";
  for (const resource of declared(plan).filter((r) => r.type === METRIC)) {
    const address = text(resource.address);
    if (!METRICS.has(address)) refuse(address, unlisted);
    if ("for_each_expression" in resource) refuse(address, "for_each, not count");
    if (!onlyFrom(resource.count_expression, ["var.workloads"])) refuse(address, "count, not from var.workloads alone");
    if ("bucket_name" in object(resource.expressions)) refuse(address, "bucket_name, written: not project-scoped");
  }
  const planned = changes(plan).filter((c) => c.type === METRIC && c.mode === "managed" &&
    isObject(object(c.change).after));
  for (const change of planned) {
    const [address, values] = [text(change.address), after(change)];
    const listed = object(METRICS.get(base(address)));
    if (!METRICS.has(base(address))) {
      refuse(address, unlisted);
      continue;
    }
    if (elsewhere(plan, change)) refuse(address, "in another project");
    if (values.name !== listed.name) refuse(address, "name, not listed");
    if (isSet(values.bucket_name)) refuse(address, "bucket_name, planned: not project-scoped");
    if (values.disabled === true) refuse(address, "disabled");
    const descriptors = list(values.metric_descriptor).map(object);
    const descriptor = object(descriptors[0]);
    if (descriptors.length !== 1 || descriptor.metric_kind !== "DELTA" || descriptor.value_type !== "INT64") {
      refuse(address, "not one DELTA INT64 counter");
    }
    for (const [field, value] of [["value_extractor", values.value_extractor], ["bucket_options",
      values.bucket_options], ["description", values.description], ["display_name", descriptor.display_name]]) {
      if (isSet(value)) refuse(address, `${text(field)}, planned`);
    }
    const labels = list(listed.labels).map(text).sort();
    const extractors = [...own(values.label_extractors)];
    const keys = list(descriptor.labels).map((label) => text(object(label).key)).sort();
    if (!same(extractors.map(([key]) => key).sort(), labels) || !same(keys, labels) ||
      !extractors.every(([key, value]) => EXTRACTED.get(key) === value)) {
      refuse(address, "labels, not the listed code or route extracted from the line");
    }
    if (!list(descriptor.labels).every((label) => !isSet(object(label).value_type) ||
      object(label).value_type === "STRING")) refuse(address, "a label not a STRING");
    if (values.filter !== filterOf(listed.filter)) refuse(address, "filter, not monitoring.json's");
  }
  const workloads = object(object(object(plan).variables).workloads).value;
  if (typeof workloads !== "boolean") return;
  for (const address of METRICS.keys()) {
    const count = planned.filter((c) => base(text(c.address)) === address).length;
    if (count !== (workloads ? 1 : 0)) {
      refuse(address, `${count} planned with workloads ${workloads ? "on, not one" : "off, not none"}`);
    }
  }
}

/** The alert policies (P17.4 to P17.6): the kinds of condition no policy may hold, beside its one threshold. */
const POLICY = "google_monitoring_alert_policy";
const KINDS = ["condition_absent", "condition_matched_log", "condition_monitoring_query_language",
  "condition_prometheus_query_language", "condition_sql"];
/** The runbooks' file, and the one line of a policy's documentation that names its heading there (P17.6). */
const RUNBOOKS = "docs/operator-procedures.md";
const RUNBOOK = /^Runbook: docs\/operator-procedures\.md, "([^"\n]+)"\.$/m;
/** An ATX heading line's text, `#` to `######`, its closing `#` run dropped; a setext heading is not read. */
const HEADING = /^#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
/** A line opening or closing a fenced code block, three or more backticks or tildes. */
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;
/** The headings of a Markdown file, skipping every line from a fence line to the next. */
const headings = (file: string): string[] => {
  let fenced = false;
  return file.split(/\r?\n/).flatMap((line) => {
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? undefined : HEADING.exec(line)?.[1];
    return heading === undefined ? [] : [heading];
  });
};
/** Google's limits on a policy (P17.5), each cited in ADR-0223, "Built in PT-10b5". */
const LIMITS = { channels: 16, filter: 2048, shortest: 60, longest: 90_000, missing: 60, close: 1800 } as const;
/** A duration as Google takes it, `<seconds>s`, in seconds; NaN for any other form. */
const seconds = (value: unknown): number =>
  /^\d+(?:\.\d+)?s$/.test(text(value)) ? Number.parseFloat(text(value)) : Number.NaN;
/** A list's one block, or nothing when it holds none or more than one. */
const single = (value: unknown): Record<string, unknown> | undefined =>
  list(value).length === 1 ? object(list(value)[0]) : undefined;
const NAMED = /(?<![\w.])metric\.type\s*=/;
const RESOURCE = /(?<![\w.])resource\.type\s*=/;

/**
 * P17.4 to P17.6 (PT-10b5, ADR-0223 Decision 8, "Built in PT-10b5"): the alert policies. Each is declared at a listed
 * address, its `count` from `var.workloads` alone and no `for_each`, `notification_channels` the channel resource
 * whole (C-6), and its filter from the listed counter alone, or from no resource for a built-in metric. With
 * `workloads` on each listed policy is planned once, none off. No planned policy holds an absence, log-match, MQL,
 * PromQL or SQL condition, listed or not. Each listed one, in the project, has its listed display name and
 * severity, combiner `OR`, is enabled, has no user label, and one threshold condition of the listed name: greater
 * than, one `ALIGN_DELTA` and `REDUCE_SUM` aggregation over every series (B-8), no denominator, forecast or trigger,
 * the filter `monitoring.json`'s whole (C-8); one documentation block, the listed content in Markdown, with no subject
 * or link (C-9); and an alert strategy prompting on open and close alone (P17.4). Google's limits hold (P17.5), and
 * the documentation names a heading of `docs/operator-procedures.md` (P17.6). A text is compared, never printed.
 */
function policies(plan: unknown, lists: Lists, refuse: (address: string, problem: string) => void): void {
  const listed = own(lists.policies);
  const unlisted = "a policy not on monitoring.json";
  for (const resource of declared(plan).filter((r) => r.type === POLICY)) {
    const [address, written] = [text(resource.address), own(resource.expressions)];
    if (!listed.has(address)) {
      refuse(address, unlisted);
      continue;
    }
    if ("for_each_expression" in resource) refuse(address, "for_each, not count");
    if (!onlyFrom(resource.count_expression, ["var.workloads"])) refuse(address, "count, not from var.workloads alone");
    if (!onlyFrom(written.get("notification_channels"), [LISTED.address])) {
      refuse(address, `notification_channels, not ${LISTED.address} whole`);
    }
    const metric = text(object(listed.get(address)).metric);
    const counter = metric.startsWith(`${METRIC}.`);
    const from = at(written.get("conditions"), ["condition_threshold", "filter"]).flatMap(refs);
    if (counter && (!from.includes(metric) || !from.every((r) => r === metric || r.startsWith(`${metric}[`)))) {
      refuse(address, `filter, not from ${metric} alone`);
    }
    if (!counter && from.length > 0) refuse(address, "filter, referencing a resource for a built-in metric");
  }
  const planned = changes(plan).filter((c) => c.type === POLICY && c.mode === "managed" &&
    isObject(object(c.change).after));
  const channels = changes(plan).filter((c) => c.type === CHANNEL && base(text(c.address)) === LISTED.address &&
    isObject(object(c.change).after)).length;
  const runbooks = headings(lists.read(RUNBOOKS) ?? "");
  for (const change of planned) {
    const [address, values] = [text(change.address), after(change)];
    const conditions = list(values.conditions).map(object);
    for (const kind of KINDS.filter((k) => conditions.some((c) => isSet(c[k])))) {
      refuse(address, `a ${kind} condition`);
    }
    if (!listed.has(base(address))) {
      refuse(address, unlisted);
      continue;
    }
    const policy = object(listed.get(base(address)));
    const asListed = (field: string): string => `${field}, not as monitoring.json lists it`;
    if (elsewhere(plan, change)) refuse(address, "in another project");
    if (values.display_name !== policy.display_name) refuse(address, asListed("display_name"));
    if (values.severity !== policy.severity) refuse(address, asListed("severity"));
    if (values.combiner !== "OR" || values.enabled !== true) refuse(address, "not enabled with combiner OR");
    if (isSet(values.user_labels) && !same(values.user_labels, {})) refuse(address, "user_labels, planned");
    const doc = single(values.documentation);
    if (doc?.content !== list(policy.content).map(text).join("\n") || doc.mime_type !== "text/markdown") {
      refuse(address, asListed("documentation"));
    }
    for (const field of ["subject", "links"].filter((f) => isSet(doc?.[f]))) refuse(address, `documentation.${field}`);
    const strategy = single(values.alert_strategy);
    if (!same(strategy?.notification_prompts, ["OPENED", "CLOSED"]) || isSet(strategy?.notification_rate_limit) ||
      isSet(strategy?.notification_channel_strategy)) {
      refuse(address, "alert_strategy, not prompting on open and close");
    }
    const condition = conditions.length === 1 ? conditions[0] : undefined;
    const threshold = single(condition?.condition_threshold);
    if (condition === undefined || threshold === undefined) refuse(address, "not one threshold condition");
    else {
      if (condition.display_name !== policy.condition) refuse(address, asListed("the condition's display_name"));
      if (threshold.comparison !== "COMPARISON_GT") refuse(address, "comparison, not COMPARISON_GT");
      const sum = single(threshold.aggregations);
      if (sum?.per_series_aligner !== "ALIGN_DELTA" || sum.cross_series_reducer !== "REDUCE_SUM" ||
        isSet(sum.group_by_fields)) refuse(address, "aggregations, not one ALIGN_DELTA and REDUCE_SUM of every series");
      for (const field of ["denominator_filter", "denominator_aggregations", "forecast_options", "trigger"]) {
        if (isSet(threshold[field])) refuse(address, `${field}, planned`);
      }
      if (threshold.filter !== filterOf(policy.filter)) refuse(address, "filter, not monitoring.json's");
      // P17.5: what Google's API refuses and a plan does not (research 7.3; decisions F4).
      // A duration or window unwritten, or not `<seconds>s`, is refused as such, and not held to a limit.
      const [duration, filter] = [seconds(threshold.duration), text(threshold.filter)];
      if (Number.isNaN(duration)) refuse(address, "duration, absent or not <seconds>s");
      else if (duration % 60 !== 0) refuse(address, "duration, not whole minutes");
      const window = seconds(sum?.alignment_period);
      if (Number.isNaN(window)) refuse(address, "alignment_period, absent or not <seconds>s");
      else if (!(window >= LIMITS.shortest && window <= LIMITS.longest)) {
        refuse(address, "alignment_period, not 60 s to 90,000 s");
      }
      if (isSet(threshold.evaluation_missing_data) && duration < LIMITS.missing) {
        refuse(address, "evaluation_missing_data, with a duration under 60 s");
      }
      if (filter.length > LIMITS.filter) refuse(address, "filter, over 2,048 characters");
      if (!NAMED.test(filter) || !RESOURCE.test(filter)) {
        refuse(address, "filter, not naming metric.type and resource.type");
      }
    }
    const close = seconds(strategy?.auto_close);
    if (isSet(strategy?.auto_close) && Number.isNaN(close)) refuse(address, "auto_close, not <seconds>s");
    else if (close < LIMITS.close) refuse(address, "auto_close, under 1,800 s");
    const sent = Array.isArray(values.notification_channels) ? values.notification_channels.length : channels;
    if (sent > LIMITS.channels) refuse(address, "more than 16 channels");
    // P17.6: the runbook's heading, named on its own line, is a heading of the runbooks' file.
    const heading = RUNBOOK.exec(text(doc?.content))?.[1];
    if (heading === undefined) refuse(address, "documentation, naming no runbook heading");
    else if (!runbooks.includes(heading)) refuse(address, `the runbook's heading, not in ${RUNBOOKS}`);
  }
  const workloads = object(object(object(plan).variables).workloads).value;
  if (typeof workloads !== "boolean") return;
  for (const address of listed.keys()) {
    const count = planned.filter((c) => base(text(c.address)) === address).length;
    if (count !== (workloads ? 1 : 0)) {
      refuse(address, `${count} planned with workloads ${workloads ? "on, not one" : "off, not none"}`);
    }
  }
}

/**
 * Every refusal for a plan and the provider's schema, by rule, each once; empty when the plan passes. The mode is
 * P12's, and since PT-10b3 P17's for the recipients' hosts alone: every other rule reads CI's plan and a real one
 * alike (ADR-0221 Decision 3; ADR-0223 Decision 8).
 */
export function checkPlan(plan: unknown, schema: unknown, lists: Lists = LISTS, mode: Mode = "ci"): Refusal[] {
  const all = [...p1(plan), ...p2(plan, lists), ...p3(plan), ...p4(plan), ...p5(plan), ...p6(plan),
    ...p7(plan, schema, lists), ...p8(plan), ...p9(plan, lists), ...p10(plan), ...p11(plan), ...p12(plan, mode),
    ...p13(plan), ...p14(plan), ...p15(plan), ...p16(plan), ...p17(plan, mode, lists)];
  const seen = new Set<string>();
  return all.filter((refusal) => {
    const key = `${refusal.rule} ${refusal.address}: ${refusal.problem}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

/** A JSON file's content, or nothing: Node.js's own message would quote a piece of it, and a value could be in it. */
function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

const invoked = process.argv[1];
if (invoked !== undefined && import.meta.url === pathToFileURL(invoked).href) {
  const args = process.argv.slice(2);
  const [first, second] = args;
  // Exactly the plan and the schema, then `--real` alone or nothing (ADR-0221 Decision 1); the field list takes none.
  const real = args.length === 3 && args[2] === REAL && first !== "--fields";
  if (first === undefined || second === undefined || [first, second].includes(REAL) || (args.length > 2 && !real)) {
    console.error("Usage: node infra/policy/check-plan.ts <plan.json> <schema.json> [--real] | --fields <schema.json>");
    process.exit(2);
  }
  const [plan, schema] = [first === "--fields" ? {} : readJson(first), readJson(second)];
  if (plan === undefined || schema === undefined) {
    console.error(`Refused: not a ${plan === undefined ? "plan" : "provider schema"}'s JSON`);
    process.exit(1);
  }
  if (first === "--fields") {
    console.log(JSON.stringify(fieldList(schema), null, 2));
    process.exit(0);
  }
  const refusals = checkPlan(plan, schema, LISTS, real ? "real" : "ci");
  for (const { rule, address, problem } of refusals) console.error(`Refused: ${rule} ${address}: ${problem}`);
  if (refusals.length > 0) process.exit(1);
  console.log(`Policies passed${real ? " on a real plan" : ""}: ${Object.keys(RULES).join(", ")}.`);
}
