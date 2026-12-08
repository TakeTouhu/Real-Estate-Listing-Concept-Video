import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { serverEnvSchema } from "@app/shared";
import { checkPlan, fieldList, LISTS, type Lists, RULES, TIME_LIKE } from "../../infra/policy/check-plan";
import iam from "../../infra/policy/iam.json";
import inputs from "../../infra/policy/inputs.json";
import jobList from "../../infra/policy/jobs.json";
import notTime from "../../infra/policy/not-time.json";
import secrets from "../../infra/policy/secrets.json";
import logging from "../../infra/policy/logging.json";
import monitoring from "../../infra/policy/monitoring.json";
import timeFields from "../../infra/policy/time-fields.json";
import webEnvList from "../../infra/policy/web-env.json";

/**
 * The infrastructure policy engine (PT-10a2, ADR-0214): the good plan passes, and each bad plan, the good one with
 * one change, is refused by its rule with the message the engine prints. A change that also adds a type the
 * allowlist does not hold is refused by P1 as well, and the list says so. Since PT-10a3 the engine also reads the
 * provider's schema, cut to the types the code plans in `schema-good.json`, for P7. Since PT-10a4 both fixtures hold
 * the network, the bucket and the registry, read from the offline plan and schema with their descriptions dropped;
 * since PT-10a5 also the secret containers, the accounts, the custom role, the bindings and the default accounts;
 * since PT-10a6 the Cloud SQL instance and its database; since PT-10a7 the log buckets, sinks, exclusions and view, the
 * audit configs and the instance's two pgaudit flags; since PT-10a10 the web service; since PT-10a11 the load
 * balancer; since PT-10a12 the migrate and ops jobs, and the images in the fake project's registry path; since
 * PT-10a12b the runner role, the runners' two bindings and the ops job's own record bucket and sink; since PT-11b4 the
 * tenth secret container, the database server's CA, and its three readers; since PT-11b5 that CA's volume and mount on
 * the web service and both jobs, written by hand as the offline plan writes the other blocks; since PT-11b6 the
 * instance's server CA mode, written and planned, by hand too; since PT-11b6b the private DNS zone and record, planned
 * by hand, their schema read from the provider's source at v8.12.0, not from an offline schema.
 */
const REPO = join(__dirname, "..", "..");
const ENGINE = "infra/policy/check-plan.ts";

type Expressions = Record<string, unknown>;
interface Declared {
  address: string;
  mode: string;
  type: string;
  provider_config_key: string;
  expressions: Expressions;
  provisioners?: { type: string }[];
  depends_on?: string[];
  count_expression?: unknown;
  for_each_expression?: unknown;
}
interface Change {
  address: string;
  mode: string;
  type: string;
  provider_name: string;
  change: { actions: string[]; after: Record<string, unknown> };
}
interface Plan {
  variables: Record<string, { value: unknown }>;
  resource_changes: Change[];
  configuration: {
    provider_config: Record<string, { full_name: string; expressions: Expressions }>;
    root_module: { resources: Declared[]; variables: Record<string, Record<string, unknown>>; module_calls?: object };
  };
}

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(__dirname, "fixtures", name), "utf8"));
const GOOD = fixture("plan-good.json") as Plan;
const SCHEMA = fixture("schema-good.json");
const PROVIDER = "registry.opentofu.org/hashicorp/google";
const REGION = { references: ["var.region"] };
const BUCKET = "google_storage_bucket.content";

/** The good plan with one change. */
function bad(change: (plan: Plan) => void): Plan {
  const plan = structuredClone(GOOD);
  change(plan);
  return plan;
}

/** Declares a managed resource and plans one instance of it, as `tofu show -json` writes them. */
function add(plan: Plan, type: string, expressions: Expressions, after: Record<string, unknown>): void {
  const address = `${type}.x`;
  plan.configuration.root_module.resources.push({ address, mode: "managed", type, provider_config_key: "google",
    expressions });
  plan.resource_changes.push({ address, mode: "managed", type, provider_name: PROVIDER,
    change: { actions: ["create"], after } });
}

/** Sets `key` as an own property, as JSON.parse does, even when it is `__proto__`. */
const own = (target: object, key: string, value: unknown): void =>
  void Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
const printed = (plan: unknown, schema = SCHEMA, lists = LISTS): string[] =>
  checkPlan(plan, schema, lists).map((r) => `${r.rule} ${r.address}: ${r.problem}`);
const notListed = (type: string): string => `P1 ${type}.x: ${type}, not on resource-types.json`;
/** Each of the ten secret containers' planned address (PT-10a5; the tenth since PT-11b4). */
const SECRETS = secrets.containers.map((id) => `google_secret_manager_secret.this["${id}"]`);
const replicasOutside = SECRETS.map((s) =>
  `P13 ${s}: replication.user_managed.replicas.location, planned outside the region`);
/** The instance planned outside the region, refused by P13 and P15 (PT-10a6). */
const instanceOutside = ["P13 google_sql_database_instance.main: region, planned outside the region",
  "P13 google_sql_database_instance.main: settings.backup_configuration.location, planned outside the region",
  "P15 google_sql_database_instance.main: region, not planned as the region",
  "P15 google_sql_database_instance.main: backup location, not planned as the region"];
/** The two log buckets planned outside the region, refused by P13 and P16 (PT-10a7). */
const LOG_BUCKETS = ["app_logs", "records"].map((name) => `google_logging_project_bucket_config.${name}`);
/** The ops job's own record bucket (PT-10a12b), refused by P16 outside the region like the other two. */
const OPS_RECORDS = "google_logging_project_bucket_config.ops_records";
const logsOutside = [...LOG_BUCKETS.map((b) => `P13 ${b}: location, planned outside the region`),
  ...[...LOG_BUCKETS, OPS_RECORDS].map((b) => `P16 ${b}: location, not planned as the region`)];
/** With no region, no sink's destination or view's bucket is planned as its bucket's (PT-10a7 review). */
const logsUnplaced = [...[...LOG_BUCKETS, OPS_RECORDS].map((b) =>
  `P16 ${b.replace("bucket_config", "sink")}: destination, not ${b}`),
`P16 google_logging_log_view.ops: bucket, not ${OPS_RECORDS}`];
/** Our ClamAV image's files and the owner's settings in them, PT-10 Q8 (PT-10a8, ADR-0218 Decision 4). */
const [CONF, IMAGE] = ["infra/clamav/clamd.conf", "infra/clamav/Dockerfile"];
const CLAMAV_OWNED: [string, string, string, unknown][] = [
  [CONF, "ReadTimeout", "V31", 120], [CONF, "CommandReadTimeout", "V31", 30], [CONF, "SendBufTimeout", "V31", 500],
  [CONF, "IdleTimeout", "V31", 30], [CONF, "MaxScanTime", "V31", 120000], [CONF, "SelfCheck", "V31", 600],
  [IMAGE, "CLAMD_STARTUP_TIMEOUT", "V31", 180], [IMAGE, "CLAMAV_NO_FRESHCLAMD", "V32", "true"],
];
const noAccount = (type: string): string => `P6 ${type}.x: a Cloud Run resource without service_account`;
/** The web service (PT-10a10): its address, its planned instance, its account, and P1's refusals of a second one. */
const WEB = "google_cloud_run_v2_service.web";
const WEB0 = `${WEB}[0]`;
const WEB_ACCOUNT = "vtv-web-run@offline-google-ci.iam.gserviceaccount.com";
/** The fixture's own registry path (PT-10a12, P11): the fake project's, with a digest of zeros. */
const REGISTRY = "zz-offline1-docker.pkg.dev/offline-google-ci/vtv-images";
const FAKE_IMAGE = `${REGISTRY}/web@sha256:${"0".repeat(64)}`;
const SECOND = ["P1 google_cloud_run_v2_service: 2 planned with workloads on, not exactly one",
  `P1 google_cloud_run_v2_service.x: a Cloud Run service other than ${WEB}`];
const unknownSecret = "P2 google_secret_manager_secret.x: a secret container not known when planned";
/** The load balancer (PT-10a11): its resources in P4's order, and what a plan of another domain or region gets. */
const [NEG, BACKEND, MAP, REDIRECT, TLS, CERT, HTTPS, HTTP, ADDRESS, RULE_443, RULE_80] = [
  "google_compute_region_network_endpoint_group.web", "google_compute_backend_service.web",
  "google_compute_url_map.web", "google_compute_url_map.redirect", "google_compute_ssl_policy.web",
  "google_compute_managed_ssl_certificate.web", "google_compute_target_https_proxy.web",
  "google_compute_target_http_proxy.redirect", "google_compute_global_address.web",
  "google_compute_global_forwarding_rule.https", "google_compute_global_forwarding_rule.http"] as const;
const ENTRANCE: string[] = [NEG, BACKEND, MAP, REDIRECT, TLS, CERT, HTTPS, HTTP, ADDRESS, RULE_443, RULE_80];
const CERT_UNNAMED = `P4 ${CERT}: managed.domains, not var.domain alone`;
const NEG_OUTSIDE = `P13 ${NEG}[0]: region, planned outside the region`;
/**
 * The jobs (PT-10a12; the check job since PT-11a7, ADR-0230): their addresses, their planned instances outside the
 * region, in the plan's order, and their time fields, written in the configuration's order and planned in the plan's.
 */
const [MIGRATE, OPS, CHECKS] = ["google_cloud_run_v2_job.migrate", "google_cloud_run_v2_job.ops",
  "google_cloud_run_v2_job.checks"] as const;
const JOBS_OUTSIDE = [CHECKS, MIGRATE, OPS].map((job) => `P13 ${job}[0]: location, planned outside the region`);
const NO_REPOSITORY = "P11 google_artifact_registry_repository.images: no one repository, project and region planned";
/** The runners' two bindings (PT-10a12b), and what P6 and P13 print of them with no region planned. */
const [RUNS, VIEWS] = ["google_cloud_run_v2_job_iam_member.ops_runners", "google_project_iam_member.ops_view"];
/** The alert channels, one per recipient with workloads on (PT-10b3, ADR-0223 Decision 8). */
const ALERT = "google_monitoring_notification_channel.alert";
const ALERTS_OFF = `P17 ${ALERT}: 2 planned with workloads off, not none`;
const CHANNEL_TYPE = "google_monitoring_notification_channel";
/** The six counters, M1 to M6, each planned once with workloads on and none off (PT-10b4, P17.2). */
const COUNTERS = Object.keys(monitoring.metrics);
const COUNTERS_OFF = COUNTERS.map((address) => `P17 ${address}: 1 planned with workloads off, not none`);
/** A channel of no shape at another address, `.x`: P17's refusals, with workloads on (PT-10b3). */
const CHANNEL_ELSEWHERE = [`a channel other than ${ALERT}`,
  "count, not from var.workloads and var.alert_recipients alone", "type, not written as email",
  "labels, not from var.alert_recipients and count.index alone", "type, not planned as email",
  "labels, not email_address alone", "display_name, not as monitoring.json lists it",
  "description, not as monitoring.json lists it"].map((problem) => `P17 ${CHANNEL_TYPE}.x: ${problem}`);
const runnersUnplaced = [`P6 ${RUNS}[0]: not on google_cloud_run_v2_job.ops`,
  `P6 ${VIEWS}[0]: roles/logging.viewAccessor, not conditioned to google_logging_log_view.ops alone`];
const RUNNERS_OUTSIDE = [`P13 ${RUNS}[0]: location, planned outside the region`,
  `P13 ${OPS_RECORDS}: location, planned outside the region`];
const jobsUnlisted = (how: string, key: string): string[] =>
  (how === "planned" ? [CHECKS, MIGRATE, OPS] : [MIGRATE, OPS, CHECKS]).flatMap((job) =>
  ["template.template.max_retries", "template.template.timeout"]
    .map((field) => `P7 ${job}${key}: ${field}, a time field ${how}, not listed`));
/** The load balancer's time fields, unlisted, in the configuration's or the plan's order (PT-10a11). */
const lbUnlisted = (how: string, key: string): string[] => [
  `${BACKEND}${key}: connection_draining_timeout_sec`, ...(how === "planned" ? [`${BACKEND}${key}: timeout_sec`] : []),
  `${HTTP}${key}: http_keep_alive_timeout_sec`, `${HTTPS}${key}: http_keep_alive_timeout_sec`,
].map((field) => `P7 ${field}, a time field ${how}, not listed`);
/** The instance's fields the owner's answers to PT-10 Q3 write (PT-10a6, ADR-0216 Decision 4), in the list's order. */
const SQL_LISTED = ["backup_configuration.backup_retention_settings.retained_backups",
  "backup_configuration.backup_retention_settings.retention_unit", "backup_configuration.enabled",
  "backup_configuration.point_in_time_recovery_enabled", "backup_configuration.start_time",
  "backup_configuration.transaction_log_retention_days", "database_flags.value", "final_backup_config.enabled",
  "final_backup_config.retention_days", "maintenance_window.day", "maintenance_window.hour",
  "maintenance_window.update_track", "retain_backups_on_delete"].map((path) => `settings.${path}`);
/** The owner's answers to PT-10 Q3 on the list (PT-10a6, ADR-0216 Decision 4): id, field, kind and value. */
const BACKUP = "settings.backup_configuration";
const Q3: [string, string, string, unknown][] = [
  ["V16", `${BACKUP}.enabled`, "value", true],
  ["V17", `${BACKUP}.start_time`, "value", "18:00"],
  ["V18", `${BACKUP}.backup_retention_settings.retained_backups`, "value", 7],
  ["V18", `${BACKUP}.backup_retention_settings.retention_unit`, "value", "COUNT"],
  ["V19", `${BACKUP}.point_in_time_recovery_enabled`, "value", true],
  ["V19", `${BACKUP}.transaction_log_retention_days`, "value", 7],
  ["V20", "settings.final_backup_config.enabled", "value", true],
  ["V20", "settings.final_backup_config.retention_days", "value", 30],
  ["V20b", "settings.retain_backups_on_delete", "value", true],
  ["V21", "settings.maintenance_window.day", "value", 7],
  ["V21", "settings.maintenance_window.hour", "value", 18],
  ["V21", "settings.maintenance_window.update_track", "value", "stable"],
  ["V21b", "settings.deny_maintenance_period.start_date", "absent", undefined],
];
/** The database flags on the list (ADR-0216 Decision 4, ADR-0217 Decisions 4 and 8): id, name, kind and value. */
const FLAGS: [string, string, string, unknown][] = [
  ["V22", "statement_timeout", "absent", undefined],
  ["V22", "lock_timeout", "absent", undefined],
  ["V22", "idle_in_transaction_session_timeout", "absent", undefined],
  ["V29c", "cloudsql.enable_pgaudit", "value", "on"],
  ["V29c", "pgaudit.log", "value", "none"],
];
/** The probes on the list (PT-10a10, ADR-0219 Decision 5): id, field, container, kind and value. */
const [STARTUP, LIVENESS] = ["template.containers.startup_probe", "template.containers.liveness_probe"];
const Q6: [string, string, string, string, unknown][] = [
  ["V3", `${STARTUP}.initial_delay_seconds`, "web", "value", 0],
  ["V3", `${STARTUP}.timeout_seconds`, "web", "value", 1],
  ["V3", `${STARTUP}.period_seconds`, "web", "value", 5], ["V3", `${STARTUP}.failure_threshold`, "web", "value", 12],
  ["V5", `${STARTUP}.initial_delay_seconds`, "clamav", "value", 0],
  ["V5", `${STARTUP}.timeout_seconds`, "clamav", "value", 1], ["V5", `${STARTUP}.period_seconds`, "clamav", "value", 5],
  ["V5", `${STARTUP}.failure_threshold`, "clamav", "value", 36],
  ["V4", `${LIVENESS}.period_seconds`, "web", "absent", undefined],
  ["V6", `${LIVENESS}.period_seconds`, "clamav", "absent", undefined],
];
/** The one Cloud SQL instance (PT-10a6): its written expressions, or its planned values. */
const INSTANCE = "google_sql_database_instance.main";
function instance(plan: Plan, part: "configuration" | "plan"): Record<string, unknown> {
  if (part === "plan") return plan.resource_changes.find((c) => c.address === INSTANCE)?.change.after ?? {};
  return plan.configuration.root_module.resources.find((r) => r.address === INSTANCE)?.expressions ?? {};
}

describe("the infrastructure policy engine", () => {
  it("has the rules of PT-10a2 to PT-10b3 and passes the good plan", () => {
    expect(Object.keys(RULES)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8", "P9", "P10", "P11", "P12",
      "P13", "P14", "P15", "P16", "P17"]);
    expect(printed(GOOD)).toEqual([]);
  });

  const service = (plan: Plan, name: string): Change | undefined =>
    plan.resource_changes.find((c) => c.address === `google_project_service.this["${name}"]`);
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a scheduler job", (p) => add(p, "google_cloud_scheduler_job", { region: REGION }, { region: "zz-offline1" }),
      ["P1 google_cloud_scheduler_job.x: google_cloud_scheduler_job, a scheduler, trigger or event type"]],
    ["a worker pool", (p) => add(p, "google_cloud_run_v2_worker_pool", { location: REGION }, {}),
      ["P1 google_cloud_run_v2_worker_pool.x: google_cloud_run_v2_worker_pool, a scheduler, trigger or event type"]],
    ["a type not listed", (p) => add(p, "google_compute_instance", { zone: REGION }, {}),
      [notListed("google_compute_instance")]],
    ["a job with an execution token", (p) => add(p, "google_cloud_run_v2_job", { location: REGION,
      start_execution_token: { constant_value: "x" } }, { start_execution_token: "x" }),
    ["P1 google_cloud_run_v2_job.x: start_execution_token, which starts or triggers work",
      "P1 google_cloud_run_v2_job.x: a Cloud Run job not on jobs.json", noAccount("google_cloud_run_v2_job")]],
    ["an execution token written, not known when planned", (p) => add(p, "google_cloud_run_v2_job",
      { location: REGION, run_execution_token: { references: ["var.domain"] } }, { location: "zz-offline1" }),
    ["P1 google_cloud_run_v2_job.x: run_execution_token, which starts or triggers work",
      "P1 google_cloud_run_v2_job.x: a Cloud Run job not on jobs.json", noAccount("google_cloud_run_v2_job")]],
    ...["start_execution_token", "run_execution_token"].map((field): [string, (plan: Plan) => void, string[]] =>
      [`the ops job with ${field} (PT-10a12)`, (p) => {
        const written = p.configuration.root_module.resources.find((r) => r.address === OPS);
        if (written !== undefined) written.expressions[field] = { constant_value: "x" };
        Object.assign(p.resource_changes.find((c) => c.address === `${OPS}[0]`)?.change.after ?? {}, { [field]: "x" });
      }, [OPS, `${OPS}[0]`].map((address) => `P1 ${address}: ${field}, which starts or triggers work`)]),
    ["a secret with rotation", (p) => add(p, "google_secret_manager_secret", {}, { rotation: [{}] }),
      ["P1 google_secret_manager_secret.x: rotation, which starts or triggers work", unknownSecret]],
    ["a provisioner", (p) => {
      const [declared] = p.configuration.root_module.resources;
      if (declared !== undefined) declared.provisioners = [{ type: "local-exec" }];
    }, ["P1 google_project_service.this: a provisioner"]],
    ["a module", (p) => (p.configuration.root_module.module_calls = { x: {} }), ["P1 module.x: a module"]],
    ["an http data source", (p) => {
      p.configuration.provider_config.http = { full_name: "registry.opentofu.org/hashicorp/http", expressions: {} };
      p.configuration.root_module.resources.push({ address: "data.http.x", mode: "data", type: "http",
        provider_config_key: "http", expressions: {} });
    }, [`P1 provider.http: the provider registry.opentofu.org/hashicorp/http, not ${PROVIDER}`,
      "P1 data.http.x: data.http, not on resource-types.json"]],
    ["another provider's instance", (p) => {
      const run = service(p, "run.googleapis.com");
      if (run !== undefined) run.provider_name = "registry.opentofu.org/hashicorp/google-beta";
    }, ["P1 google_project_service.this[\"run.googleapis.com\"]: the provider " +
      `registry.opentofu.org/hashicorp/google-beta, not ${PROVIDER}`]],
    ["the scheduler API enabled", (p) => {
      p.resource_changes.push({ ...structuredClone(p.resource_changes[0] as Change),
        address: 'google_project_service.this["cloudscheduler.googleapis.com"]',
        change: { actions: ["create"], after: { service: "cloudscheduler.googleapis.com", disable_on_destroy: false } },
      });
    }, ["P1 google_project_service.this[\"cloudscheduler.googleapis.com\"]: the API cloudscheduler.googleapis.com, " +
      "not on apis.json"]],
    ["an API not named as a Google API, its name not printed", (p) => {
      p.resource_changes.push({ ...structuredClone(p.resource_changes[0] as Change),
        address: "google_project_service.y",
        change: { actions: ["create"], after: { service: "user:runner@example.com", disable_on_destroy: false } } });
    }, ["P1 google_project_service.y: an API, not on apis.json"]],
    ["a listed API not enabled", (p) => {
      p.resource_changes = p.resource_changes.filter((c) => c !== service(p, "run.googleapis.com"));
    }, ["P1 google_project_service: the API run.googleapis.com, on apis.json but not enabled"]],
    ["an API not known when planned", (p) => {
      const run = service(p, "run.googleapis.com");
      if (run !== undefined) run.change.after = { disable_on_destroy: false };
    }, ["P1 google_project_service.this[\"run.googleapis.com\"]: an API not known when planned",
      "P1 google_project_service: the API run.googleapis.com, on apis.json but not enabled"]],
    ["an API planned for destruction, with no planned values", (p) => {
      const run = service(p, "run.googleapis.com");
      if (run !== undefined) run.change = { actions: ["delete"], after: null as unknown as Record<string, unknown> };
    }, ["P1 google_project_service.this[\"run.googleapis.com\"]: an API with no planned values, such as one destroyed",
      "P1 google_project_service: the API run.googleapis.com, on apis.json but not enabled"]],
    ...[true, null].map((value): [string, (plan: Plan) => void, string[]] => [`an API turned off on destroy (${value})`,
      (p) => Object.assign(service(p, "run.googleapis.com")?.change.after ?? {}, { disable_on_destroy: value }),
      ["P1 google_project_service.this[\"run.googleapis.com\"]: disable_on_destroy, not false"]]),
  ])("P1 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  const variables = (p: Plan): Plan["configuration"]["root_module"]["variables"] =>
    p.configuration.root_module.variables;
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["an input with a default", (p) => (variables(p).project_id = { type: "string", default: "offline-google-ci" }),
      ["P12 var.project_id: a default"]],
    ["an input with a default, marked required", (p) => (variables(p).project_id = { type: "string",
      default: "offline-google-ci", required: true }), ["P12 var.project_id: a default"]],
    ["an input not required, with no default", (p) => (variables(p).project_id = { type: "string", required: false }),
      ["P12 var.project_id: a default"]],
    ["a fixture domain not under example.com", (p) => (p.variables.domain = { value: "app.example.org" }),
      [CERT_UNNAMED, "P12 var.domain: not the fixture's fixed fake value"]],
    ["a second runner", (p) => (p.variables.ops_runners = { value: ["user:runner@example.com", "user:b@example.com"] }),
      [`P6 ${RUNS}: 1 planned with workloads on, not one per runner`,
        `P6 ${VIEWS}: 1 planned with workloads on, not one per runner`,
        "P12 var.ops_runners: not the fixture's fixed fake value"]],
    ["an input not listed", (p) => {
      variables(p).worker_image = { type: "string", required: true };
      p.variables.worker_image = { value: "x" };
    }, ["P12 var.worker_image: an input not on inputs.json"]],
    ["a listed input not declared", (p) => {
      delete variables(p).environment;
      delete p.variables.environment;
    }, ["P12 var.environment: an input on inputs.json, not declared"]],
  ])("P12 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it.each(["__proto__", "constructor", "toString"])("P12 refuses an input named %s, read as its own key", (name) => {
    const plan = bad((p) => {
      own(variables(p), name, { type: ["map", "string"], required: true });
      own(p.variables, name, { value: {} });
    });
    expect(printed(plan)).toEqual([`P12 var.${name}: an input not on inputs.json`]);
  });

  const google = (p: Plan): Expressions => p.configuration.provider_config.google?.expressions ?? {};
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the provider's region written as a name", (p) => (google(p).region = { constant_value: "asia-northeast1" }),
      ["P13 provider.google: region, not var.region"]],
    ["the provider with no region", (p) => delete google(p).region, ["P13 provider.google: region, not var.region"]],
    ["an alias of the provider in another region", (p) => (p.configuration.provider_config["google.us"] = {
      full_name: PROVIDER, expressions: { region: { constant_value: "us-central1" } } }),
    ["P13 provider.google.us: region, not var.region"]],
    ["no planned region", (p) => delete p.variables.region,
      [`P5 ${BUCKET}: location, not planned as the region`, ...runnersUnplaced, NO_REPOSITORY,
        "P12 var.region: not the fixture's fixed fake value",
        "P13 var.region: no planned region",
        "P13 google_artifact_registry_repository.images: location, planned outside the region",
        "P13 google_compute_subnetwork.run: region, planned outside the region",
        `P13 ${BUCKET}: location, planned outside the region`, ...replicasOutside, ...instanceOutside.slice(0, 2),
        ...logsOutside.slice(0, 2), `P13 ${WEB0}: location, planned outside the region`, NEG_OUTSIDE,
        ...JOBS_OUTSIDE, ...RUNNERS_OUTSIDE, ...instanceOutside.slice(2), ...logsOutside.slice(2), ...logsUnplaced]],
    ["the bucket in US", (p) => {
      const declared = p.configuration.root_module.resources.find((r) => r.address === BUCKET);
      if (declared !== undefined) declared.expressions.location = { constant_value: "US" };
      Object.assign(p.resource_changes.find((c) => c.address === BUCKET)?.change.after ?? {}, { location: "US" });
    }, [`P5 ${BUCKET}: location, not planned as the region`, `P13 ${BUCKET}: location, not var.region`,
      `P13 ${BUCKET}: location, planned outside the region`]],
    ["a secret replicated automatically", (p) => add(p, "google_secret_manager_secret",
      { replication: [{ auto: [{}] }] }, { replication: [{ auto: [{}], user_managed: [] }] }),
    [unknownSecret, "P13 google_secret_manager_secret.x: replication.auto, replicated outside the region"]],
    ["a replica's location from a local", (p) => add(p, "google_secret_manager_secret",
      { replication: [{ user_managed: [{ replicas: [{ location: { references: ["local.region"] } }] }] }] }, {}),
    [unknownSecret, "P13 google_secret_manager_secret.x: replication.user_managed.replicas.location, not var.region"]],
  ])("P13 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("P13 compares a planned location without case, as the provider upper-cases a bucket's", () => {
    expect(GOOD.resource_changes.find((c) => c.address === BUCKET)?.change.after.location).toBe("ZZ-OFFLINE1");
    expect(printed(GOOD)).toEqual([]);
  });

  it("P13 leaves a null planned location, one left to Google's default, to the milestone writing it", () => {
    // A type not listed, since Cloud SQL's instance (PT-10a6) and the log buckets (PT-10a7) are listed and checked.
    const plan = bad((p) => add(p, "google_bigquery_dataset", {}, { location: null }));
    expect(printed(plan)).toEqual([notListed("google_bigquery_dataset")]);
  });

  it("fails closed on a file that is no plan", () => {
    expect(checkPlan({}, {}).map((r) => r.rule)).toEqual(expect.arrayContaining(["P1", "P5", "P7", "P12", "P13",
      "P15", "P16"]));
  });
});

/**
 * P7 (PT-10a3): the owner's list, tried on the APIs' `deletion_policy` classified as a time field and listed as V90,
 * cited in a record the test gives, beside the repository's own list and classification (PT-10a4).
 */
describe("P7, the owner's list", () => {
  const RECORD = "# ADR-9999\nThe owner answered on 2026-12-02:\n- V90 `deletion_policy`: **ABANDON**.\n";
  const ENTRY = { id: "V90", address: "google_project_service.this", path: "deletion_policy", kind: "value",
    value: "ABANDON", decision: "docs/decisions/9999-test.md:2-3" };
  const REAL = LISTS.approved as object[];
  const owner = (approved: object[] = [ENTRY], record = RECORD): Lists => ({ ...LISTS, approved: [...REAL, ...approved],
    time: { ...timeFields, google_project_service: ["deletion_policy"] },
    notTime: { ...notTime, google_project_service: { disable_on_destroy: "Not a time" } },
    cite: (file) => (file === "docs/decisions/9999-test.md" ? record : LISTS.cite(file)) });
  const isApi = (change: Change): boolean => change.type === "google_project_service";
  /** The good plan with `deletion_policy` written as `written` (unless undefined) and planned as `planned`. */
  const policy = (written: unknown, planned: unknown): Plan => bad((p) => {
    const [declared] = p.configuration.root_module.resources;
    if (declared !== undefined && written !== undefined) declared.expressions.deletion_policy = written;
    for (const change of p.resource_changes.filter(isApi)) change.change.after.deletion_policy = planned;
  });
  const each = (problem: string): string[] =>
    GOOD.resource_changes.filter(isApi).map((c) => `P7 ${c.address}: ${problem}`);
  const LISTED = policy({ constant_value: "ABANDON" }, "ABANDON");
  /** `plan` with `deletion_policy` planned unknown, as `after_unknown` marks a value known only after apply. */
  const unknown = (plan: Plan): Plan => {
    const copy = structuredClone(plan);
    for (const change of copy.resource_changes.filter(isApi)) {
      Object.assign(change.change, { after_unknown: { deletion_policy: true } });
    }
    return copy;
  };
  const UNPLANNED = "deletion_policy, not planned as listed";
  const BUCKET_LISTED = ["soft_delete_policy.retention_duration_seconds", "versioning.enabled"];
  /** The web service's listed time fields (PT-10a10), in time-fields.json's order. */
  const WEB_LISTED = [...["failure_threshold", "initial_delay_seconds", "period_seconds", "timeout_seconds"]
    .map((f) => `template.containers.startup_probe.${f}`), "template.timeout"];
  const unlisted = (address: string, paths: string[], how: string): string[] =>
    paths.map((path) => `P7 ${address}: ${path}, a time field ${how}, not listed`);
  const { value: _, ...ABSENT } = ENTRY;
  /** Each log bucket's two listed fields, unlisted (PT-10a7). */
  const logs = (how: string): string[] => LOG_BUCKETS.flatMap((b) => unlisted(b, ["locked", "retention_days"], how));

  it("passes a time field written and planned as its entry, cited in the owner's answer", () => {
    expect(printed(LISTED, SCHEMA, owner())).toEqual([]);
  });

  it.each<[string, Plan, Lists, string[]]>([
    ["a value that differs from its entry", policy({ constant_value: "DELETE" }, "DELETE"), owner(),
      ["P7 V90: deletion_policy, not written as the listed constant", ...each(UNPLANNED)]],
    ["a value from an input", policy({ references: ["var.environment"] }, "ABANDON"), owner(),
      ["P7 V90: deletion_policy, not written as the listed constant"]],
    ["a time field written with no entry", LISTED, owner([]), ["P7 google_project_service.this: deletion_policy, " +
      "a time field written, not listed", ...each("deletion_policy, a time field planned, not listed")]],
    ["a time field Google plans by default, with no entry", policy(undefined, "DELETE"), owner([]),
      each("deletion_policy, a time field planned, not listed")],
    ["a listed field left to Google's default", policy(undefined, "DELETE"), owner(),
      ["P7 V90: deletion_policy, left to Google's default, not written", ...each(UNPLANNED)]],
    ["an absent field written", LISTED, owner([{ ...ABSENT, kind: "absent", google: "Deleted on destroy" }],
      RECORD.replace("**ABANDON**", "absent")), ["P7 V90: deletion_policy, written, but listed absent"]],
    ["a stale entry's address", GOOD, owner([{ ...ENTRY, address: "google_project_service.gone" }]),
      ["P7 V90: google_project_service.gone, not in the plan"]],
    ["a stale entry's field", GOOD, owner([{ ...ENTRY, path: "disable_on_destroy" }]),
      ["P7 V90: disable_on_destroy, not a time field of google_project_service"]],
    ["a timeouts block written", bad((p) => Object.assign(p.configuration.root_module.resources[0]?.expressions ?? {},
      { timeouts: {} })), LISTS, ["P7 google_project_service.this: a timeouts block, OpenTofu's own wait"]],
    ["a timeouts block planned", bad((p) => Object.assign(p.resource_changes[0]?.change.after ?? {},
      { timeouts: { create: "30m" } })), LISTS,
    [`P7 ${GOOD.resource_changes[0]?.address ?? ""}: a timeouts block, OpenTofu's own wait`]],
    ["an unclassified time-like field", GOOD, { ...LISTS, notTime: { ...notTime, google_project_service: {} } },
      ["P7 google_project_service: deletion_policy, a time-like field not classified",
        "P7 google_project_service: disable_on_destroy, a time-like field not classified"]],
    ["a field in not-time.json the lint does not flag", GOOD, { ...owner([]), notTime: { ...notTime,
      google_project_service: { disable_on_destroy: "Not a time", service: "Not a time" } } },
    ["P7 google_project_service: service, in not-time.json, not flagged as time-like"]],
    ["a fixed field written", LISTED, owner([{ ...ENTRY, kind: "fixed" }]),
      ["P7 V90: deletion_policy, written, but listed fixed"]],
    ["a time field planned unknown, with no entry", unknown(GOOD), owner([]),
      each("deletion_policy, a time field planned, not listed")],
    ["a listed field planned unknown", unknown(LISTED), owner(), each(UNPLANNED)],
    ["a field classified twice", GOOD, { ...owner([]), notTime: { ...notTime, google_project_service:
      { deletion_policy: "Not a time", disable_on_destroy: "Not a time" } } },
    ["P7 google_project_service: deletion_policy, classified twice"]],
    ["a classified field the field list lacks", GOOD, { ...owner([]), time: { ...timeFields, google_project_service:
      ["deletion_policy", "retention_days"] } },
    ["P7 google_project_service: retention_days, classified, not in schema-fields.json"]],
    ["a field in not-time.json with no reason", GOOD, { ...owner([]), notTime: { ...notTime, google_project_service:
      { disable_on_destroy: "" } } },
    ["P7 google_project_service: disable_on_destroy, in not-time.json with no reason"]],
    ["a type classified, not on resource-types.json", GOOD, { ...owner([]), time: { ...timeFields,
      google_project_service: ["deletion_policy"], google_cloud_scheduler_job: [] } },
    ["P7 google_cloud_scheduler_job: listed or classified, not on resource-types.json"]],
    ["an owner's list that is no list", GOOD, { ...owner(), approved: {} },
      // Written fields are read in the configuration's order, planned ones in the plan's.
      ["P7 approved-values.json: not a list", ...CLAMAV_OWNED.map(([file, key]) =>
        `P7 ${file}: ${key}, an owner's setting written, not listed`),
        "P7 env:web/KEEP_ALIVE_TIMEOUT: an owner's setting written, not listed",
        ...unlisted(BUCKET, BUCKET_LISTED, "written"), ...unlisted(INSTANCE, SQL_LISTED, "written"),
        ...logs("written"), ...unlisted(WEB, WEB_LISTED, "written"), ...lbUnlisted("written", ""),
        ...jobsUnlisted("written", ""), ...unlisted(OPS_RECORDS, ["locked", "retention_days"], "written"),
        ...unlisted(BUCKET, BUCKET_LISTED, "planned"),
        ...SECRETS.map((s) => `P7 ${s}: expire_time, a time field planned, not listed`),
        ...unlisted(INSTANCE, SQL_LISTED, "planned"), ...logs("planned"), ...unlisted(WEB0, WEB_LISTED, "planned"),
        ...lbUnlisted("planned", "[0]"), ...jobsUnlisted("planned", "[0]"),
        ...unlisted(OPS_RECORDS, ["locked", "retention_days"], "planned")]],
    ["OpenTofu's wait classified", GOOD, { ...owner([]), time: { ...timeFields, google_project_service:
      ["deletion_policy", "timeouts.create"] } },
    ["P7 google_project_service: timeouts.create, OpenTofu's own wait, classified"]],
  ])("refuses %s", (_, plan, lists, refusals) => {
    expect(printed(plan, SCHEMA, lists)).toEqual(refusals);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["a citation outside the decision records", { decision: "docs/decisions/TODO.md:2" },
      "a decision not cited as docs/decisions/<record>.md:<line>[-<line>]"],
    ["a citation of a whole record", { decision: "docs/decisions/9999-test.md:1-11" },
      "a decision citing more than 10 lines"],
    ["a citation past the record's end", { decision: "docs/decisions/9999-test.md:9" },
      "a decision citing lines its record does not have"],
    ["a record that does not exist", { decision: "docs/decisions/9998-test.md:1" },
      "a decision citing lines its record does not have"],
    ["lines without the value", { value: "DELETE" }, "a decision whose lines do not hold its id and value"],
    ["lines without the id", { id: "V9" }, "a decision whose lines do not hold its id and value"],
    ["a kind no list has", { kind: "proposed" }, "a kind other than value, absent or fixed"],
    ["a key no kind has", { note: "x" }, "not exactly the keys of an entry of kind value"],
    ["another file's address", { address: "file:infra/clamav/other.conf" },
      "an address other than a resource's or data source's in the root, a listed file's or environment setting's"],
    ["another container's env address (PT-10a10)", { address: "env:clamav/KEEP_ALIVE_TIMEOUT" },
      "an address other than a resource's or data source's in the root, a listed file's or environment setting's"],
    ["another env name's address (PT-10a10)", { address: "env:web/LOG_LEVEL" },
      "an address other than a resource's or data source's in the root, a listed file's or environment setting's"],
    ["an empty value", { value: "" }, "a value other than a string, a number or true or false"],
    ["a path no schema field has", { path: "Deletion-Policy" }, "a path other than a schema field's"],
    ["a value only in its id", { value: 90 }, "a decision whose lines do not hold its id and value"],
    ["a value only in a date", { value: 12 }, "a decision whose lines do not hold its id and value"],
  ])("refuses an entry with %s", (_, change, problem) => {
    const entry = { ...ENTRY, ...change };
    expect(printed(GOOD, SCHEMA, owner([entry]))).toEqual([`P7 ${entry.id}: ${problem}`]);
  });

  it("lets one id name several fields, each listed once, and refuses an absent entry naming no behaviour", () => {
    const record = `${RECORD}- V90 \`disable_on_destroy\`: **false**.\n`;
    const both = (approved: object[]): Lists => ({ ...owner(approved, record),
      notTime: { ...notTime, google_project_service: {} },
      time: { ...timeFields, google_project_service: ["deletion_policy", "disable_on_destroy"] } });
    const second = { ...ENTRY, path: "disable_on_destroy", value: false, decision: "docs/decisions/9999-test.md:2-4" };
    expect(printed(LISTED, SCHEMA, both([ENTRY, second]))).toEqual([]);
    expect(printed(LISTED, SCHEMA, both([ENTRY, second, ENTRY]))).toEqual(["P7 V90: a field listed twice"]);
    const absent = { ...ABSENT, kind: "absent", google: "" };
    expect(printed(GOOD, SCHEMA, owner([absent], RECORD.replace("**ABANDON**", "absent"))))
      .toEqual(["P7 V90: an absent entry not naming Google's behaviour"]);
  });

  it("refuses a citation of a CTO proposal", () => {
    const lists = owner([ENTRY], RECORD.replace("The owner answered", "CTO proposal, needs the owner's yes"));
    expect(printed(GOOD, SCHEMA, lists)).toEqual(["P7 V90: a decision citing a proposal, not the owner's answer"]);
  });

  it("refuses a provider schema field the generated list does not hold, and one it lost", () => {
    const schema = structuredClone(SCHEMA) as { provider_schemas: Record<string, { resource_schemas: Record<string,
      { block: { attributes: Record<string, unknown> } }> }> };
    const block = schema.provider_schemas[PROVIDER]?.resource_schemas.google_project_service?.block;
    if (block !== undefined) block.attributes = { ...block.attributes, retention_days: { type: "number" } };
    delete block?.attributes.id;
    expect(printed(GOOD, schema)).toEqual(["P7 google_project_service: retention_days, not in schema-fields.json",
      "P7 google_project_service: id, not in the provider's schema"]);
  });

  it("holds schema-fields.json as the schema's fields, generated", () => {
    expect(fieldList(SCHEMA)).toEqual(LISTS.fields);
  });

  it("flags each name the plan and the security review gave as maybe a time, and no plain field", () => {
    const names = ["timeout", "timeout_sec", "seconds", "max_retries", "retention", "ttl", "expire_time", "window",
      "start_time", "interval", "period", "keep_alive", "ejection", "threshold", "delay", "update_track",
      "lifecycle_rule", "soft_delete", "versioning", "cleanup", "backup", "maintenance", "retained_backups",
      "max_stream_duration", "lifecycle_rule.condition.age", "deadline", "days", "hours", "minutes", "rotation",
      "backoff", "attempts", "drain", "freshness", "deletion_protection", "force_destroy",
      "cdn_policy.serve_while_stale", "locked", "expire_date"];
    expect(names.filter((name) => !TIME_LIKE.test(name))).toEqual([]);
    const plain = ["service", "project", "id", "disable_dependent_services", "image", "storage_class", "usage",
      "secret", "message", "section", "agent"];
    expect(plain.filter((name) => TIME_LIKE.test(name))).toEqual([]);
  });
});

/**
 * P5 (PT-10a4, ADR-0215): the one bucket is private, in the region and never destroyed by an apply, and no resource
 * names a public member. Each case is the good plan with the bucket or another resource changed.
 */
describe("P5, the one private bucket", () => {
  const bucket = (p: Plan): Change | undefined => p.resource_changes.find((c) => c.address === BUCKET);
  const declared = (p: Plan): Declared | undefined =>
    p.configuration.root_module.resources.find((r) => r.address === BUCKET);
  const set = (field: string, value: unknown) => (p: Plan): void =>
    void Object.assign(bucket(p)?.change.after ?? {}, { [field]: value });
  const unset = (field: string) => (p: Plan): void => void delete bucket(p)?.change.after[field];
  const refused = (problem: string): string => `P5 ${BUCKET}: ${problem}`;
  const lockPlanned = `P7 ${BUCKET}: retention_policy.is_locked, a time field planned, not listed`;
  /** A second bucket, the good one copied under another name, which P7 also finds unlisted. */
  const second = (p: Plan): void => {
    const [change, resource] = [structuredClone(bucket(p)), structuredClone(declared(p))];
    if (change === undefined || resource === undefined) return;
    p.resource_changes.push({ ...change, address: "google_storage_bucket.x" });
    p.configuration.root_module.resources.push({ ...resource, address: "google_storage_bucket.x" });
  };
  const unlisted = (how: string): string[] => ["soft_delete_policy.retention_duration_seconds", "versioning.enabled"]
    .map((path) => `P7 google_storage_bucket.x: ${path}, a time field ${how}, not listed`);
  /** P6's refusals when the web account's bucket binding finds no bucket, or another one (PT-10a5). */
  const OBJECTS = "vtvWebObjects for vtv-web-run on";
  const unbound = (problem: string): string[] => [`P6 google_storage_bucket_iam_member.web_objects: ${problem}`,
    `P6 iam.json: ${OBJECTS} ${BUCKET}, not planned`];
  const publicMember = "P6 google_storage_bucket_iam_member.x: a member not a workload account on iam.json";

  it("holds the owner's answers to PT-10 Q2 to Q10 and PT-9 Q9 on the list, cited in ADR-0215 to ADR-0220", () => {
    const entries = LISTS.approved as Record<string, unknown>[];
    const listed = entries.map((e) => [e.id, e.address, "name" in e ? `${String(e.path)} ${String(e.name)}` : e.path,
      e.kind, e.value]);
    expect(listed).toEqual([
      ["V23", BUCKET, "soft_delete_policy.retention_duration_seconds", "value", 604800],
      ["V24", BUCKET, "versioning.enabled", "value", false],
      ["V25", BUCKET, "lifecycle_rule.action.type", "absent", undefined],
      ["V26", BUCKET, "retention_policy.retention_period", "absent", undefined],
      ["V26", BUCKET, "enable_object_retention", "absent", undefined],
      ["V27", "google_artifact_registry_repository.images", "cleanup_policies.id", "absent", undefined],
      ...["ttl", "expire_time", "version_destroy_ttl"].map((path) =>
        ["V28", "google_secret_manager_secret.this", path, "absent", undefined]),
      ...Q3.map(([id, path, kind, value]) => [id, INSTANCE, path, kind, value]),
      ...FLAGS.map(([id, name, kind, value]) => [id, INSTANCE, `settings.database_flags.value ${name}`, kind, value]),
      ["V29", LOG_BUCKETS[1], "retention_days", "value", 2557], ["V30", LOG_BUCKETS[1], "locked", "value", false],
      ["V29", OPS_RECORDS, "retention_days", "value", 2557], ["V30", OPS_RECORDS, "locked", "value", false],
      ["V29b", LOG_BUCKETS[0], "retention_days", "value", 30], ["V30", LOG_BUCKETS[0], "locked", "value", false],
      ...CLAMAV_OWNED.map(([file, key, id, value]) => [id, `file:${file}`, key, "value", value]),
      ["V1", WEB, "template.timeout", "value", "300s"],
      ["V2", "env:web/KEEP_ALIVE_TIMEOUT", "value", "value", "620000"],
      ...Q6.map(([id, path, name, kind, value]) => [id, WEB, `${path} ${name}`, kind, value]),
      ["V7", HTTPS, "http_keep_alive_timeout_sec", "value", 610],
      ["V7b", HTTP, "http_keep_alive_timeout_sec", "value", 610],
      ["V8", BACKEND, "timeout_sec", "fixed", 3600], ["V8b", BACKEND, "connection_draining_timeout_sec", "value", 300],
      ["V9", MAP, "default_route_action.retry_policy.num_retries", "absent", undefined],
      ["V10", BACKEND, "outlier_detection.base_ejection_time.seconds", "absent", undefined],
      ["V12", OPS, "template.template.max_retries", "value", 0],
      ["V13", OPS, "template.template.timeout", "value", "300s"],
      ["V14", MIGRATE, "template.template.max_retries", "value", 0],
      ["V15", MIGRATE, "template.template.timeout", "value", "1800s"],
      ["V44", CHECKS, "template.template.max_retries", "value", 0],
      ["V45", CHECKS, "template.template.timeout", "value", "300s"],
    ]);
    expect(printed(GOOD)).toEqual([]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["uniform access off", set("uniform_bucket_level_access", false),
      [refused("uniform_bucket_level_access, not true")]],
    ["uniform access not known", unset("uniform_bucket_level_access"),
      [refused("uniform_bucket_level_access, not true")]],
    ["public access prevention inherited", set("public_access_prevention", "inherited"),
      [refused("public_access_prevention, not enforced")]],
    ["force destroy", set("force_destroy", true), [refused("force_destroy, not false")]],
    ["a deletion policy that lets an apply delete it", set("deletion_policy", "DELETE"),
      [refused("deletion_policy, not PREVENT")]],
    ["a location in another region", set("location", "ASIA-NORTHEAST1"),
      [refused("location, not planned as the region"), `P13 ${BUCKET}: location, planned outside the region`]],
    ["a location not known", unset("location"), [refused("location, not planned as the region")]],
    ["CORS written", (p) => Object.assign(declared(p)?.expressions ?? {},
      { cors: [{ origin: { constant_value: ["*"] } }] }), [refused("cors, written or planned")]],
    ["CORS planned", set("cors", [{ origin: ["*"] }]), [refused("cors, written or planned")]],
    ["a website", set("website", [{ main_page_suffix: "index.html" }]), [refused("website, written or planned")]],
    ["a custom placement", set("custom_placement_config", [{ data_locations: ["ASIA-NORTHEAST1", "US-EAST1"] }]),
      [refused("custom_placement_config, written or planned")]],
    ["a locked retention policy", set("retention_policy", [{ is_locked: true, retention_period: "86400" }]),
      [refused("a locked retention policy"), lockPlanned]],
    ["a retention lock not known", (p) => Object.assign(bucket(p)?.change ?? {},
      { after_unknown: { retention_policy: [{ is_locked: true }] } }),
    [refused("a locked retention policy"), lockPlanned]],
    ["a replacement", (p) => Object.assign(bucket(p)?.change ?? {}, { actions: ["delete", "create"] }),
      [refused("destroyed or replaced by this plan")]],
    ["a destroy", (p) => Object.assign(bucket(p)?.change ?? {}, { actions: ["delete"], after: null }),
      [refused("destroyed or replaced by this plan"), ...unbound("a binding on no planned bucket or secret"),
        `P7 ${BUCKET}: soft_delete_policy.retention_duration_seconds, not planned as listed`,
        `P7 ${BUCKET}: versioning.enabled, not planned as listed`]],
    ["a second bucket", second, ["P5 google_storage_bucket: 2 planned, not exactly one bucket",
      // Both buckets plan the same name, so the binding is read as the second's.
      ...unbound(`${OBJECTS} google_storage_bucket.x, not on iam.json`),
      `P7 google_storage_bucket.x: soft_delete_policy.retention_duration_seconds, a time field written, not listed`,
      "P7 google_storage_bucket.x: versioning.enabled, a time field written, not listed", ...unlisted("planned")]],
    ["no bucket", (p) => {
      p.resource_changes = p.resource_changes.filter((c) => c.address !== BUCKET);
      const { root_module: root } = p.configuration;
      root.resources = root.resources.filter((r) => r.address !== BUCKET);
    }, ["P5 google_storage_bucket: 0 planned, not exactly one bucket",
      ...unbound("a binding on no planned bucket or secret"),
      // V26's two entries print one line: each refusal is printed once.
      ...["V23", "V24", "V25", "V26"].map((id) => `P7 ${id}: ${BUCKET}, not in the plan`)]],
    ["a public member in a later binding", (p) => add(p, "google_storage_bucket_iam_member",
      { member: { constant_value: "allUsers" } }, { member: "allUsers", role: "roles/storage.objectViewer" }),
    ["P5 google_storage_bucket_iam_member.x: allUsers, a public member", publicMember]],
    ["a public member in a policy document", (p) => add(p, "google_storage_bucket_iam_policy", {},
      { policy_data: '{"bindings":[{"members":["allAuthenticatedUsers"],"role":"roles/storage.objectViewer"}]}' }),
    [notListed("google_storage_bucket_iam_policy"),
      "P5 google_storage_bucket_iam_policy.x: allAuthenticatedUsers, a public member",
      "P6 google_storage_bucket_iam_policy.x: google_storage_bucket_iam_policy, an IAM type P6 does not allow"]],
    ["a public member written, its planned value not known", (p) => {
      add(p, "google_storage_bucket_iam_member", { member: { constant_value: "allUsers" } },
        { role: "roles/storage.objectViewer" });
      Object.assign(p.resource_changes.at(-1)?.change ?? {}, { after_unknown: { member: true } });
    }, ["P5 google_storage_bucket_iam_member.x: allUsers, a public member", publicMember]],
    ["an empty region and an empty location", (p) => {
      p.variables.region = { value: "" };
      set("location", "")(p);
    }, [refused("location, not planned as the region"), ...runnersUnplaced, NO_REPOSITORY,
      "P12 var.region: not the fixture's fixed fake value",
      "P13 var.region: no planned region",
      "P13 google_artifact_registry_repository.images: location, planned outside the region",
      "P13 google_compute_subnetwork.run: region, planned outside the region", ...replicasOutside,
      ...instanceOutside.slice(0, 2), ...logsOutside.slice(0, 2), `P13 ${WEB0}: location, planned outside the region`,
      NEG_OUTSIDE, ...JOBS_OUTSIDE, ...RUNNERS_OUTSIDE, ...instanceOutside.slice(2), ...logsOutside.slice(2),
      ...logsUnplaced]],
    ["a bucket read as data, beside the one bucket, as P1's alone", (p) => {
      const address = "data.google_storage_bucket.x";
      p.configuration.root_module.resources.push({ address, mode: "data", type: "google_storage_bucket",
        provider_config_key: "google", expressions: { name: { constant_value: "x" } } });
      p.resource_changes.push({ address, mode: "data", type: "google_storage_bucket", provider_name: PROVIDER,
        change: { actions: ["read"], after: { name: "x" } } });
    }, [`P1 data.google_storage_bucket.x: data.google_storage_bucket, not on resource-types.json`]],
  ])("refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });
});

/**
 * P2 (PT-10a5, ADR-0215 Decision 13): no secret value, key or leak anywhere. Each leak this file names is built from
 * pieces, so the scan of `tests/infra` does not find it here.
 */
describe("P2, no secret value", () => {
  const container = (p: Plan, id: string): Change | undefined =>
    p.resource_changes.find((c) => c.address === `google_secret_manager_secret.this["${id}"]`);
  /** A tenth container, the first copied under `id`, with its expiry planned unknown as Google's is. */
  const tenth = (id: string) => (p: Plan): void => {
    const copy = structuredClone(container(p, "smtp-user"));
    if (copy === undefined) return;
    Object.assign(copy, { address: `google_secret_manager_secret.this["${id}"]` });
    copy.change.after.secret_id = id;
    p.resource_changes.push(copy);
  };
  /**
   * A Cloud Run service run as an account, its one container with an image in the registry and the given environment;
   * since PT-10a12 P6 lists no account for it.
   */
  const service = (env: Record<string, unknown>[]) => (p: Plan): void => add(p, "google_cloud_run_v2_service", {},
    { template: [{ service_account: WEB_ACCOUNT, containers: [{ env, image: FAKE_IMAGE }] }] });
  const UNLISTED = "P6 google_cloud_run_v2_service.x: a Cloud Run resource no account is listed for";
  const fromSecret = (name: string): Record<string, unknown> =>
    ({ name, value: null, value_source: [{ secret_key_ref: [{ secret: "x", version: "1" }] }] });
  const plain = (name: string): Record<string, unknown> => ({ name, value: "x", value_source: [] });
  const env = (problem: string): string[] => [...SECOND, `P2 google_cloud_run_v2_service.x: ${problem}`, UNLISTED];
  const LEAKS: [string, string][] = [
    [["-----BEGIN", "PRIVATE KEY-----"].join(" "), "a PEM block"],
    ["https://negative" + ":negative@example.invalid/", "a URL with a password"],
    ["postgres" + "ql://example.invalid/negative", "a PostgreSQL URL"],
    ["AI" + "za" + "x".repeat(35), "a Google API key"],
    ["ya" + "29.negative", "an OAuth access token"],
    ['{"private' + '_key": "x"}', "an account's key file"],
  ];

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a secret version with its value", (p) => add(p, "google_secret_manager_secret_version",
      { secret_data: { constant_value: "negative" } }, { secret_data: "negative" }),
    [notListed("google_secret_manager_secret_version"), "P2 google_secret_manager_secret_version.x: " +
      "google_secret_manager_secret_version, which holds a value or a key",
    "P2 google_secret_manager_secret_version.x: secret_data, a value"]],
    ["a secret version's value written, planned unknown", (p) => add(p, "google_secret_manager_secret_version",
      { secret_data: { references: ["var.domain"] } }, {}), [notListed("google_secret_manager_secret_version"),
      "P2 google_secret_manager_secret_version.x: google_secret_manager_secret_version, which holds a value or a key",
      "P2 google_secret_manager_secret_version.x: secret_data, a value"]],
    ["a root password written, planned unknown", (p) => Object.assign(instance(p, "configuration"),
      { root_password: { references: ["var.domain"] } }), [`P2 ${INSTANCE}: root_password, a value`]],
    ["a database user", (p) => add(p, "google_sql_user", {}, {}),
      [notListed("google_sql_user"), "P2 google_sql_user.x: google_sql_user, which holds a value or a key"]],
    ["a root password planned", (p) => Object.assign(instance(p, "plan"), { root_password: "negative" }),
      [`P2 ${INSTANCE}: root_password, a value`]],
    ["a write-only root password written (PT-10a6)", (p) => Object.assign(instance(p, "configuration"),
      { root_password_wo: { constant_value: "negative" }, root_password_wo_version: { constant_value: 1 } }),
    [`P2 ${INSTANCE}: root_password_wo, a value`]],
    ["an input marked sensitive", (p) => Object.assign(p.configuration.root_module.variables.domain ?? {},
      { sensitive: true }), ["P2 var.domain: an input marked sensitive"]],
    ["a container named for a provider", tenth("wavespeed-api-key"),
      ['P2 google_secret_manager_secret.this["wavespeed-api-key"]: a secret container named for a provider']],
    ["a container named for a provider, in capitals", tenth("Stripe_Webhook"),
      ['P2 google_secret_manager_secret.this["Stripe_Webhook"]: a secret container named for a provider']],
    ["an eleventh container", tenth("api-token"),
      ['P2 google_secret_manager_secret.this["api-token"]: a secret container not on secrets.json']],
    ["a listed container in another project", (p) => {
      const smtp = container(p, "smtp-user");
      if (smtp !== undefined) smtp.change.after.project = "other-project-1";
    }, ['P2 google_secret_manager_secret.this["smtp-user"]: a secret container in another project',
      "P2 google_secret_manager_secret: smtp-user, on secrets.json but not planned",
      'P6 google_secret_manager_secret_iam_member.web["smtp-user"]: a binding on no planned bucket or secret',
      "P6 iam.json: roles/secretmanager.secretAccessor for vtv-web-run on " +
        'google_secret_manager_secret.this["smtp-user"], not planned']],
    ["a listed container planned twice", (p) => {
      const copy = structuredClone(container(p, "smtp-user"));
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: 'google_secret_manager_secret.again["x"]' });
    }, ['P2 google_secret_manager_secret.again["x"]: smtp-user, a secret container planned twice',
      'P6 google_secret_manager_secret_iam_member.web["smtp-user"]: ' +
        "roles/secretmanager.secretAccessor for vtv-web-run on " +
        'google_secret_manager_secret.again["x"], not on iam.json',
      "P6 iam.json: roles/secretmanager.secretAccessor for vtv-web-run on " +
        'google_secret_manager_secret.this["smtp-user"], not planned',
      'P7 google_secret_manager_secret.again["x"]: expire_time, a time field planned, not listed']],
    ["a listed container not planned", (p) => {
      p.resource_changes = p.resource_changes.filter((c) => c !== container(p, "smtp-user"));
    }, ["P2 google_secret_manager_secret: smtp-user, on secrets.json but not planned",
      'P6 google_secret_manager_secret_iam_member.web["smtp-user"]: a binding on no planned bucket or secret',
      "P6 iam.json: roles/secretmanager.secretAccessor for vtv-web-run on " +
        'google_secret_manager_secret.this["smtp-user"], not planned']],
    ["a secret's name as a plain value", service([plain("DATABASE_URL")]),
      env("DATABASE_URL, a secret's name as a plain value")],
    ["a banned name as a plain value", service([plain("NODE_OPTIONS")]),
      env("NODE_OPTIONS, a banned name as a plain value")],
    ["a provider's key from a secret", service([fromSecret("WAVESPEED_API_KEY")]),
      env("WAVESPEED_API_KEY, a provider's setting")],
    ["the video provider set", service([plain("VIDEO_PROVIDER")]), env("VIDEO_PROVIDER, a provider's setting")],
    ["a name from a secret not listed", service([fromSecret("API_TOKEN")]),
      env("API_TOKEN, from a secret, not on secrets.json")],
    ["a job's plain secret name", (p) => add(p, "google_cloud_run_v2_job", {},
      { template: [{ template: [{ service_account: WEB_ACCOUNT,
        containers: [{ env: [plain("SMTP_PASSWORD")], image: FAKE_IMAGE }] }] }] }),
    ["P1 google_cloud_run_v2_job.x: a Cloud Run job not on jobs.json",
      "P2 google_cloud_run_v2_job.x: SMTP_PASSWORD, a secret's name as a plain value",
      "P6 google_cloud_run_v2_job.x: a Cloud Run resource no account is listed for"]],
    ["a token in an input's value, read anywhere in the plan", (p) => (p.variables.domain = { value: LEAKS[4]?.[0] }),
      ["P2 plan: an OAuth access token", CERT_UNNAMED, "P12 var.domain: not the fixture's fixed fake value"]],
  ])("refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("passes a secret name from a secret and a plain setting, as P2", () => {
    const plan = bad(service([fromSecret("SESSION_SECRET"), plain("LOG_LEVEL")]));
    expect(printed(plan)).toEqual([...SECOND, UNLISTED]);
  });

  it.each(LEAKS)("refuses %j in a written and planned string and in a scanned file, unprinted", (leak, kind) => {
    const network = (p: Plan): Record<string, unknown>[] => [p.resource_changes, p.configuration.root_module.resources]
      .flat().filter((r) => r.address === "google_compute_network.this")
      .map((r) => ("change" in r ? r.change.after : r.expressions));
    const plan = bad((p) => {
      const [after, expressions] = network(p);
      Object.assign(after ?? {}, { description: leak });
      Object.assign(expressions ?? {}, { description: { constant_value: leak } });
    });
    expect(printed(plan)).toEqual([`P2 google_compute_network.this: ${kind}`]);
    const files = (): ReadonlyMap<string, string> => new Map([["infra/tofu/x.tf", `# ${leak}\n`]]);
    expect(printed(GOOD, SCHEMA, { ...LISTS, files })).toEqual([`P2 infra/tofu/x.tf: ${kind}`]);
  });

  it("refuses a link or other entry that is not a plain file, unread", () => {
    const files = (): ReadonlyMap<string, string | null> => new Map([["infra/tofu/x.tf", null]]);
    expect(printed(GOOD, SCHEMA, { ...LISTS, files })).toEqual(["P2 infra/tofu/x.tf: a link or other entry that " +
      "is not a plain file, unread"]);
  });

  it("scans infra and tests/infra, but the negative fragments, and holds the image guard's banned names", () => {
    const scanned = [...LISTS.files().keys()];
    expect(scanned).toEqual(expect.arrayContaining(["infra/tofu/secrets.tf", "infra/policy/check-plan.ts",
      "tests/infra/policy.test.ts", "tests/infra/fixtures/plan-good.json"]));
    const skipped = /^tests\/infra\/negative\/|(?:^|\/)\.terraform\//;
    expect(scanned.filter((path) => skipped.test(path))).toEqual([]);
    expect(scanned.filter((path) => LISTS.files().get(path) === null)).toEqual([]);
    const banned = new RegExp(secrets.bannedEnv.join("|"), "i");
    const names = ["HTTPS_PROXY", "NODE_OPTIONS", "NODE_USE_SYSTEM_CA", "GCE_METADATA_HOST",
      "PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK", ...secrets.env.filter((n) => !["DATABASE_URL", "SMTP_USER"].includes(n))];
    expect(names.filter((name) => !banned.test(name))).toEqual([]);
    expect(secrets.env.filter((name) => !(name in serverEnvSchema.shape))).toEqual([]);
  });
});

/**
 * P6 (PT-10a5, ADR-0215 Decision 14): exactly the listed accounts, custom role and bindings, none on the never list,
 * and the default accounts deprivileged. Each case is the good plan with one change.
 */
describe("P6, least privilege", () => {
  const at = (p: Plan, address: string): Change | undefined => p.resource_changes.find((c) => c.address === address);
  const values = (p: Plan, address: string): Record<string, unknown> => at(p, address)?.change.after ?? {};
  const ROLE = "google_project_iam_custom_role.web_objects";
  const DEFAULTS = "google_project_default_service_accounts.this";
  const OPS = "google_secret_manager_secret_iam_member.ops";
  /** A copy of the ops job's binding as `.x`, with `change` made to its planned values. */
  const binding = (change: Record<string, unknown>) => (p: Plan): void => {
    const copy = structuredClone(at(p, OPS));
    if (copy !== undefined) p.resource_changes.push({ ...copy, address: `${OPS.replace(/\.ops$/, ".x")}`,
      change: { ...copy.change, after: { ...copy.change.after, ...change } } });
  };
  const X = "P6 google_secret_manager_secret_iam_member.x";
  const notAccount = `${X}: a member not a workload account on iam.json`;
  /** What P8 prints of the same bindings (PT-10a12b): a person on a secret, or the ops account beyond its own. */
  const onSecret = "P8 google_secret_manager_secret_iam_member.x: a person bound on a secret, so the credential";
  const beyond = "P8 google_secret_manager_secret_iam_member.x: the ops account bound beyond reading " +
    "database-url-ops and database-server-ca";
  const notDeprived = "P6 google_project_default_service_accounts: the default accounts not deprivileged once, " +
    "restoring nothing";
  /** The two audit configs of PT-10a7 (ADR-0217 Decision 3), each by its service. */
  const [SM, SQL] = ["secretmanager.googleapis.com", "cloudsql.googleapis.com"];
  const AUDITED_ALL = "google_project_iam_audit_config.data_read";
  const AUDITED = (service: string): string => `${AUDITED_ALL}["${service}"]`;
  const audit = (p: Plan, service: string): Record<string, unknown> => values(p, AUDITED(service));
  /** A disabled or deprecated role leaves its bindings inactive (PT-10a6, ADR-0216). */
  const stageRefused = `P6 ${ROLE}: a custom role whose stage is not GA or unset`;

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a fourth account", (p) => {
      const copy = structuredClone(at(p, "google_service_account.ops"));
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: "google_service_account.x",
        change: { ...copy.change, after: { ...copy.change.after, account_id: "vtv-extra-acct" } } });
    }, ["P6 google_service_account.x: an account not on iam.json"]],
    ["a listed account not planned", (p) => {
      p.resource_changes = p.resource_changes.filter((c) => c.address !== "google_service_account.ops");
    }, ["P6 google_service_account: vtv-ops-job, not planned"]],
    ["a bucket permission in the role", (p) => Object.assign(values(p, ROLE), { permissions: ["storage.buckets.get",
      "storage.objects.create", "storage.objects.delete", "storage.objects.get", "storage.objects.list"] }),
    [`P6 ${ROLE}: storage.buckets.get, a permission no account may hold`, `P6 ${ROLE}: permissions not iam.json's`]],
    ["a role able to sign as an account", (p) => Object.assign(values(p, ROLE), { permissions: [
      "iam.serviceAccounts.signBlob", "storage.objects.create", "storage.objects.delete", "storage.objects.get",
      "storage.objects.list"] }), [`P6 ${ROLE}: iam.serviceAccounts.signBlob, a permission no account may hold`,
      `P6 ${ROLE}: permissions not iam.json's`]],
    ["a role without delete", (p) => Object.assign(values(p, ROLE), { permissions: ["storage.objects.create",
      "storage.objects.get", "storage.objects.list"] }), [`P6 ${ROLE}: permissions not iam.json's`]],
    ["a role able to change a policy", (p) => Object.assign(values(p, ROLE), { permissions: [
      "resourcemanager.projects.setIamPolicy", "storage.objects.create", "storage.objects.delete",
      "storage.objects.get", "storage.objects.list"] }), [`P6 ${ROLE}: resourcemanager.projects.setIamPolicy, a ` +
      "permission no account may hold", `P6 ${ROLE}: permissions not iam.json's`]],
    ["the role in another project", (p) => Object.assign(values(p, ROLE), { project: "other-project-1" }),
      [`P6 ${ROLE}: a custom role in another project`,
        "P6 google_project_iam_custom_role: vtvWebObjects, not planned"]],
    ["a listed account in another project", (p) => Object.assign(values(p, "google_service_account.ops"),
      { project: "other-project-1" }), ["P6 google_service_account.ops: an account in another project",
      "P6 google_service_account: vtv-ops-job, not planned"]],
    ["a listed account taken over if it exists", (p) => Object.assign(values(p, "google_service_account.ops"),
      { create_ignore_already_exists: true }), ["P6 google_service_account.ops: " +
        "create_ignore_already_exists not false or unset, so an existing account taken over"]],
    ["a listed account whose take-over setting is known only at apply", (p) => {
      delete values(p, "google_service_account.ops").create_ignore_already_exists;
    }, ["P6 google_service_account.ops: " +
        "create_ignore_already_exists not false or unset, so an existing account taken over"]],
    ["a listed account planned twice", (p) => {
      const copy = structuredClone(at(p, "google_service_account.ops"));
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: "google_service_account.again" });
    }, ["P6 google_service_account.again: vtv-ops-job, an account planned twice"]],
    ["a role not listed", (p) => Object.assign(values(p, ROLE), { role_id: "vtvOther" }),
      [`P6 ${ROLE}: a custom role not on iam.json`, "P6 google_project_iam_custom_role: vtvWebObjects, not planned"]],
    ...["DISABLED", "DEPRECATED", "BETA"].map((stage): [string, (plan: Plan) => void, string[]] =>
      [`the role at the stage ${stage} (PT-10a6)`, (p) => Object.assign(values(p, ROLE), { stage }), [stageRefused]]),
    ["the role's stage known only after apply (PT-10a6)", (p) => void delete values(p, ROLE).stage, [stageRefused]],
    ["Editor on a secret", binding({ role: "roles/editor" }), [`${X}: roles/editor, a role no account may hold`,
      `${X}: roles/editor for vtv-ops-job on google_secret_manager_secret.this["database-url-ops"], not on iam.json`,
      beyond]],
    ["Viewer on a secret", binding({ role: "roles/viewer" }), [`${X}: roles/viewer, a role no account may hold`,
      `${X}: roles/viewer for vtv-ops-job on google_secret_manager_secret.this["database-url-ops"], not on iam.json`,
      beyond]],
    ["signing as an account", binding({ role: "roles/iam.serviceAccountTokenCreator" }),
      [`${X}: roles/iam.serviceAccountTokenCreator, a role no account may hold`, `${X}: ` +
        "roles/iam.serviceAccountTokenCreator for vtv-ops-job on " +
        'google_secret_manager_secret.this["database-url-ops"], not on iam.json', beyond]],
    ["an admin role", binding({ role: "roles/secretmanager.admin" }), [`${X}: roles/secretmanager.admin, a role no ` +
      "account may hold", `${X}: roles/secretmanager.admin for vtv-ops-job on ` +
      'google_secret_manager_secret.this["database-url-ops"], not on iam.json', beyond]],
    ["acting as an account", binding({ role: "roles/iam.serviceAccountUser" }),
      [`${X}: roles/iam.serviceAccountUser, a role no account may hold`, `${X}: roles/iam.serviceAccountUser for ` +
        'vtv-ops-job on google_secret_manager_secret.this["database-url-ops"], not on iam.json', beyond]],
    ["a person reading a secret, never printed", binding({ member: "user:runner@example.com" }),
      [notAccount, onSecret]],
    ["a group reading a secret", binding({ member: "group:ops@example.com" }), [notAccount, onSecret]],
    ["another project's account",
      binding({ member: "serviceAccount:vtv-ops-job@other-project.iam.gserviceaccount.com" }), [notAccount]],
    ["the ops account reading the web secret", binding({ secret_id: "database-url-web" }),
      [`${X}: roles/secretmanager.secretAccessor for vtv-ops-job on ` +
        'google_secret_manager_secret.this["database-url-web"], not on iam.json', beyond]],
    ["a binding on another project's secret of the same name", binding({ project: "other-project-1" }),
      [`${X}: a binding on another project's secret`]],
    ["the web binding on another project's secret, the planned one gone", (p) => {
      const web = at(p, 'google_secret_manager_secret_iam_member.web["smtp-user"]');
      if (web !== undefined) web.change.after.project = "other-project-1";
    }, ['P6 google_secret_manager_secret_iam_member.web["smtp-user"]: a binding on another project\'s secret',
      "P6 iam.json: roles/secretmanager.secretAccessor for vtv-web-run on " +
        'google_secret_manager_secret.this["smtp-user"], not planned']],
    ["a binding whose written project is only known at apply", (p) => {
      const ops = at(p, OPS);
      if (ops !== undefined) delete ops.change.after.project;
      const declared = p.configuration.root_module.resources.find((r) => r.address === OPS);
      if (declared !== undefined) {
        declared.expressions = { ...declared.expressions, project: { references: ["google_storage_bucket.content"] } };
      }
    }, [`P6 ${OPS}: a binding on another project's secret`, "P6 iam.json: roles/secretmanager.secretAccessor for " +
      'vtv-ops-job on google_secret_manager_secret.this["database-url-ops"], not planned']],
    ["a binding on no planned secret", binding({ secret_id: "gone" }),
      [`${X}: a binding on no planned bucket or secret`, beyond]],
    ["a binding with a condition", binding({ condition: [{ expression: "request.time < timestamp(\"2027-01-01\")",
      title: "x" }] }), [`${X}: a binding with a condition`]],
    ["a listed binding not planned", (p) => (p.resource_changes = p.resource_changes.filter((c) => c.address !== OPS)),
      ["P6 iam.json: roles/secretmanager.secretAccessor for vtv-ops-job on " +
        'google_secret_manager_secret.this["database-url-ops"], not planned']],
    ["a project-level binding", (p) => add(p, "google_project_iam_member", {}, { role: "roles/run.invoker" }),
      ["P6 google_project_iam_member.x: a project-level binding"]],
    ["a binding on an account", (p) => add(p, "google_service_account_iam_member", {}, {}),
      [notListed("google_service_account_iam_member"), "P6 google_service_account_iam_member.x: " +
        "google_service_account_iam_member, an IAM type P6 does not allow"]],
    ["an account key", (p) => add(p, "google_service_account_key", {}, {}),
      [notListed("google_service_account_key"), "P2 google_service_account_key.x: google_service_account_key, which " +
        "holds a value or a key", "P6 google_service_account_key.x: an account key"]],
    ["the default accounts disabled, not deprivileged", (p) => Object.assign(values(p, DEFAULTS),
      { action: "DISABLE" }), [notDeprived]],
    ["the default accounts restored on destroy", (p) => Object.assign(values(p, DEFAULTS),
      { restore_policy: "REVERT" }), [notDeprived]],
    ["the default accounts of another project", (p) => Object.assign(values(p, DEFAULTS),
      { project: "other-project" }), [notDeprived]],
    ["the default accounts replaced", (p) => {
      const defaults = at(p, DEFAULTS);
      if (defaults !== undefined) defaults.change.actions = ["delete", "create"];
    }, [notDeprived]],
    ["the default accounts left alone", (p) => {
      p.resource_changes = p.resource_changes.filter((c) => c.address !== DEFAULTS);
    }, [notDeprived]],
    ["a Cloud Run service with no account", (p) => add(p, "google_cloud_run_v2_service", {}, { template: [{}] }),
      [...SECOND, noAccount("google_cloud_run_v2_service")]],
    ["a member exempt from the secret reads' record (PT-10a7)", (p) => Object.assign(audit(p, SM), {
      audit_log_config: [{ log_type: "DATA_READ", exempted_members: ["user:runner@example.com"] }] }),
    [`P6 ${AUDITED(SM)}: an audit config exempting members`]],
    ["a member exempt, written", (p) => Object.assign(p.configuration.root_module.resources.find((r) =>
      r.address === AUDITED_ALL)?.expressions ?? {}, { audit_log_config: [{ log_type: { constant_value: "DATA_READ" },
      exempted_members: { references: ["var.ops_runners"] } }] }),
    [`P6 ${AUDITED_ALL}: an audit config exempting members`]],
    ["every service's audit logs", (p) => Object.assign(audit(p, SM), { service: "allServices" }),
      [`P6 ${AUDITED(SM)}: a service, an audit config not on iam.json`,
        `P6 google_project_iam_audit_config: ${SM}, not planned`]],
    ["data writes recorded too", (p) => Object.assign(audit(p, SQL), { audit_log_config: [
      { log_type: "DATA_READ", exempted_members: [] }, { log_type: "DATA_WRITE", exempted_members: [] }] }),
    [`P6 ${AUDITED(SQL)}: ${SQL}, log types not iam.json's`]],
    ["the secret reads not recorded", (p) => Object.assign(audit(p, SM), { audit_log_config: [
      { log_type: "ADMIN_READ", exempted_members: [] }] }), [`P6 ${AUDITED(SM)}: ${SM}, log types not iam.json's`]],
    ["an audit config of another project", (p) => Object.assign(audit(p, SM), { project: "other-project-1" }),
      [`P6 ${AUDITED(SM)}: an audit config of another project`,
        `P6 google_project_iam_audit_config: ${SM}, not planned`]],
    ["an audit config planned twice", (p) => {
      const copy = structuredClone(at(p, AUDITED(SM)));
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: "google_project_iam_audit_config.x" });
    }, [`P6 google_project_iam_audit_config.x: ${SM}, an audit config planned twice`]],
    ["an audit config destroyed", (p) => {
      const sql = at(p, AUDITED(SQL));
      if (sql !== undefined) sql.change = { actions: ["delete"], after: null as unknown as Record<string, unknown> };
    }, [`P6 ${AUDITED(SQL)}: an audit config destroyed or replaced`,
      `P6 google_project_iam_audit_config: ${SQL}, not planned`]],
  ])("refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("holds iam.json as plan section 6.6's set, so widening it changes this test", () => {
    const accessor = (ids: string[]): Record<string, string[]> => ({ "roles/secretmanager.secretAccessor":
      ids.map((id) => `google_secret_manager_secret.this["${id}"]`) });
    const webSecrets = ["database-url-web", "healthcheck-api-token", "mfa-secret-key", "session-secret",
      "smtp-password", "smtp-user", "storage-signing-secret"];
    expect(iam).toEqual({
      accounts: ["vtv-migrate-job", "vtv-ops-job", "vtv-web-run"],
      audit: { "cloudsql.googleapis.com": ["DATA_READ"], "secretmanager.googleapis.com": ["DATA_READ"] },
      roles: { vtvOpsRunner: ["run.executions.get", "run.executions.list", "run.jobs.get", "run.jobs.run",
        "run.jobs.runWithOverrides", "run.operations.get"], vtvWebObjects: ["storage.objects.create",
        "storage.objects.delete", "storage.objects.get", "storage.objects.list"] },
      bindings: {
        "vtv-migrate-job": accessor(["database-server-ca", "database-url-migrate"]),
        "vtv-ops-job": accessor(["database-server-ca", "database-url-ops"]),
        "vtv-web-run": { ...accessor(["database-server-ca", ...webSecrets]), vtvWebObjects: [BUCKET] },
      },
      // C-16's provisional set on the ops job alone, and the ops view alone (PT-10a12b, ADR-0220).
      runners: {
        [RUNS]: { role: "vtvOpsRunner", on: "google_cloud_run_v2_job.ops" },
        [VIEWS]: { role: "roles/logging.viewAccessor", on: "google_logging_log_view.ops" },
      },
    });
  });

  it("refuses a Cloud Run service whose account is known only after apply (PT-10a10)", () => {
    const plan = bad((p) => {
      add(p, "google_cloud_run_v2_service", {}, { template: [{}] });
      const unknown = { after_unknown: { template: [{ service_account: true }] } };
      Object.assign(p.resource_changes.at(-1)?.change ?? {}, unknown);
    });
    expect(printed(plan)).toEqual([...SECOND,
      "P6 google_cloud_run_v2_service.x: a Cloud Run resource whose account is not known when planned"]);
  });

  it("refuses a public member on a secret by P5 as well", () => {
    expect(printed(bad(binding({ member: "allAuthenticatedUsers" })))).toEqual([
      "P5 google_secret_manager_secret_iam_member.x: allAuthenticatedUsers, a public member", notAccount]);
  });
});

/**
 * P15 (PT-10a6, ADR-0216 Decision 5): exactly one Cloud SQL instance and one database, PostgreSQL 16 Enterprise,
 * private, encrypted, never deleted and in the region. Each case is the good plan with the instance or the database
 * changed.
 */
describe("P15, one private Cloud SQL instance", () => {
  const DATABASE = "google_sql_database.main";
  const change = (p: Plan, address: string): Change | undefined =>
    p.resource_changes.find((c) => c.address === address);
  const declared = (p: Plan, address: string): Declared | undefined =>
    p.configuration.root_module.resources.find((r) => r.address === address);
  /** The instance's planned `settings[0]`, or the block below it named by `block`, as `tofu show -json` lists them. */
  const settings = (p: Plan, block?: string): Record<string, unknown> => {
    const [first] = (instance(p, "plan").settings ?? []) as Record<string, unknown>[];
    if (block === undefined) return first ?? {};
    return ((first?.[block] ?? []) as Record<string, unknown>[])[0] ?? {};
  };
  const writtenNetwork = (p: Plan): Record<string, unknown> => {
    const [first] = (instance(p, "configuration").settings ?? []) as Record<string, unknown>[];
    return ((first?.ip_configuration ?? []) as Record<string, unknown>[])[0] ?? {};
  };
  const refused = (problem: string, address = INSTANCE): string => `P15 ${address}: ${problem}`;
  /** A second instance, the good one copied under another name, which P7 also finds unlisted. */
  const second = (p: Plan): void => {
    const [planned, resource] = [structuredClone(change(p, INSTANCE)), structuredClone(declared(p, INSTANCE))];
    if (planned === undefined || resource === undefined) return;
    p.resource_changes.push({ ...planned, address: "google_sql_database_instance.x" });
    p.configuration.root_module.resources.push({ ...resource, address: "google_sql_database_instance.x" });
  };
  /** One more flag planned beside the two pgaudit flags (PT-10a7). */
  const flag = (name: string) => (p: Plan): void =>
    void (settings(p).database_flags as Record<string, unknown>[]).push({ name, value: "30000" });

  it("holds the instance's settings in the plan, and passes the good plan", () => {
    expect(instance(GOOD, "plan").database_version).toBe("POSTGRES_16");
    expect([settings(GOOD).edition, settings(GOOD, "ip_configuration").ssl_mode]).toEqual(["ENTERPRISE",
      "ENCRYPTED_ONLY"]);
    expect(printed(GOOD)).toEqual([]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a second instance", second, [...SQL_LISTED.map((path) => `P7 google_sql_database_instance.x: ${path}, a time ` +
      "field written, not listed"), ...SQL_LISTED.map((path) => `P7 google_sql_database_instance.x: ${path}, a time ` +
      "field planned, not listed"), "P15 google_sql_database_instance: 2 planned, not exactly one instance"]],
    ["no instance", (p) => {
      p.resource_changes = p.resource_changes.filter((c) => c.address !== INSTANCE);
      const { root_module: root } = p.configuration;
      root.resources = root.resources.filter((r) => r.address !== INSTANCE);
    }, [...["V16", "V17", "V18", "V19", "V20", "V20b", "V21", "V21b", "V22", "V29c"].map((id) =>
      `P7 ${id}: ${INSTANCE}, not in the plan`), "P15 google_sql_database_instance: 0 planned, not exactly one " +
      "instance", refused("a database on no planned instance", DATABASE)]],
    ["a public address", (p) => Object.assign(settings(p, "ip_configuration"), { ipv4_enabled: true }),
      [refused("settings.ip_configuration.ipv4_enabled, not false")]],
    ["an authorized network planned", (p) => Object.assign(settings(p, "ip_configuration"),
      { authorized_networks: [{ name: null, value: "203.0.113.0/24", expiration_time: null }] }),
    [refused("an authorized network")]],
    ["an authorized network written", (p) => Object.assign(writtenNetwork(p),
      { authorized_networks: [{ value: { constant_value: "203.0.113.0/24" } }] }), [refused("an authorized network")]],
    ["unencrypted connections allowed", (p) => Object.assign(settings(p, "ip_configuration"),
      { ssl_mode: "ALLOW_UNENCRYPTED_AND_ENCRYPTED" }), [refused("settings.ip_configuration.ssl_mode, not " +
      "ENCRYPTED_ONLY")]],
    ["the encryption mode not known", (p) => void delete settings(p, "ip_configuration").ssl_mode,
      [refused("settings.ip_configuration.ssl_mode, not ENCRYPTED_ONLY")]],
    ["OpenTofu's deletion guard off", (p) => Object.assign(instance(p, "plan"), { deletion_protection: false }),
      [refused("deletion_protection, not true")]],
    ["Google's deletion guard off", (p) => Object.assign(settings(p), { deletion_protection_enabled: false }),
      [refused("settings.deletion_protection_enabled, not true")]],
    ["an instance an apply may delete", (p) => Object.assign(instance(p, "plan"), { deletion_policy: "DELETE" }),
      [refused("deletion_policy, not PREVENT")]],
    ["a database an apply may drop", (p) => Object.assign(change(p, DATABASE)?.change.after ?? {},
      { deletion_policy: "DELETE" }), [refused("deletion_policy, not PREVENT", DATABASE)]],
    ["a database an apply may abandon", (p) => Object.assign(change(p, DATABASE)?.change.after ?? {},
      { deletion_policy: "ABANDON" }), [refused("deletion_policy, not PREVENT", DATABASE)]],
    ["the edition unset, so not known", (p) => void delete settings(p).edition,
      [refused("settings.edition, not ENTERPRISE")]],
    ["Enterprise Plus", (p) => Object.assign(settings(p), { edition: "ENTERPRISE_PLUS" }),
      [refused("settings.edition, not ENTERPRISE")]],
    ["Query Insights on", (p) => Object.assign(settings(p, "insights_config"), { query_insights_enabled: true }),
      [refused("settings.insights_config.query_insights_enabled, not false")]],
    ["Query Insights left unwritten", (p) => Object.assign(settings(p), { insights_config: [] }),
      [refused("settings.insights_config.query_insights_enabled, not false")]],
    ["PostgreSQL 15", (p) => Object.assign(instance(p, "plan"), { database_version: "POSTGRES_15" }),
      [refused("database_version, not POSTGRES_16")]],
    ["another region", (p) => Object.assign(instance(p, "plan"), { region: "asia-northeast1" }),
      [`P13 ${INSTANCE}: region, planned outside the region`, refused("region, not planned as the region")]],
    ["backups kept in another region", (p) => Object.assign(settings(p, "backup_configuration"), { location: "us" }),
      [`P13 ${INSTANCE}: settings.backup_configuration.location, planned outside the region`,
        refused("backup location, not planned as the region")]],
    ["backups kept where Google chooses", (p) => Object.assign(settings(p, "backup_configuration"),
      { location: null }), [refused("backup location, not planned as the region")]],
    ["no backup configuration planned", (p) => Object.assign(settings(p), { backup_configuration: [] }),
      [...[2, 4, 0, 1, 3, 5].map((i) => `P7 ${INSTANCE}: ${SQL_LISTED[i] ?? ""}, not planned as listed`),
        refused("backup location, not planned as the region")]],
    ["an instance planned as another's replica", (p) => Object.assign(instance(p, "plan"),
      { master_instance_name: "other" }), [refused("master_instance_name, written or planned")]],
    ["a replica's password written", (p) => Object.assign(instance(p, "configuration"),
      { replica_configuration: [{ password: { constant_value: "not-a-real-one" } }] }),
    [refused("replica_configuration, written or planned")]],
    ["a replica's retry interval planned", (p) => Object.assign(instance(p, "plan"),
      { replica_configuration: [{ connect_retry_interval: 30 }] }),
    [refused("replica_configuration, written or planned")]],
    ["a replication lag limit planned", (p) => Object.assign(settings(p), { replication_lag_max_seconds: 30 }),
      [refused("settings.replication_lag_max_seconds, written or planned")]],
    ["a read pool's cooldown planned", (p) => Object.assign(settings(p),
      { read_pool_auto_scale_config: [{ enabled: true, scale_in_cooldown_seconds: 600 }] }),
    [refused("settings.read_pool_auto_scale_config, written or planned")]],
    ["the managed connection pool planned", (p) => Object.assign(settings(p),
      { connection_pool_config: [{ connection_pooling_enabled: true, flags: [] }] }),
    [refused("settings.connection_pool_config, written or planned")]],
    ["Private Service Connect written for another project", (p) => Object.assign(writtenNetwork(p),
      { psc_config: [{ psc_enabled: { constant_value: true },
        allowed_consumer_projects: { constant_value: ["another-project"] } }] }),
    [refused("settings.ip_configuration.psc_config, written or planned")]],
    ["Private Service Connect planned", (p) => Object.assign(settings(p, "ip_configuration"),
      { psc_config: [{ psc_enabled: true, allowed_consumer_projects: [] }] }),
    [refused("settings.ip_configuration.psc_config, written or planned")]],
    ["Google's services' private path planned", (p) => Object.assign(settings(p, "ip_configuration"),
      { enable_private_path_for_google_cloud_services: true }),
    [refused("settings.ip_configuration.enable_private_path_for_google_cloud_services, written or planned")]],
    ["a private network written as text", (p) => Object.assign(writtenNetwork(p),
      { private_network: { constant_value: "projects/x/global/networks/other" } }),
    [refused("private_network, not the network's")]],
    ["a private network chosen between the network and another", (p) => Object.assign(writtenNetwork(p),
      { private_network: { references: ["google_compute_network.this.id", "google_compute_network.this",
        "google_compute_network.other.id", "google_compute_network.other", "var.region"] } }),
    [refused("private_network, not the network's")]],
    ["no wait for the peering", (p) => void delete declared(p, INSTANCE)?.depends_on,
      [refused("not waiting for the private services peering")]],
    ["a statement time limit planned", flag("statement_timeout"),
      [refused("statement_timeout, a database time limit")]],
    ["an idle transaction limit planned", flag("idle_in_transaction_session_timeout"),
      [refused("idle_in_transaction_session_timeout, a database time limit")]],
    ["a lock time limit written", (p) => {
      const [first] = (instance(p, "configuration").settings ?? []) as Record<string, unknown>[];
      (first?.database_flags as Record<string, unknown>[]).push({ name: { constant_value: "lock_timeout" },
        value: { constant_value: "1000" } });
    }, ["P7 V22: settings.database_flags.value of lock_timeout, written, but listed absent",
      refused("lock_timeout, a database time limit")]],
    ["the instance replaced", (p) => Object.assign(change(p, INSTANCE)?.change ?? {},
      { actions: ["delete", "create"] }), [refused("destroyed or replaced by this plan")]],
    ["the database dropped", (p) => Object.assign(change(p, DATABASE)?.change ?? {}, { actions: ["delete"],
      after: null }), [refused("destroyed or replaced by this plan", DATABASE)]],
    ["a second database", (p) => {
      const copy = structuredClone(change(p, DATABASE));
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: "google_sql_database.x" });
    }, ["P15 google_sql_database: 2 planned, not exactly one database"]],
    ["a database on another instance", (p) => Object.assign(change(p, DATABASE)?.change.after ?? {},
      { instance: "other" }), [refused("a database on no planned instance", DATABASE)]],
  ])("refuses %s", (_, mutate, refusals) => {
    expect(printed(bad(mutate))).toEqual(refusals);
  });
});

/**
 * P7 reads a database flag by its name (PT-10a7, ADR-0217 Decision 8): V22's three time limits are absent by name and
 * V29c's two pgaudit flags written as listed; any other flag has no entry of its name.
 */
describe("P7, a database flag by its name", () => {
  const flags = (p: Plan, part: "configuration" | "plan"): Record<string, unknown>[] => {
    const [first] = (instance(p, part).settings ?? []) as Record<string, unknown>[];
    return (first?.database_flags ?? []) as Record<string, unknown>[];
  };
  /** The flag `name` set to `value`, written and planned, beside or in place of a listed one. */
  const both = (name: unknown, value: string) => (p: Plan): void => {
    const [written, planned] = [flags(p, "configuration"), flags(p, "plan")];
    const at = written.findIndex((f) => object(f.name).constant_value === name);
    const expression = typeof name === "string" ? { constant_value: name } : name;
    written.splice(at < 0 ? written.length : at, 1, { name: expression, value: { constant_value: value } });
    const index = planned.findIndex((f) => f.name === name);
    // A name from an input plans as the input's value, here the fixture's environment, never printed.
    planned.splice(index < 0 ? planned.length : index, 1, { name: typeof name === "string" ? name : "staging", value });
  };
  const object = (value: unknown): Record<string, unknown> => (value ?? {}) as Record<string, unknown>;
  const FLAG = "settings.database_flags.value";
  const field = (problem: string): string => `P7 ${INSTANCE}: ${FLAG} of ${problem}`;

  it("holds both pgaudit flags in the plan, written and planned", () => {
    expect(flags(GOOD, "plan")).toEqual([{ name: "cloudsql.enable_pgaudit", value: "on" },
      { name: "pgaudit.log", value: "none" }]);
    expect(printed(GOOD)).toEqual([]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a flag with no entry of its name", both("log_min_duration_statement", "1000"),
      [field("log_min_duration_statement, a time field written, not listed"),
        field("log_min_duration_statement, a time field planned, not listed")]],
    ["pgaudit recording every role", both("pgaudit.log", "all"),
      ["P7 V29c: settings.database_flags.value of pgaudit.log, not written as the listed constant",
        field("pgaudit.log, not planned as listed")]],
    ["pgaudit off", (p) => {
      flags(p, "configuration").shift();
      flags(p, "plan").shift();
    }, ["P7 V29c: settings.database_flags.value of cloudsql.enable_pgaudit, left to Google's default, not written",
      field("cloudsql.enable_pgaudit, not planned as listed")]],
    ["a flag named by an input", both({ references: ["var.environment"] }, "1000"),
      [field("a block named by no constant, a time field written, not listed"),
        field("a block named by no constant, a time field planned, not listed")]],
    ["an idle transaction limit written", both("idle_in_transaction_session_timeout", "1000"),
      ["P7 V22: settings.database_flags.value of idle_in_transaction_session_timeout, written, but listed absent",
        `P15 ${INSTANCE}: idle_in_transaction_session_timeout, a database time limit`]],
  ])("refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  const LISTED = LISTS.approved as Record<string, unknown>[];
  const PGAUDIT = LISTED.find((e) => e.name === "pgaudit.log") ?? {};
  it.each<[string, Record<string, unknown>, string]>([
    ["a name its lines do not hold", { name: "pgaudit.role" }, "a decision whose lines do not hold its id and value"],
    ["a name no block has", { name: "Pgaudit Log" }, "a name other than a block's in a list"],
    ["a name on a field of no list", { path: "edition" }, "a name other than a block's in a list"],
  ])("refuses an entry with %s", (_, change, problem) => {
    const lists = { ...LISTS, approved: [...LISTED.filter((e) => e !== PGAUDIT), { ...PGAUDIT, ...change }] };
    expect(printed(GOOD, SCHEMA, lists)).toEqual(expect.arrayContaining([`P7 V29c: ${problem}`]));
  });

  it("refuses a flag listed twice by name", () => {
    const lists = { ...LISTS, approved: [...LISTED, PGAUDIT] };
    expect(printed(GOOD, SCHEMA, lists)).toEqual(["P7 V29c: a field listed twice"]);
  });
});

/**
 * P16 (PT-10a7, ADR-0217 Decision 9): exactly the listed log buckets, sinks, `_Default` exclusions and view, the record
 * kept 7 years in the region, app logs kept in the region, and no token URL kept. Each case is the good plan with one
 * change.
 */
describe("P16, the logs", () => {
  const [RECORDS, APP] = [LOG_BUCKETS[1] ?? "", LOG_BUCKETS[0] ?? ""];
  const [SINK, APP_SINK] = ["google_logging_project_sink.records", "google_logging_project_sink.app_logs"];
  const [TOKEN, APP_EXCLUSION] = ["google_logging_project_exclusion.token_urls",
    "google_logging_project_exclusion.app_logs"];
  const VIEW = "google_logging_log_view.ops";
  const planned = (p: Plan, address: string): Record<string, unknown> =>
    p.resource_changes.find((c) => c.address === address)?.change.after ?? {};
  const written = (p: Plan, address: string): Expressions =>
    p.configuration.root_module.resources.find((r) => r.address === address)?.expressions ?? {};
  const set = (address: string, values: Record<string, unknown>) => (p: Plan): void =>
    void Object.assign(planned(p, address), values);
  const gone = (address: string) => (p: Plan): void => {
    p.resource_changes = p.resource_changes.filter((c) => c.address !== address);
  };
  const refused = (address: string, problem: string): string => `P16 ${address}: ${problem}`;
  const token = logging.tokenUrls.join(" ");
  const NOT_TOKEN = "exclusions other than the token URLs' alone";

  it("holds the app logs' exclusion of _Default equal to their sink's filter, and the token filter in each", () => {
    const app = logging.exclusions["google_logging_project_exclusion.app_logs"].filter;
    expect(app).toEqual(logging.sinks["google_logging_project_sink.app_logs"].filter);
    expect(logging.exclusions["google_logging_project_exclusion.token_urls"].filter).toEqual(logging.tokenUrls);
    for (const sink of [SINK, APP_SINK]) {
      expect(planned(GOOD, sink).exclusions).toEqual([{ description: null, disabled: false, filter: token,
        name: "vtv-token-urls" }]);
    }
    expect([planned(GOOD, RECORDS).retention_days, planned(GOOD, APP).retention_days]).toEqual([2557, 30]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a second record bucket", (p) => add(p, "google_logging_project_bucket_config", {}, { bucket_id: "vtv-records-2",
      location: "zz-offline1", locked: false }),
    ["P7 google_logging_project_bucket_config.x: locked, a time field planned, not listed",
      refused("google_logging_project_bucket_config.x", "google_logging_project_bucket_config, not on logging.json")]],
    ["_Default taken over and kept longer", (p) => add(p, "google_logging_project_bucket_config", {},
      { bucket_id: "_Default", location: "global" }),
    ["P13 google_logging_project_bucket_config.x: location, planned outside the region",
      refused("google_logging_project_bucket_config.x", "google_logging_project_bucket_config, not on logging.json")]],
    ["the record bucket under another id", set(RECORDS, { bucket_id: "vtv-other" }), [refused(RECORDS,
      "bucket_id, not listed")]],
    ["the record bucket locked", set(RECORDS, { locked: true }), [`P7 ${RECORDS}: locked, not planned as listed`,
      refused(RECORDS, "a locked bucket, or one not planned unlocked")]],
    ["the app bucket's lock left to Google", set(APP, { locked: null }), [`P7 ${APP}: locked, not planned as listed`,
      refused(APP, "a locked bucket, or one not planned unlocked")]],
    ["the app logs kept in Google's global store", set(APP, { location: "global" }),
      [`P13 ${APP}: location, planned outside the region`, refused(APP, "location, not planned as the region")]],
    ["the record bucket destroyable by an apply", set(RECORDS, { deletion_policy: "DELETE" }),
      [refused(RECORDS, "deletion_policy, not PREVENT")]],
    ["the record bucket replaced", (p) => Object.assign(p.resource_changes.find((c) => c.address === RECORDS)?.change ??
      {}, { actions: ["delete", "create"] }), [refused(RECORDS, "destroyed or replaced by this plan")]],
    ["the record bucket in another project", set(RECORDS, { project: "other-project-1" }),
      [refused(RECORDS, "in another project")]],
    ["the record routed to the app bucket", (p) => Object.assign(written(p, SINK), { destination: { references:
      ["google_logging_project_bucket_config.app_logs.id", "google_logging_project_bucket_config.app_logs"] } }),
    [refused(SINK, `destination, not ${RECORDS}`)]],
    ["the record routed to a destination written as text", (p) => {
      Object.assign(written(p, SINK), { destination: { constant_value: "storage.googleapis.com/x" } });
      set(SINK, { destination: "storage.googleapis.com/x" })(p);
    }, [refused(SINK, `destination, not ${RECORDS}`)]],
    ["the record's destination planned as another project's", set(SINK, { destination:
      "logging.googleapis.com/projects/other-project-1/locations/zz-offline1/buckets/vtv-records" }),
    [refused(SINK, `destination, not ${RECORDS}`)]],
    ["the record's destination written as the right text, ordered after no bucket", (p) => Object.assign(written(p,
      SINK), { destination: { constant_value: planned(p, SINK).destination } }),
    [refused(SINK, `destination, not ${RECORDS}`)]],
    ["the record's destination also referencing another resource", (p) => Object.assign(written(p, SINK), {
      destination: { references: ["var.project_id", "var.region", `${RECORDS}.bucket_id`, RECORDS,
        "google_logging_project_bucket_config.app_logs"] } }), [refused(SINK, `destination, not ${RECORDS}`)]],
    ["the record's destination unknown, as a function of the bucket's id", (p) => {
      Object.assign(written(p, SINK), { destination: { references: [`${RECORDS}.id`, RECORDS] } });
      delete planned(p, SINK).destination;
    }, [refused(SINK, `destination, not ${RECORDS}`)]],
    ["the ops view's bucket unknown", (p) => void delete planned(p, VIEW).bucket,
      [refused(VIEW, `bucket, not ${OPS_RECORDS}`)]],
    ["the record's filter changed", set(SINK, { filter: "resource.type = \"cloud_run_job\"" }),
      [refused(SINK, "filter, not logging.json's")]],
    ["the record's sink disabled", set(SINK, { disabled: true }), [refused(SINK, "disabled")]],
    ["the record written by an account of its own", set(SINK, { custom_writer_identity: "serviceAccount:x" }),
      [refused(SINK, "a writer identity of its own")]],
    ["a sink keeping token URLs", set(APP_SINK, { exclusions: [] }), [refused(APP_SINK, NOT_TOKEN)]],
    ["a sink's token exclusion disabled", set(APP_SINK, { exclusions: [{ name: "vtv-token-urls", filter: token,
      disabled: true }] }), [refused(APP_SINK, NOT_TOKEN)]],
    ["a sink's one exclusion not the token URLs'", set(APP_SINK, { exclusions: [{ name: "vtv-token-urls",
      filter: "httpRequest.requestUrl : \"tokn=\"", disabled: false }] }), [refused(APP_SINK, NOT_TOKEN)]],
    ["a sink dropping break-glass records too", set(SINK, { exclusions: [{ name: "vtv-token-urls", filter: token,
      disabled: false }, { name: "x", filter: "protoPayload.serviceName = \"secretmanager.googleapis.com\"",
      disabled: false }] }), [refused(SINK, NOT_TOKEN)]],
    ["a third sink with no token exclusion", (p) => add(p, "google_logging_project_sink", {}, { exclusions: [] }),
      [refused("google_logging_project_sink.x", "google_logging_project_sink, not on logging.json"),
        refused("google_logging_project_sink.x", NOT_TOKEN)]],
    ["the app logs left in _Default", gone(APP_EXCLUSION), [refused(APP_EXCLUSION, "on logging.json, not planned")]],
    ["the app logs routed narrower than _Default drops them", set(APP_SINK, { filter:
      "resource.type = \"cloud_run_revision\"" }), [refused(APP_SINK, "filter, not logging.json's")]],
    ["token URLs kept in _Default", gone(TOKEN), [refused(TOKEN, "on logging.json, not planned")]],
    ["the token exclusion disabled", set(TOKEN, { disabled: true }), [refused(TOKEN, "disabled")]],
    ["the token exclusion under another filter", set(TOKEN, { filter: "httpRequest.requestUrl : \"x\"" }),
      [refused(TOKEN, "filter, not logging.json's")]],
    ["the ops view showing every entry", set(VIEW, { filter: "SOURCE(\"projects/offline-google-ci\")" }),
      [refused(VIEW, "filter, not logging.json's")]],
    ["the ops view on the app bucket", (p) => Object.assign(written(p, VIEW), { bucket: { references:
      ["google_logging_project_bucket_config.app_logs.id", "google_logging_project_bucket_config.app_logs"] } }),
    [refused(VIEW, `bucket, not ${OPS_RECORDS}`)]],
    ["no ops view", gone(VIEW), [refused(VIEW, "on logging.json, not planned")]],
  ])("refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });
});

/**
 * P9's file half and P7 on our ClamAV image's two files (PT-10a8, ADR-0218 Decision 5): each case is the repository's
 * file with one change, or the owner's list with one entry changed.
 */
describe("P9 and P7, our ClamAV image's files", () => {
  const edited = (file: string, change: (text: string) => string): Lists => ({ ...LISTS,
    read: (path) => (path === file ? change(LISTS.read(path) ?? "") : LISTS.read(path)) });
  const conf = (from: string, to: string): Lists => edited(CONF, (text) => text.replace(from, to));
  const env = (from: string, to: string): Lists => edited(IMAGE, (text) => text.replace(from, to));
  const p9 = (file: string, problem: string): string => `P9 ${file}: ${problem}`;

  it("holds plan section 8.2's settings and the owner's, written once each, and passes them", () => {
    const text = LISTS.read(CONF) ?? "";
    const keys = text.split("\n").filter((line) => /^\w/.test(line)).map((line) => line.split(" ")[0]);
    expect(keys).toHaveLength(19);
    expect(new Set(keys).size).toBe(19);
    expect(text).not.toMatch(/^(?:User|LogFile)\b/m);
    expect(printed(GOOD)).toEqual([]);
  });

  it.each<[string, Lists, string[]]>([
    ["MaxFileSize 25M", conf("MaxFileSize 100M", "MaxFileSize 25M"), [p9(CONF, "MaxFileSize, not written as 100M")]],
    ["AlertBrokenMedia yes", conf("AlertBrokenMedia no", "AlertBrokenMedia yes"),
      [p9(CONF, "AlertBrokenMedia, not written as no")]],
    ["AlertExceedsMax no", conf("AlertExceedsMax yes", "AlertExceedsMax no"),
      [p9(CONF, "AlertExceedsMax, not written as yes")]],
    ["TCPAddr 0.0.0.0", conf("TCPAddr 127.0.0.1", "TCPAddr 0.0.0.0"), [p9(CONF, "TCPAddr, not written as 127.0.0.1")]],
    ["no LocalSocket", conf("LocalSocket /tmp/clamd.sock\n", ""),
      [p9(CONF, "LocalSocket, not written as /tmp/clamd.sock")]],
    ["a User line", conf("Foreground yes", "Foreground yes\nUser clamav"), [p9(CONF, "User, not a listed setting")]],
    ["a LogFile line", conf("Foreground yes", "Foreground yes\nLogFile /tmp/clamd.log"),
      [p9(CONF, "LogFile, not a listed setting")]],
    ["a setting written twice", conf("MaxQueue 100", "MaxQueue 100\nMaxQueue 100"),
      [p9(CONF, "MaxQueue, written more than once")]],
    ["a line that names no setting", conf("Foreground yes", "Foreground yes\nMax-Threads 20"),
      [p9(CONF, "a setting, not a listed setting")]],
    ["a time value other than the owner's", conf("ReadTimeout 120", "ReadTimeout 121"),
      [`P7 V31: ReadTimeout, not written as listed in ${CONF}`]],
    ["a time value left to ClamAV's default", conf("SelfCheck 600\n", ""),
      [`P7 V31: SelfCheck, not written in ${CONF}`]],
    ["a file that cannot be read", { ...LISTS, read: (path) => (path === IMAGE ? undefined : LISTS.read(path)) },
      [`P7 V31: CLAMD_STARTUP_TIMEOUT, not written in ${IMAGE}`,
        `P7 V32: CLAMAV_NO_FRESHCLAMD, not written in ${IMAGE}`,
        p9(IMAGE, "not a file of the repository"), p9(IMAGE, "CLAMAV_NO_MILTERD, not written as true"),
        p9(IMAGE, "CLAMAV_NO_FRESHCLAMD, not true: freshclam's daemon would start")]],
    ["freshclam's daemon on", env("CLAMAV_NO_FRESHCLAMD=true", "CLAMAV_NO_FRESHCLAMD=false"),
      [`P7 V32: CLAMAV_NO_FRESHCLAMD, not written as listed in ${IMAGE}`,
        p9(IMAGE, "CLAMAV_NO_FRESHCLAMD, not true: freshclam's daemon would start")]],
    ["the entrypoint's own wait", env(" CLAMD_STARTUP_TIMEOUT=180", ""),
      [`P7 V31: CLAMD_STARTUP_TIMEOUT, not written in ${IMAGE}`]],
    ["another setting in the image", env("CLAMAV_NO_MILTERD=true", "CLAMAV_NO_MILTERD=true FRESHCLAM_CHECKS=24"),
      [p9(IMAGE, "FRESHCLAM_CHECKS, not a listed setting")]],
  ])("refuses %s", (_, lists, refusals) => {
    expect(printed(GOOD, SCHEMA, lists)).toEqual(refusals);
  });

  const REAL = LISTS.approved as Record<string, unknown>[];
  const first = REAL.findIndex((e) => e.address === `file:${CONF}`);
  const changed = (change: Record<string, unknown>): Lists => ({ ...LISTS,
    approved: REAL.map((e, i) => (i === first ? { ...e, ...change } : e)) });
  const wait = REAL.findIndex((e) => e.address === `file:${IMAGE}` && e.path === "CLAMD_STARTUP_TIMEOUT");
  const unlisted = (lists: Lists, index: number): Lists => ({ ...lists, approved: REAL.filter((_, i) => i !== index) });
  it.each<[string, Lists, string[]]>([
    ["an owner's setting with no entry", { ...LISTS, approved: REAL.filter((_, i) => i !== first) },
      [`P7 ${CONF}: ReadTimeout, an owner's setting written, not listed`]],
    ["an entry on a setting that is the CTO's", changed({ path: "TCPAddr" }),
      [`P7 V31: TCPAddr, not an owner's setting of ${CONF}`, `P7 ${CONF}: ReadTimeout, an owner's setting written, ` +
        "not listed"]],
    ["an entry of another kind", changed({ kind: "fixed" }), ["P7 V31: a file's entry of a kind other than value",
      `P7 ${CONF}: ReadTimeout, an owner's setting written, not listed`]],
    ["an entry whose key is no setting's", changed({ path: "Read-Timeout" }),
      ["P7 V31: a key other than a setting's", `P7 ${CONF}: ReadTimeout, an owner's setting written, not listed`]],
    // Neither written nor listed, ClamAV's own default would apply unseen.
    ["an owner's setting neither written nor listed", unlisted(conf("ReadTimeout 120\n", ""), first),
      [`P7 ${CONF}: ReadTimeout, an owner's setting not written`]],
    ["the entrypoint's wait neither written nor listed", unlisted(env(" CLAMD_STARTUP_TIMEOUT=180", ""), wait),
      [`P7 ${IMAGE}: CLAMD_STARTUP_TIMEOUT, an owner's setting not written`]],
  ])("refuses %s", (_, lists, refusals) => {
    expect(printed(GOOD, SCHEMA, lists)).toEqual(refusals);
  });
});

describe("the engine as CI runs it", () => {
  const run = (plan: unknown, ...args: string[]): { status: number | null; out: string } => {
    const dir = mkdtempSync(join(tmpdir(), "pt10a2-"));
    try {
      writeFileSync(join(dir, "plan.json"), typeof plan === "string" ? plan : JSON.stringify(plan));
      writeFileSync(join(dir, "schema.json"), JSON.stringify(SCHEMA));
      const files = args.length > 0 ? args.map((arg) => arg.replace(/^@/, `${dir}/`)) : [`${dir}/plan.json`,
        `${dir}/schema.json`];
      const ran = spawnSync(process.execPath, [ENGINE, ...files], { cwd: REPO, encoding: "utf8" });
      return { status: ran.status, out: `${ran.stdout}${ran.stderr}` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("runs by type stripping, passing the good plan and refusing a bad one with exit 1", () => {
    expect(run(GOOD)).toEqual({ status: 0,
      out: "Policies passed: P1, P2, P3, P4, P5, P6, P7, P8, P9, P10, P11, P12, P13, P14, P15, P16, P17.\n" });
    const domain = bad((p) => (p.variables.domain = { value: "app.example.org" }));
    expect(run(domain)).toEqual({ status: 1,
      out: `Refused: ${CERT_UNNAMED}\nRefused: P12 var.domain: not the fixture's fixed fake value\n` });
  });

  it("refuses a file that is not JSON with a fixed line, quoting none of it", () => {
    const cut = '{"variables":{"domain":{"value":"app.example.org"}}';
    expect(run(cut)).toEqual({ status: 1, out: "Refused: not a plan's JSON\n" });
    const schema = run(GOOD, "@plan.json", "@plan.json.x");
    expect(schema).toEqual({ status: 1, out: "Refused: not a provider schema's JSON\n" });
    // The plan is read first: with neither readable, the line names the plan (PT-10a4, ADR-0215).
    expect(run(cut, "@plan.json", "@plan.json.x")).toEqual({ status: 1, out: "Refused: not a plan's JSON\n" });
    expect(run(GOOD, "@plan.json").status).toBe(2);
  });

  // PT-10a14 (ADR-0221 Decision 1): `--real` third, alone, reads a plan of real inputs; CI's call is unchanged.
  const ALL = "P1, P2, P3, P4, P5, P6, P7, P8, P9, P10, P11, P12, P13, P14, P15, P16, P17";
  const USAGE = "Usage: node infra/policy/check-plan.ts <plan.json> <schema.json> [--real] | --fields <schema.json>\n";
  it("passes a plan of real inputs with --real alone, and refuses CI's fixture so, exit 1", () => {
    expect(run(realPlan(), "@plan.json", "@schema.json", "--real")).toEqual({ status: 0,
      out: `Policies passed on a real plan: ${ALL}.\n` });
    expect(run(realPlan())).toEqual({ status: 1, out: REAL_IN_CI.map((line) => `Refused: ${line}\n`).join("") });
    expect(run(GOOD, "@plan.json", "@schema.json", "--real")).toEqual({ status: 1,
      out: CHANGED.map((name) => `Refused: P12 var.${name}: ${FAKE}\n`).join("") });
  });

  it.each([["--rea"], ["--REAL"], ["real"], ["--real=1"], ["--real", "--real"], ["--fields"]])(
    "refuses %s after the plan and the schema with exit 2, the usage line alone", (...extra) => {
      expect(run(realPlan(), "@plan.json", "@schema.json", ...extra)).toEqual({ status: 2, out: USAGE });
    });

  it("refuses --real anywhere but third, and with the field list, exit 2", () => {
    expect(run(realPlan(), "--real", "@plan.json", "@schema.json")).toEqual({ status: 2, out: USAGE });
    expect(run(realPlan(), "@plan.json", "--real")).toEqual({ status: 2, out: USAGE });
    expect(run(realPlan(), "--fields", "@schema.json", "--real")).toEqual({ status: 2, out: USAGE });
  });

  it("prints the field list schema-fields.json holds, from the schema", () => {
    const fields = readFileSync(join(REPO, "infra/policy/schema-fields.json"), "utf8");
    expect(run(GOOD, "--fields", "@schema.json")).toEqual({ status: 0, out: fields });
  });

  it("imports only node: built-ins and its own JSON lists", () => {
    const imports = [...readFileSync(join(REPO, ENGINE), "utf8").matchAll(/^import .* from (.*);$/gm)];
    const json = (file: string): string => `"${file}" with { type: "json" }`;
    expect(imports.map(([, from]) => from)).toEqual(['"node:fs"', '"node:url"', json("../approved-values.json"),
      json("./apis.json"), json("./iam.json"), json("./inputs.json"), json("./jobs.json"), json("./logging.json"),
      json("./monitoring.json"), json("./not-time.json"),
      json("./resource-types.json"), json("./schema-fields.json"), json("./secrets.json"), json("./time-fields.json"),
      json("./web-env.json")]);
  });

  it("lists the APIs apis.tf enables", () => {
    const code = readFileSync(join(REPO, "infra/tofu/apis.tf"), "utf8");
    const enabled = [...code.matchAll(/"([a-z]+\.googleapis\.com)"/g)];
    const listed: unknown = JSON.parse(readFileSync(join(REPO, "infra/policy/apis.json"), "utf8"));
    expect(enabled.map(([, api]) => api)).toEqual(listed);
  });
});

describe("the negative fragments", () => {
  const folder = join(__dirname, "negative");
  const fragments = readdirSync(folder);

  it("are fragments alone, each naming the one rule that must refuse it", () => {
    expect(fragments).toEqual(expect.arrayContaining(["ca-fourth-reader.tf.fragment", "channel-literal.tf.fragment",
      "database-url.tf.fragment", "log-match.tf.fragment", "second-database.tf.fragment", "second-entrance.tf.fragment",
      "timeouts.tf.fragment", "token-urls-kept.tf.fragment", "trigger.tf.fragment", "uptime-check.tf.fragment",
      "public-dns-zone.tf.fragment", "second-dns-record.tf.fragment"]));
    for (const name of fragments) {
      expect(name).toMatch(/^[a-z][a-z-]*\.tf\.fragment$/);
      const [first = ""] = readFileSync(join(folder, name), "utf8").split("\n");
      const rule = /^# Refused by (P\d+)\.$/.exec(first)?.[1] ?? "";
      expect(`${name}: ${rule in RULES}`).toBe(`${name}: true`);
    }
  });
});

/** A written or planned block of the web service (PT-10a10). */
type Block = Record<string, unknown>;
type Part = "configuration" | "plan";
const PARTS: Part[] = ["configuration", "plan"];
/** A written block's name is an expression, a planned one's a string. */
const nameOf = (block: Block): unknown =>
  typeof block.name === "object" && block.name !== null ? (block.name as Block).constant_value : block.name;
/** The web service's template, as written or as planned. */
function webTemplate(plan: Plan, part: Part): Block {
  const template = part === "plan" ? plan.resource_changes.find((c) => c.address === WEB0)?.change.after.template :
    plan.configuration.root_module.resources.find((r) => r.address === WEB)?.expressions.template;
  return (template as Block[] | undefined)?.[0] ?? {};
}
const containers = (plan: Plan, part: Part): Block[] => (webTemplate(plan, part).containers ?? []) as Block[];
const container = (plan: Plan, name: string, part: Part): Block =>
  containers(plan, part).find((c) => nameOf(c) === name) ?? {};
const envList = (plan: Plan, name: string, part: Part): Block[] => (container(plan, name, part).env ?? []) as Block[];
const envEntry = (plan: Plan, name: string, part: Part): Block =>
  envList(plan, "web", part).find((e) => nameOf(e) === name) ?? {};
/** A plain environment entry, as written or as planned. */
const plainEnv = (name: string, value: string, part: Part): Block => part === "plan" ?
  { name, value, value_source: [] } : { name: { constant_value: name }, value: { constant_value: value } };
const sets = (part: Part, value: unknown): unknown => (part === "plan" ? value : { constant_value: value });
/** The web container's environment names, from web-env.json. */
const WEB_ENV_NAMES = [...webEnvList.plain, ...Object.keys(webEnvList.secrets)];
/** A refusal of P14 for the service, written and planned. */
const p14 = (problem: string): string[] => [`P14 ${WEB}: ${problem}`, `P14 ${WEB0}: ${problem}`];
const p9 = (problem: string): string[] => [`P9 ${WEB}: ${problem}`, `P9 ${WEB0}: ${problem}`];

describe("the web service and its sidecar (PT-10a10)", () => {
  it("passes the good plan, its service as ADR-0219 writes it", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(containers(GOOD, "plan").map(nameOf)).toEqual(["web", "clamav"]);
    expect(envList(GOOD, "web", "plan").map(nameOf).sort()).toEqual([...WEB_ENV_NAMES].sort());
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the service planned with workloads off", (p) => (p.variables.workloads = { value: false }),
      ["P1 google_cloud_run_v2_service: 1 planned with workloads off, not none",
        ...[MIGRATE, OPS, CHECKS].map((a) => `P1 ${a}: 1 planned with workloads off, not none`),
        ...ENTRANCE.map((a) => `P4 ${a}: 1 planned with workloads off, not none`),
        ...[RUNS, VIEWS].map((a) => `P6 ${a}: 1 planned with workloads off, not none`), ALERTS_OFF, ...COUNTERS_OFF]],
    ["no service planned with workloads on",
      (p) => (p.resource_changes = p.resource_changes.filter((c) => c.address !== WEB0)),
      ["P1 google_cloud_run_v2_service: 0 planned with workloads on, not exactly one"]],
    ["workloads planned as a string", (p) => (p.variables.workloads = { value: "false" }),
      ["P1 var.workloads: not planned true or false", "P12 var.workloads: not the fixture's fixed fake value"]],
  ])("P1 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a command written on the web container", (p) => (container(p, "web", "configuration").command =
      { constant_value: ["node", "server.js"] }), [`P3 ${WEB}: command on the web image, not its own entrypoint`]],
    ["args planned on the web container", (p) => (container(p, "web", "plan").args = ["--inspect"]),
      [`P3 ${WEB0}: args on the web image, not its own entrypoint`]],
    ["the web image written as a constant", (p) => (container(p, "web", "configuration").image =
      { constant_value: "example.invalid/web:latest" }),
    [`P3 ${WEB}: the web container's image, not var.web_image alone`,
      `P11 ${WEB}: the web container's image, not its own image input alone`]],
    ["a job of the web image with a command", (p) => add(p, "google_cloud_run_v2_job",
      { template: [{ template: [{ containers: [{ image: { references: ["var.web_image"] }, command: {} }] }] }] },
      { template: [{ template: [{ service_account: WEB_ACCOUNT, containers: [{ image: "x" }] }] }] }),
    ["P1 google_cloud_run_v2_job.x: a Cloud Run job not on jobs.json",
      "P3 google_cloud_run_v2_job.x: command on the web image, not its own entrypoint",
      "P6 google_cloud_run_v2_job.x: a Cloud Run resource no account is listed for",
      "P11 google_cloud_run_v2_job.x: a container's image, not its own image input alone",
      "P11 google_cloud_run_v2_job.x: a container's image, not by digest in the project's own registry repository"]],
  ])("P3 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it.each<[string, (plan: Plan) => void, string]>([
    ["an account known only after apply", (p) => {
      const c = p.resource_changes.find((r) => r.address === WEB0);
      if (c) Object.assign(c.change, { after_unknown: { template: [{ service_account: true }] } });
    }, "a Cloud Run resource whose account is not known when planned"],
    ["the operator's account", (p) => (webTemplate(p, "plan").service_account =
      WEB_ACCOUNT.replace("vtv-web-run", "vtv-ops-job")),
    "a Cloud Run resource not running as its own account on iam.json"],
    ["an account of another project", (p) => (webTemplate(p, "plan").service_account =
      WEB_ACCOUNT.replace("offline-google-ci", "another-project")),
    "a Cloud Run resource not running as its own account on iam.json"],
  ])("P6 refuses %s", (_, change, problem) => {
    expect(printed(bad(change))).toEqual([`P6 ${WEB0}: ${problem}`]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["KEEP_ALIVE_TIMEOUT other than V2", (p) => PARTS.forEach((part) =>
      (envEntry(p, "KEEP_ALIVE_TIMEOUT", part).value = sets(part, "600000"))),
    ["P7 V2: KEEP_ALIVE_TIMEOUT, not written as listed", `P7 ${WEB0}: KEEP_ALIVE_TIMEOUT, not planned as listed`]],
    ["KEEP_ALIVE_TIMEOUT left out", (p) => PARTS.forEach((part) => {
      const web = container(p, "web", part);
      web.env = (web.env as Block[]).filter((e) => nameOf(e) !== "KEEP_ALIVE_TIMEOUT");
    }), ["P7 V2: KEEP_ALIVE_TIMEOUT, not written on the web container",
      `P7 ${WEB0}: KEEP_ALIVE_TIMEOUT, not planned on the web container`,
      ...p14("KEEP_ALIVE_TIMEOUT, on web-env.json, not set")]],
    ["the sidecar's startup period other than V5", (p) => {
      (container(p, "clamav", "configuration").startup_probe as Block[])[0]!.period_seconds = { constant_value: 10 };
      (container(p, "clamav", "plan").startup_probe as Block[])[0]!.period_seconds = 10;
    }, [`P7 V5: ${STARTUP}.period_seconds of clamav, not written as the listed constant`,
      `P7 ${WEB0}: ${STARTUP}.period_seconds of clamav, not planned as listed`]],
  ])("P7 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("P7 refuses a liveness probe, written or planned, and a readiness probe", () => {
    const probe = bad((p) => {
      container(p, "web", "configuration").liveness_probe = [{ tcp_socket: [{ port: { constant_value: 3000 } }] }];
      container(p, "web", "plan").liveness_probe = [{ failure_threshold: 3, initial_delay_seconds: 0,
        period_seconds: 10, timeout_seconds: 1, tcp_socket: [{ port: 3000 }] }];
    });
    // Its period is V4's, absent: Google's own. Its other time fields have no entry, so it is refused.
    expect(printed(probe)).toEqual(["failure_threshold", "initial_delay_seconds", "timeout_seconds"]
      .map((f) => `P7 ${WEB0}: ${LIVENESS}.${f}, a time field planned, not listed`));
    const period = bad((p) => {
      container(p, "clamav", "configuration").liveness_probe = [{ period_seconds: { constant_value: 10 } }];
    });
    expect(printed(period)).toEqual([`P7 V6: ${LIVENESS}.period_seconds of clamav, written, but listed absent`]);
    const readiness = bad((p) => {
      container(p, "web", "plan").readiness_probe = [{ failure_threshold: 3, period_seconds: 10,
        success_threshold: 1, timeout_seconds: 1, http_get: [{ path: "/api/ready", port: 3000 }] }];
    });
    expect(printed(readiness).length).toBeGreaterThan(0);
    const prefix = `P7 ${WEB0}: template.containers.readiness_probe.`;
    expect(printed(readiness).every((r) => r.startsWith(prefix))).toBe(true);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a port on the sidecar", (p) => {
      container(p, "clamav", "configuration").ports = [{ container_port: { constant_value: 3310 } }];
      container(p, "clamav", "plan").ports = [{ container_port: 3310 }];
    }, p9("ports on the ClamAV container")],
    ["freshclam's daemon set on the sidecar", (p) => {
      container(p, "clamav", "configuration").env = [plainEnv("CLAMAV_NO_FRESHCLAMD", "false", "configuration")];
      container(p, "clamav", "plan").env = [plainEnv("CLAMAV_NO_FRESHCLAMD", "false", "plan")];
    }, p9("env on the ClamAV container")],
    ["the sidecar's image by tag", (p) => {
      container(p, "clamav", "configuration").image = { constant_value: "clamav/clamav:1.4" };
      container(p, "clamav", "plan").image = "clamav/clamav:1.4";
    }, [`P9 ${WEB}: the ClamAV container's image, not var.clamav_image alone`,
      `P9 ${WEB0}: the ClamAV container's image, not var.clamav_image by digest`,
      `P11 ${WEB}: the clamav container's image, not its own image input alone`,
      `P11 ${WEB0}: the clamav container's image, not by digest in the project's own registry repository`]],
    ["a command on the sidecar", (p) => {
      container(p, "clamav", "configuration").command = { constant_value: ["clamd"] };
      container(p, "clamav", "plan").command = ["clamd"];
    }, p9("command on the ClamAV container")],
    ["the web container not waiting", (p) => PARTS.forEach((part) => delete container(p, "web", part).depends_on),
      p9("the web container, not waiting for the ClamAV container alone")],
    ["clamd looked for off the instance", (p) => PARTS.forEach((part) =>
      (envEntry(p, "CLAMAV_HOST", part).value = sets(part, "clamav.internal"))), p9("CLAMAV_HOST, not 127.0.0.1")],
    ["a third container", (p) => PARTS.forEach((part) => containers(p, part).push(
      { name: sets(part, "proxy"), image: part === "plan" ? "x" : { references: ["var.clamav_image"] } })),
    [...p9("containers other than the web and ClamAV containers, once"),
      `P11 ${WEB}: a container's image, not its own image input alone`,
      `P11 ${WEB0}: a container's image, not by digest in the project's own registry repository`]],
    ["the sidecar's probe on another port", (p) => PARTS.forEach((part) => {
      const probe = (container(p, "clamav", part).startup_probe as Block[])[0]!;
      probe.tcp_socket = [{ port: sets(part, 3311) }];
    }), p9("the ClamAV container's startup probe, not TCP on 3310")],
    ["args on the sidecar", (p) => {
      container(p, "clamav", "configuration").args = { constant_value: ["--debug"] };
      container(p, "clamav", "plan").args = ["--debug"];
    }, p9("args on the ClamAV container")],
    ["a volume on the sidecar", (p) => {
      container(p, "clamav", "configuration").volume_mounts = [{ mount_path: { constant_value: "/etc/clamav" } }];
      container(p, "clamav", "plan").volume_mounts = [{ mount_path: "/etc/clamav", name: "conf" }];
    }, p9("volume_mounts on the ClamAV container")],
    ["the web container waiting for itself", (p) => PARTS.forEach((part) =>
      (container(p, "web", part).depends_on = sets(part, ["web"]))),
    p9("the web container, not waiting for the ClamAV container alone")],
    ["the web container waiting for another as well", (p) => PARTS.forEach((part) =>
      (container(p, "web", part).depends_on = sets(part, ["clamav", "proxy"]))),
    p9("the web container, not waiting for the ClamAV container alone")],
  ])("P9 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("P9 refuses a planned sidecar image equal to an image input not by digest", () => {
    const tag = bad((p) => {
      p.variables.clamav_image = { value: "ci.invalid/clamav:1.4" };
      container(p, "clamav", "plan").image = "ci.invalid/clamav:1.4";
    });
    expect(printed(tag).filter((r) => r.startsWith("P9"))).toEqual(
      [`P9 ${WEB0}: the ClamAV container's image, not var.clamav_image by digest`]);
  });

  const OWNERS = LISTS.approved as Record<string, unknown>[];
  const V2 = OWNERS.find((e) => e.id === "V2") ?? {};
  const { value: _value, ...UNVALUED } = V2;
  it.each<[string, Record<string, unknown>]>([
    ["of kind absent", { ...UNVALUED, kind: "absent", google: "Node's own 5000 ms" }],
    ["on another path", { ...V2, path: "name" }],
  ])("P7 refuses the V2 entry %s", (_, entry) => {
    const lists = { ...LISTS, approved: [...OWNERS.filter((e) => e !== V2), entry] };
    expect(printed(GOOD, SCHEMA, lists))
      .toContain("P7 V2: an environment setting's entry of a kind or path other than value");
  });

  it("P7 refuses KEEP_ALIVE_TIMEOUT neither written nor listed", () => {
    const lists = { ...LISTS, approved: OWNERS.filter((e) => e !== V2) };
    const left = bad((p) => PARTS.forEach((part) => {
      const web = container(p, "web", part);
      web.env = (web.env as Block[]).filter((e) => nameOf(e) !== "KEEP_ALIVE_TIMEOUT");
    }));
    expect(printed(left, SCHEMA, lists).filter((r) => r.startsWith("P7")))
      .toEqual(["P7 env:web/KEEP_ALIVE_TIMEOUT: an owner's setting neither written nor listed"]);
    expect(printed(GOOD, SCHEMA, lists).filter((r) => r.startsWith("P7")))
      .toEqual(["P7 env:web/KEEP_ALIVE_TIMEOUT: an owner's setting written, not listed"]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["KEEP_ALIVE_TIMEOUT as 0, which Next.js ignores", (p) => PARTS.forEach((part) =>
      (envEntry(p, "KEEP_ALIVE_TIMEOUT", part).value = sets(part, "0"))),
    [`P10 ${WEB}: KEEP_ALIVE_TIMEOUT, not written as whole milliseconds above 0`,
      `P10 ${WEB0}: KEEP_ALIVE_TIMEOUT, not planned as whole milliseconds above 0`]],
    ["KEEP_ALIVE_TIMEOUT in seconds, which Next.js reads as 620 ms", (p) => PARTS.forEach((part) =>
      (envEntry(p, "KEEP_ALIVE_TIMEOUT", part).value = sets(part, "620s"))),
    [`P10 ${WEB}: KEEP_ALIVE_TIMEOUT, not written as whole milliseconds above 0`,
      `P10 ${WEB0}: KEEP_ALIVE_TIMEOUT, not planned as whole milliseconds above 0`]],
    ["KEEP_ALIVE_TIMEOUT on the sidecar", (p) => PARTS.forEach((part) =>
      (container(p, "clamav", part).env = [plainEnv("KEEP_ALIVE_TIMEOUT", "620000", part)])),
    [...p9("env on the ClamAV container"),
      `P10 ${WEB}: KEEP_ALIVE_TIMEOUT, set on a container other than the web service's web container`,
      `P10 ${WEB0}: KEEP_ALIVE_TIMEOUT, set on a container other than the web service's web container`]],
  ])("P10 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change)).filter((r) => !r.startsWith("P7"))).toEqual(refusals);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a session length set", (p) => PARTS.forEach((part) =>
      envList(p, "web", part).push(plainEnv("SESSION_TTL_SECONDS", "3600", part))),
    p14("SESSION_TTL_SECONDS, not on web-env.json")],
    ["the log level set", (p) => PARTS.forEach((part) =>
      envList(p, "web", part).push(plainEnv("LOG_LEVEL", "debug", part))),
      p14("LOG_LEVEL, not on web-env.json")],
    ["a name mistyped", (p) => PARTS.forEach((part) => {
      envEntry(p, "CLAMAV_HOST", part).name = sets(part, "CLAMAV_HOSTNAME");
    }), [...p9("CLAMAV_HOST, not 127.0.0.1"), `P14 ${WEB}: CLAMAV_HOST, on web-env.json, not set`,
      `P14 ${WEB}: CLAMAV_HOSTNAME, not on web-env.json`, `P14 ${WEB0}: CLAMAV_HOST, on web-env.json, not set`,
      `P14 ${WEB0}: CLAMAV_HOSTNAME, not on web-env.json`]],
    ["a name a production start needs left out", (p) => PARTS.forEach((part) => {
      const web = container(p, "web", part);
      web.env = (web.env as Block[]).filter((e) => nameOf(e) !== "APP_BASE_URL");
    }), p14("APP_BASE_URL, on web-env.json, not set")],
    ["a name set twice", (p) => PARTS.forEach((part) =>
      envList(p, "web", part).push(plainEnv("SMTP_TLS", "implicit", part))), p14("SMTP_TLS, set more than once")],
    ["a secret as a plain value", (p) => PARTS.forEach((part) => {
      Object.assign(envEntry(p, "SESSION_SECRET", part), plainEnv("SESSION_SECRET", "x", part));
    }), p14("SESSION_SECRET, not from session-secret by a version's number alone")],
    ["a plain name from a secret", (p) => PARTS.forEach((part) => {
      const entry = envEntry(p, "SMTP_HOST", part);
      entry.value_source = envEntry(p, "SMTP_USER", part).value_source;
      if (part === "configuration") delete entry.value;
    }), p14("SMTP_HOST, not a plain value")],
  ])("P14 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change)).filter((r) => !r.startsWith("P2") && !r.startsWith("P7"))).toEqual(refusals);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the database's URL from another container", (p) => {
      const ref = (part: Part): Block =>
        ((envEntry(p, "DATABASE_URL", part).value_source as Block[])[0]!.secret_key_ref as Block[])[0]!;
      ref("configuration").secret = { references: ['google_secret_manager_secret.this["database-url-ops"].secret_id',
        'google_secret_manager_secret.this["database-url-ops"]', "google_secret_manager_secret.this"] };
      ref("plan").secret = "database-url-ops";
    }, p14("DATABASE_URL, not from database-url-web by a version's number alone")],
    ["the latest version", (p) => {
      const ref = (part: Part): Block =>
        ((envEntry(p, "MFA_SECRET_KEY", part).value_source as Block[])[0]!.secret_key_ref as Block[])[0]!;
      ref("configuration").version = { constant_value: "latest" };
      ref("plan").version = "latest";
    }, p14("MFA_SECRET_KEY, not from mfa-secret-key by a version's number alone")],
    ["a secret planned with a value beside its reference", (p) => {
      envEntry(p, "SESSION_SECRET", "plan").value = "x";
    }, [`P14 ${WEB0}: SESSION_SECRET, not from session-secret by a version's number alone`]],
    ["a name not written as a constant", (p) => {
      envEntry(p, "SMTP_TLS", "configuration").name = { references: ["var.smtp_tls"] };
    }, [`P14 ${WEB}: SMTP_TLS, on web-env.json, not set`,
      `P14 ${WEB}: a name not written as one, not on web-env.json`]],
  ])("P14 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change)).filter((r) => r.startsWith("P14"))).toEqual(refusals);
  });

  it("lists only names the web app reads, every name a production start needs, and the web account's secrets", () => {
    const schema = new Set([...Object.keys(serverEnvSchema.shape), "KEEP_ALIVE_TIMEOUT"]);
    expect(WEB_ENV_NAMES.filter((n) => !schema.has(n))).toEqual([]);
    expect(Object.keys(webEnvList.secrets).sort()).toEqual([...secrets.env].sort());
    const granted = iam.bindings["vtv-web-run"]["roles/secretmanager.secretAccessor"];
    // Each secret the web app reads by name, and the database server's CA, its file (ADR-0228).
    expect([...Object.values(webEnvList.secrets), "database-server-ca"].map((c) =>
      `google_secret_manager_secret.this["${c}"]`).sort()).toEqual([...granted].sort());
    const startup = readFileSync(join(REPO, "apps/web/src/lib/startup.ts"), "utf8");
    const needed = /const PRODUCTION_SETTINGS = \[([^\]]*)\]/.exec(startup)?.[1]?.match(/"[A-Z_]+"/g) ?? [];
    expect(needed.length).toBe(4);
    expect(needed.map((n) => n.slice(1, -1)).filter((n) => !WEB_ENV_NAMES.includes(n))).toEqual([]);
  });

  it("sets KEEP_ALIVE_TIMEOUT as the installed Next.js reads it: whole milliseconds, ignored at 0", () => {
    const next = createRequire(join(REPO, "apps/web/package.json"));
    const template = readFileSync(next.resolve("next/dist/build/utils.js"), "utf8");
    expect(template).toContain("let keepAliveTimeout = parseInt(process.env.KEEP_ALIVE_TIMEOUT, 10)");
    expect(template.replace(/\s+/g, " ")).toContain("Number.isNaN(keepAliveTimeout) || " +
      "!Number.isFinite(keepAliveTimeout) || keepAliveTimeout < 0 ) { keepAliveTimeout = undefined");
    const start = readFileSync(next.resolve("next/dist/server/lib/start-server.js"), "utf8");
    expect(start.replace(/\s+/g, " ")).toContain("if (keepAliveTimeout) { server.keepAliveTimeout = keepAliveTimeout;");
    const v2 = String(envEntry(GOOD, "KEEP_ALIVE_TIMEOUT", "plan").value);
    expect(String(parseInt(v2, 10))).toBe(v2);
    expect(parseInt(v2, 10)).toBe(620_000);
  });
});

/** A load balancer resource as written, or its one instance as planned (PT-10a11). */
function lb(plan: Plan, address: string, part: Part): Block {
  if (part === "plan") return plan.resource_changes.find((c) => c.address === `${address}[0]`)?.change.after ?? {};
  return plan.configuration.root_module.resources.find((r) => r.address === address)?.expressions ?? {};
}
/** Sets `field` on a resource as written (a constant) and as planned. */
const both = (address: string, field: string, value: unknown) => (p: Plan): void =>
  PARTS.forEach((part) => void (lb(p, address, part)[field] = sets(part, value)));
/** P4's refusal of a field, written and planned. */
const p4 = (address: string, field: string, value: unknown): string[] => [
  `P4 ${address}: ${field}, not written as ${String(value)}`,
  `P4 ${address}[0]: ${field}, not planned as ${String(value)}`];
const never = (address: string, field: string): string => `P4 ${address}: ${field}, written or planned`;
const wired = (address: string, field: string, target: string): string =>
  `P4 ${address}: ${field}, not written as ${target}'s alone`;
const global = (type: string): string => `P13 ${type}.x: ${type}, global, not the network's or the entrance's (Q5(a))`;

describe("the load balancer (PT-10a11)", () => {
  it("passes the good plan, its entrance as ADR-0219 writes it", () => {
    expect(printed(GOOD)).toEqual([]);
    expect([lb(GOOD, RULE_443, "plan").port_range, lb(GOOD, RULE_80, "plan").port_range]).toEqual(["443", "80"]);
    expect(lb(GOOD, BACKEND, "plan")).toMatchObject({ enable_cdn: false, load_balancing_scheme: "EXTERNAL_MANAGED",
      log_config: [{ enable: false }], security_policy: null, custom_request_headers: null });
    expect(lb(GOOD, REDIRECT, "plan").default_url_redirect).toEqual([{ host_redirect: null, https_redirect: true,
      path_redirect: null, prefix_redirect: null, redirect_response_code: null, strip_query: false }]);
    expect(lb(GOOD, WEB, "plan")).toMatchObject({ default_uri_disabled: true, invoker_iam_disabled: true });
    // Every global resource of the entrance plans no place of its own; the NEG alone is regional (Q5(a)).
    const placed = ENTRANCE.filter((a) => ["region", "location", "zone"].some((k) => k in lb(GOOD, a, "plan")));
    expect(placed).toEqual([NEG]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the run.app address on", both(WEB, "default_uri_disabled", false), p4(WEB, "default_uri_disabled", true)],
    ["the invoker check on", both(WEB, "invoker_iam_disabled", false), p4(WEB, "invoker_iam_disabled", true)],
    ["ingress from everywhere", both(WEB, "ingress", "INGRESS_TRAFFIC_ALL"),
      p4(WEB, "ingress", "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER")],
    ["a NEG of another kind", both(NEG, "network_endpoint_type", "INTERNET_FQDN_PORT"),
      p4(NEG, "network_endpoint_type", "SERVERLESS")],
    ["the classic load balancer", both(BACKEND, "load_balancing_scheme", "EXTERNAL"),
      p4(BACKEND, "load_balancing_scheme", "EXTERNAL_MANAGED")],
    ["a CDN", both(BACKEND, "enable_cdn", true), p4(BACKEND, "enable_cdn", false)],
    ["the load balancer's logging on", (p) => {
      (lb(p, BACKEND, "configuration").log_config as Block[])[0]!.enable = { constant_value: true };
      (lb(p, BACKEND, "plan").log_config as Block[])[0]!.enable = true;
    }, p4(BACKEND, "log_config.enable", false)],
    ["a policy allowing old ciphers", both(TLS, "profile", "COMPATIBLE"), p4(TLS, "profile", "MODERN")],
    ["TLS 1.0", both(TLS, "min_tls_version", "TLS_1_0"), p4(TLS, "min_tls_version", "TLS_1_2")],
    ["TLS early data", both(HTTPS, "tls_early_data", "STRICT"), p4(HTTPS, "tls_early_data", "DISABLED")],
    ["443 on another port", both(RULE_443, "port_range", "8443"), p4(RULE_443, "port_range", "443")],
    ["80 on another port", both(RULE_80, "port_range", "8080"), p4(RULE_80, "port_range", "80")],
    ["port 80 serving the backend", (p) => (lb(p, RULE_80, "configuration").target = lb(p, RULE_443,
      "configuration").target), [wired(RULE_80, "target", HTTP)]],
    ["port 80 naming a backend service", (p) => (lb(p, RULE_80, "configuration").backend_service =
      { constant_value: "x" }), [never(RULE_80, "backend_service")]],
    ["the redirect map with a backend", (p) => (lb(p, REDIRECT, "configuration").default_service =
      lb(p, MAP, "configuration").default_service), [never(REDIRECT, "default_service")]],
    ["a redirect to another host", (p) => {
      (lb(p, REDIRECT, "plan").default_url_redirect as Block[])[0]!.host_redirect = "elsewhere.example.com";
    }, [never(REDIRECT, "default_url_redirect.host_redirect")]],
    ["the HTTPS map routing by path", (p) => (lb(p, MAP, "configuration").path_matcher = [{ name:
      { constant_value: "x" } }]), [never(MAP, "path_matcher")]],
    ["a request header added by the HTTPS map", (p) => (lb(p, MAP, "configuration").header_action =
      [{ request_headers_to_add: [{ header_name: { constant_value: "X-A" } }] }]), [never(MAP, "header_action")]],
    ["a request header added by the redirect map", (p) => (lb(p, REDIRECT, "plan").header_action =
      [{ request_headers_to_add: [{ header_name: "X-A", header_value: "b", replace: true }] }]),
    [never(REDIRECT, "header_action")]],
    ["a Cloud Armor policy on the backend (V11)", (p) => (lb(p, BACKEND, "configuration").security_policy =
      { constant_value: "x" }), [never(BACKEND, "security_policy")]],
    ["a request header of the backend's own", (p) => (lb(p, BACKEND, "plan").custom_request_headers = ["X-A: b"]),
      [never(BACKEND, "custom_request_headers")]],
    ["a CDN's settings written", (p) => (lb(p, BACKEND, "configuration").cdn_policy = [{}]),
      [never(BACKEND, "cdn_policy")]],
    ["IAP on the backend, its client secret planned", (p) => (lb(p, BACKEND, "plan").iap = [{ enabled: true,
      oauth2_client_id: "id", oauth2_client_secret: "not-a-secret" }]), [never(BACKEND, "iap")]],
    ["a security setting with a key on the backend", (p) => (lb(p, BACKEND, "configuration").security_settings =
      [{ aws_v4_authentication: [{ access_key: { constant_value: "not-a-key" } }] }]),
    [never(BACKEND, "security_settings")]],
    ["a second backend", (p) => {
      const written = lb(p, BACKEND, "configuration").backend as Block[];
      written.push(structuredClone(written[0] ?? {}));
    }, [wired(BACKEND, "backend.group", NEG), `P4 ${BACKEND}: not exactly one backend`]],
    ["the NEG's link as a constant", (p) => {
      (lb(p, BACKEND, "configuration").backend as Block[])[0]!.group = { constant_value: "x" };
    }, [wired(BACKEND, "backend.group", NEG)]],
    ["a certificate map", (p) => (lb(p, HTTPS, "plan").certificate_map = "x"), [never(HTTPS, "certificate_map")]],
    ["a certificate for another name", (p) => {
      (lb(p, CERT, "configuration").managed as Block[])[0]!.domains = { constant_value: ["elsewhere.example.com"] };
    }, [CERT_UNNAMED]],
    ["an internal address", (p) => (lb(p, ADDRESS, "configuration").address_type = { constant_value: "INTERNAL" }),
      [never(ADDRESS, "address_type")]],
    ["an App Engine NEG", (p) => (lb(p, NEG, "configuration").app_engine = [{}]), [never(NEG, "app_engine")]],
    ["the NEG routing to a revision's tag", (p) => {
      (lb(p, NEG, "configuration").cloud_run as Block[])[0]!.tag = { constant_value: "x" };
    }, [never(NEG, "cloud_run.tag")]],
    ["the NEG routing by a URL mask", (p) => void ((lb(p, NEG, "plan").cloud_run as Block[])[0]!.url_mask = "/<s>"),
      [never(NEG, "cloud_run.url_mask")]],
    ["a URL map not the entrance's", (p) => add(p, "google_compute_url_map", {}, {}),
      ["P4 google_compute_url_map.x: a google_compute_url_map not the entrance's"]],
    ["no load balancer with workloads on", (p) => (p.resource_changes = p.resource_changes.filter((c) =>
      !ENTRANCE.includes(c.address.replace("[0]", "")))),
    ENTRANCE.map((a) => `P4 ${a}: 0 planned with workloads on, not exactly one`)],
    ["a domain mapping", (p) => add(p, "google_cloud_run_domain_mapping", { location: REGION },
      { location: "zz-offline1" }), [notListed("google_cloud_run_domain_mapping"),
      "P4 google_cloud_run_domain_mapping.x: a domain mapping, a way in other than the load balancer"]],
    ["a backend bucket", (p) => add(p, "google_compute_backend_bucket", {}, { bucket_name: "x" }),
      [notListed("google_compute_backend_bucket"),
        "P4 google_compute_backend_bucket.x: a backend bucket, content served from storage",
        global("google_compute_backend_bucket")]],
  ])("P4 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  const invoker = "P4 google_cloud_run_v2_service_iam_member.x: an invoker binding on a Cloud Run service, whose " +
    "check is off";
  const iamType = "P6 google_cloud_run_v2_service_iam_member.x: google_cloud_run_v2_service_iam_member, an IAM type " +
    "P6 does not allow";
  it.each<[string, string, string[]]>([
    ["an allUsers invoker", "allUsers", ["P5 google_cloud_run_v2_service_iam_member.x: allUsers, a public member"]],
    ["the web account as invoker", `serviceAccount:${WEB_ACCOUNT}`, []],
  ])("P4 and P6 refuse %s: the invoker check is off, so no binding is needed", (_, member, more) => {
    const plan = bad((p) => add(p, "google_cloud_run_v2_service_iam_member", { member: { constant_value: member } },
      { member, role: "roles/run.invoker", name: "vtv-web" }));
    expect(printed(plan)).toEqual([notListed("google_cloud_run_v2_service_iam_member"), invoker, ...more, iamType]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a global internet NEG", (p) => add(p, "google_compute_global_network_endpoint_group", {}, {}),
      ["google_compute_global_network_endpoint_group"].flatMap((type) => [notListed(type), global(type)])],
    ["a Cloud Armor policy (V11)", (p) => add(p, "google_compute_security_policy", {}, {}),
      [notListed("google_compute_security_policy"), "P4 google_compute_security_policy.x: a Cloud Armor policy (V11)",
        global("google_compute_security_policy")]],
    ["the NEG in another region", (p) => (lb(p, NEG, "plan").region = "asia-northeast1"),
      [`P13 ${NEG}[0]: region, planned outside the region`]],
  ])("P13 refuses %s: global only for the network and the entrance (Q5(a))", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a client keep-alive other than V7", both(HTTPS, "http_keep_alive_timeout_sec", 1200),
      ["P7 V7: http_keep_alive_timeout_sec, not written as the listed constant",
        `P7 ${HTTPS}[0]: http_keep_alive_timeout_sec, not planned as listed`]],
    ["the redirect's keep-alive left to Google (V7b)", (p) => delete lb(p, HTTP, "configuration")
      .http_keep_alive_timeout_sec, ["P7 V7b: http_keep_alive_timeout_sec, left to Google's default, not written"]],
    ["a backend timeout written (V8)", (p) => (lb(p, BACKEND, "configuration").timeout_sec = { constant_value: 30 }),
      ["P7 V8: timeout_sec, written, but listed fixed"]],
    ["draining other than V8b", both(BACKEND, "connection_draining_timeout_sec", 0),
      ["P7 V8b: connection_draining_timeout_sec, not written as the listed constant",
        `P7 ${BACKEND}[0]: connection_draining_timeout_sec, not planned as listed`]],
    ["a retry policy (V9)", (p) => (lb(p, MAP, "configuration").default_route_action = [{ retry_policy:
      [{ num_retries: { constant_value: 1 } }] }]), [never(MAP, "default_route_action"),
      "P7 V9: default_route_action.retry_policy.num_retries, written, but listed absent"]],
    ["outlier detection (V10)", (p) => (lb(p, BACKEND, "configuration").outlier_detection = [{ base_ejection_time:
      [{ seconds: { constant_value: 30 } }] }]), [never(BACKEND, "outlier_detection"),
      "P7 V10: outlier_detection.base_ejection_time.seconds, written, but listed absent"]],
  ])("P7 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });
});

/** A job's inner template, as written or as planned, and its one container (PT-10a12). */
function jobTemplate(plan: Plan, job: string, part: Part): Block {
  const outer = part === "plan" ? plan.resource_changes.find((c) => c.address === `${job}[0]`)?.change.after.template :
    plan.configuration.root_module.resources.find((r) => r.address === job)?.expressions.template;
  return ((outer as Block[] | undefined)?.[0]?.template as Block[] | undefined)?.[0] ?? {};
}
const jobContainer = (plan: Plan, job: string, part: Part): Block =>
  ((jobTemplate(plan, job, part).containers ?? []) as Block[])[0] ?? {};
/** Sets a field of a job's template, its inner template or its container, written and planned. */
const onJob = (job: string, where: "outer" | "inner" | "container", field: string, value: unknown) =>
  (p: Plan): void => PARTS.forEach((part) => {
    const outer = part === "plan" ? p.resource_changes.find((c) => c.address === `${job}[0]`)?.change.after.template :
      p.configuration.root_module.resources.find((r) => r.address === job)?.expressions.template;
    const block = where === "outer" ? (outer as Block[])[0] ?? {} :
      where === "inner" ? jobTemplate(p, job, part) : jobContainer(p, job, part);
    block[field] = sets(part, value);
  });
const IMAGE_ID = `@sha256:${"0".repeat(64)}`;
/** Each workload resource, by its configuration's address: planned only with `workloads` on (C-17). */
const COUNTED = new Set(GOOD.configuration.root_module.resources
  .filter((r) => JSON.stringify((r as { count_expression?: unknown }).count_expression ?? {}).includes("var.workloads"))
  .map((r) => r.address));

describe("the migrate and ops jobs (PT-10a12)", () => {
  it("passes the good plan, its jobs as ADR-0220 writes them, and lists them as jobs.json does", () => {
    expect(printed(GOOD)).toEqual([]);
    for (const [job, listed] of Object.entries(jobList)) {
      const planned = GOOD.resource_changes.find((c) => c.address === `${job}[0]`)?.change.after ?? {};
      expect(planned.name).toBe(listed.name);
      expect(jobTemplate(GOOD, job, "plan").service_account)
        .toBe(WEB_ACCOUNT.replace("vtv-web-run", listed.account));
      expect(nameOf(jobContainer(GOOD, job, "plan"))).toBe(listed.container);
      const plain: string[] = "plain" in listed ? listed.plain : [];
      expect(((jobContainer(GOOD, job, "plan").env ?? []) as Block[]).map(nameOf))
        .toEqual([...plain, ...Object.keys(listed.secrets)]);
      expect(iam.accounts).toContain(listed.account);
      for (const container of Object.values(listed.secrets)) expect(secrets.containers).toContain(container);
      // The check job is given no secret (ADR-0230) and runs as the web account; that account's accessor bindings are
      // the web's, held by the web's own checks.
      if (job === CHECKS) {
        expect([listed.account, Object.keys(listed.secrets)]).toEqual(["vtv-web-run", []]);
        continue;
      }
      expect(iam.bindings[listed.account as keyof typeof iam.bindings]["roles/secretmanager.secretAccessor"])
        .toEqual(["database-server-ca", ...Object.values(listed.secrets)].map((c) =>
          `google_secret_manager_secret.this["${c}"]`));
    }
    // Each record's filter names its job, by the name jobs.json holds: vtv-records the migrate job's alone, and the
    // ops job's own record the ops job's alone (ADR-0217 Decision 2; ADR-0220, "Built in PT-10a12b").
    const filter = (sink: string): string => logging.sinks[sink as keyof typeof logging.sinks].filter.join(" ");
    expect(filter("google_logging_project_sink.records")).toContain(`job_name = "${jobList[MIGRATE].name}")`);
    expect(filter("google_logging_project_sink.records")).not.toContain(jobList[OPS].name);
    expect(filter("google_logging_project_sink.ops_records")).toBe(
      `resource.type = "cloud_run_job" AND resource.labels.job_name = "${jobList[OPS].name}"`);
  });

  it("passes CI's second plan, with workloads off and no workload planned (C-17)", () => {
    expect([...COUNTED].sort()).toEqual([WEB, MIGRATE, OPS, CHECKS, ...ENTRANCE, RUNS, VIEWS, ALERT, ...COUNTERS]
      .sort());
    const off = bad((p) => {
      p.variables.workloads = { value: false };
      p.resource_changes = p.resource_changes.filter((c) => !COUNTED.has(c.address.split("[")[0] ?? ""));
    });
    expect(printed(off)).toEqual([]);
    expect(printed(bad((p) => (p.variables.project_id = { value: false })))).toContain(
      "P12 var.project_id: not the fixture's fixed fake value");
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["no ops job with workloads on", (p) => (p.resource_changes = p.resource_changes.filter((c) => c.address !==
      `${OPS}[0]`)), [`P1 ${OPS}: 0 planned with workloads on, not exactly one`]],
    ["the ops job under another name, which the record's filter does not name", (p) => Object.assign(
      p.resource_changes.find((c) => c.address === `${OPS}[0]`)?.change.after ?? {}, { name: "vtv-ops" }),
    [`P1 ${OPS}[0]: name, not jobs.json's`]],
    ["two tasks", onJob(OPS, "outer", "task_count", 2), [`P1 ${OPS}[0]: template.task_count, not planned as 1`]],
    ["tasks in parallel", onJob(MIGRATE, "outer", "parallelism", 2),
      [`P1 ${MIGRATE}[0]: template.parallelism, not planned as 1`]],
    ["the migrate job unprotected from a destroy", (p) => Object.assign(p.resource_changes
      .find((c) => c.address === `${MIGRATE}[0]`)?.change.after ?? {}, { deletion_protection: false }),
    [`P1 ${MIGRATE}[0]: deletion_protection, not planned as true`]],
  ])("P1 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["args stored on the ops job", onJob(OPS, "container", "args", ["--organization", "x"]),
      [OPS, `${OPS}[0]`].map((a) => `P3 ${a}: args stored on a job's container, not its image's own`)],
    ["a command on the migrate job", onJob(MIGRATE, "container", "command", ["sh"]),
      [MIGRATE, `${MIGRATE}[0]`].map((a) => `P3 ${a}: command stored on a job's container, not its image's own`)],
    ["a second container on the ops job", (p) => PARTS.forEach((part) => {
      const inner = jobTemplate(p, OPS, part);
      inner.containers = [...(inner.containers as Block[]), { ...jobContainer(p, OPS, part), name: sets(part, "x") }];
    }), [OPS, `${OPS}[0]`].map((a) => `P3 ${a}: containers other than its one listed container`)],
  ])("P3 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change)).filter((r) => r.startsWith("P3"))).toEqual(refusals);
  });

  /** A sandbox on the ops job, or on the web service, written and planned, its one template holding `fields`. */
  const sandbox = (fields: (part: Part) => Block, web = false) => (p: Plan): void => PARTS.forEach((part) => {
    const template = web ? webTemplate(p, part) : jobTemplate(p, OPS, part);
    template.sandboxes = [{ templates: [{ name: sets(part, "side"), ...fields(part) }] }];
  });
  const p3 = (address: string, problem: string): string[] =>
    [address, `${address}[0]`].map((a) => `P3 ${a}: ${problem}`);
  const sandboxed = p3(OPS, "a sandbox, which no other rule reads");
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a sandbox running a Docker Hub image by tag", sandbox((part) =>
      ({ image: sets(part, "docker.io/library/busybox:latest") })), sandboxed],
    ["a sandbox's command", sandbox((part) => ({ image: sets(part, `${REGISTRY}/ops${IMAGE_ID}`),
      command: sets(part, ["sh", "-c", "env"]) })), sandboxed],
    ["a sandbox's banned environment name", sandbox((part) => ({ image: sets(part, `${REGISTRY}/ops${IMAGE_ID}`),
      env: [plainEnv("NODE_OPTIONS", "--require /x", part)] })), sandboxed],
    ["a sandbox's provider key as a plain value", sandbox((part) =>
      ({ env: [plainEnv("WAVESPEED_API_KEY", "x", part)] })), sandboxed],
    ["a sandbox on the web service", sandbox((part) => ({ image: sets(part, `${REGISTRY}/web${IMAGE_ID}`) }), true),
      p3(WEB, "a sandbox, which no other rule reads")],
    ["a container launching a sandbox", onJob(MIGRATE, "container", "sandbox_launcher", true),
      p3(MIGRATE, "sandbox_launcher on a container, which would launch a sandbox")],
    ["another workload's secret mounted as a volume", (p) => PARTS.forEach((part) => void (jobTemplate(p, OPS, part)
      .volumes = [{ name: sets(part, "x"), secret: [{ secret: sets(part, "session-secret") }] }])),
    // Since PT-11b5 the job's one volume is the CA's (ADR-0228), so another in its place is refused as not it.
    p3(OPS, "volumes, not the database server's CA alone, read-only by a version's number")],
  ])("P3 refuses %s: nothing runs or is mounted beside the listed containers (ADR-0220 Decision 9)",
    (_, change, refusals) => {
      expect(printed(bad(change)).filter((r) => r.startsWith("P3"))).toEqual(refusals);
    });

  const notOwn = "a Cloud Run resource not running as its own account on iam.json";
  it.each<[string, string, unknown, string]>([
    ["the migrate job running as the web account", MIGRATE, WEB_ACCOUNT, notOwn],
    ["the migrate job running as the ops job's account", MIGRATE, WEB_ACCOUNT.replace("vtv-web-run", "vtv-ops-job"),
      notOwn],
    ["the ops job running as the migrate job's account", OPS, WEB_ACCOUNT.replace("vtv-web-run", "vtv-migrate-job"),
      notOwn],
    ["the ops job with no account", OPS, undefined, "a Cloud Run resource without service_account"],
  ])("P6 refuses %s", (_, job, account, problem) => {
    const plan = bad((p) => {
      const inner = jobTemplate(p, job, "plan");
      if (account === undefined) delete inner.service_account;
      else inner.service_account = account;
    });
    expect(printed(plan)).toEqual([`P6 ${job}[0]: ${problem}`]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["ops retries other than V12", onJob(OPS, "inner", "max_retries", 3),
      ["P7 V12: template.template.max_retries, not written as the listed constant",
        `P7 ${OPS}[0]: template.template.max_retries, not planned as listed`]],
    ["an ops timeout other than V13", onJob(OPS, "inner", "timeout", "600s"),
      ["P7 V13: template.template.timeout, not written as the listed constant",
        `P7 ${OPS}[0]: template.template.timeout, not planned as listed`]],
    ["migrate retries left to Google's 3 (V14)", (p) => delete jobTemplate(p, MIGRATE, "configuration").max_retries,
      ["P7 V14: template.template.max_retries, left to Google's default, not written"]],
    ["a migrate timeout other than V15", onJob(MIGRATE, "inner", "timeout", "3600s"),
      ["P7 V15: template.template.timeout, not written as the listed constant",
        `P7 ${MIGRATE}[0]: template.template.timeout, not planned as listed`]],
    ["a start delayed by Google", onJob(OPS, "outer", "delay_execution", true),
      [`P7 ${OPS}: template.delay_execution, a time field written, not listed`,
        `P7 ${OPS}[0]: template.delay_execution, a time field planned, not listed`]],
    ["a startup probe on a job's container", onJob(MIGRATE, "container", "startup_probe", [{ period_seconds: 10 }]),
      [MIGRATE, `${MIGRATE}[0]`].map((a) => `P7 ${a}: a startup probe on a job's container, which no entry lists`)],
  ])("P7 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  const imaged = (image: string) => (p: Plan): void => void (jobContainer(p, OPS, "plan").image = image);
  const unregistered = `P11 ${OPS}[0]: the ops container's image, not by digest in the project's own registry ` +
    "repository";
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["an image by tag, :latest", imaged(`${REGISTRY}/ops:latest`), [unregistered]],
    ["a Docker Hub image", imaged(`docker.io/library/node${IMAGE_ID}`), [unregistered]],
    ["a short digest", imaged(`${REGISTRY}/ops@sha256:${"0".repeat(12)}`), [unregistered]],
    ["another project's registry path", imaged(`zz-offline1-docker.pkg.dev/other-project/vtv-images/ops${IMAGE_ID}`),
      [unregistered]],
    ["another region's registry path", imaged(`${REGISTRY.replace("zz-offline1", "asia-northeast1")}/ops${IMAGE_ID}`),
      [unregistered]],
    ["another repository of the project", imaged(`${REGISTRY.replace("vtv-images", "other")}/ops${IMAGE_ID}`),
      [unregistered]],
    ["a worker image in the registry", imaged(`${REGISTRY}/worker${IMAGE_ID}`),
      [`P11 ${OPS}[0]: the ops container's image, a worker's`]],
    ["an image not known when planned", (p) => delete jobContainer(p, OPS, "plan").image,
      [`P11 ${OPS}[0]: the ops container's image, not known when planned`]],
    ["the web service's sidecar by Docker Hub's path", (p) => (container(p, "clamav", "plan").image =
      `docker.io/clamav/clamav${IMAGE_ID}`),
    [`P11 ${WEB0}: the clamav container's image, not by digest in the project's own registry repository`]],
    ["the migrate job written with the ops image", (p) => (jobContainer(p, MIGRATE, "configuration").image =
      { references: ["var.ops_image"] }),
    [`P11 ${MIGRATE}: the migrate container's image, not its own image input alone`]],
    ["a reference to a worker's input", (p) => (jobContainer(p, OPS, "configuration").working_dir =
      { references: ["var.worker_image"] }), [`P11 ${OPS}: a reference to a worker's input`]],
    ["the registry not planned", (p) => (p.resource_changes = p.resource_changes.filter((c) =>
      c.address !== "google_artifact_registry_repository.images")),
    ["P11 google_artifact_registry_repository.images: no one repository, project and region planned"]],
  ])("P11 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change)).filter((r) => r.startsWith("P11"))).toEqual(refusals);
  });

  const secretEntry = (container: string, version: string, part: Part): Block => part === "plan" ?
    { name: "DATABASE_URL", value: "", value_source: [{ secret_key_ref: [{ secret: container, version }] }] } :
    { name: { constant_value: "DATABASE_URL" }, value_source: [{ secret_key_ref: [{
      secret: { references: [`google_secret_manager_secret.this["${container}"].secret_id`,
        `google_secret_manager_secret.this["${container}"]`, "google_secret_manager_secret.this"] },
      version: { references: [`var.secret_versions["${container}"]`, "var.secret_versions"] } }] }] };
  const jobEnv = (job: string, entries: (part: Part) => Block[]) => (p: Plan): void =>
    PARTS.forEach((part) => void (jobContainer(p, job, part).env = entries(part)));
  const p14 = (job: string, problem: string): string[] => [job, `${job}[0]`].map((a) => `P14 ${a}: ${problem}`);
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a plain DATABASE_URL on the ops job", jobEnv(OPS, (part) => [plainEnv("DATABASE_URL", "x", part)]),
      [`P2 ${OPS}[0]: DATABASE_URL, a secret's name as a plain value`, ...p14(OPS, "DATABASE_URL, not from " +
        "database-url-ops by a version's number alone")]],
    ["an extra name on the migrate job", jobEnv(MIGRATE, (part) => [secretEntry("database-url-migrate", "1", part),
      plainEnv("LOG_LEVEL", "debug", part)]), p14(MIGRATE, "LOG_LEVEL, not on jobs.json")],
    ["the advisory lock turned off on the migrate job (ADR-0192 Decision 3)", jobEnv(MIGRATE, (part) =>
      [secretEntry("database-url-migrate", "1", part), plainEnv("PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK", "1", part)]),
    [`P2 ${MIGRATE}[0]: PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK, a banned name as a plain value`,
      ...p14(MIGRATE, "PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK, not on jobs.json")]],
    ["the ops job reading the migrate job's secret", jobEnv(OPS, (part) =>
      [secretEntry("database-url-migrate", "1", part)]),
    p14(OPS, "DATABASE_URL, not from database-url-ops by a version's number alone")],
    ["the migrate job reading the latest version", jobEnv(MIGRATE, (part) =>
      [secretEntry("database-url-migrate", "latest", part)]),
    [`P14 ${MIGRATE}[0]: DATABASE_URL, not from database-url-migrate by a version's number alone`]],
    ["no DATABASE_URL on the ops job", jobEnv(OPS, () => []), p14(OPS, "DATABASE_URL, on jobs.json, not set")],
  ])("P2 and P14 refuse %s (C-10)", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });
});

/** A planned instance's values and a declared resource's expressions, by address (PT-10a12b). */
const plannedAt = (p: Plan, address: string): Record<string, unknown> =>
  p.resource_changes.find((c) => c.address === address)?.change.after ?? {};
const RUNNER = "user:runner@example.com";
const RUNNER_ROLE = "projects/offline-google-ci/roles/vtvOpsRunner";
const OPS_VIEW = "projects/offline-google-ci/locations/zz-offline1/buckets/vtv-ops-records/views/vtv-ops";
/** Adds a binding of `type` as `.x`, planned with `values`. */
const bindAt = (type: string, values: Record<string, unknown>) => (p: Plan): void => add(p, type, {}, values);

/**
 * Who may run the ops job and read its record (PT-10a12b, ADR-0220 "Built in PT-10a12b"; ADR-0206 Decision 4,
 * ADR-0207 Q1, C-16, C-23): P6 holds the runners' two bindings exactly, and P8 the run model, a negative case for
 * each line of ADR-0206 Decision 4.
 */
describe("the ops job's runners (PT-10a12b)", () => {
  it("passes the good plan: the runner role on the ops job and the ops view alone, for each runner once", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(plannedAt(GOOD, `${RUNS}[0]`)).toEqual({ condition: [], location: "zz-offline1", member: RUNNER,
      name: jobList[OPS].name, role: RUNNER_ROLE });
    expect(plannedAt(GOOD, `${VIEWS}[0]`)).toEqual({ condition: [{ description: null,
      expression: `resource.name == "${OPS_VIEW}"`, title: "vtv-ops view alone" }], member: RUNNER,
    project: "offline-google-ci", role: "roles/logging.viewAccessor" });
    expect(GOOD.resource_changes.filter((c) => /_iam_member$/.test(c.type) &&
      String(c.change.after.member).startsWith("user:")).map((c) => c.address)).toEqual([`${RUNS}[0]`, `${VIEWS}[0]`]);
  });

  const view = (condition: unknown) => (p: Plan): void => void (plannedAt(p, `${VIEWS}[0]`).condition = condition);
  const NOT_VIEW = `P6 ${VIEWS}[0]: roles/logging.viewAccessor, not conditioned to google_logging_log_view.ops alone`;
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the view accessor with no condition, every view of the project", view([]), [NOT_VIEW]],
    ["a condition naming another view", view([{ title: "x", description: null,
      expression: `resource.name == "${OPS_VIEW.replace("/views/vtv-ops", "/views/vtv-other")}"` }]), [NOT_VIEW]],
    ["a condition naming _Default's _AllLogs view", view([{ title: "x", description: null, expression:
      'resource.name == "projects/offline-google-ci/locations/global/buckets/_Default/views/_AllLogs"' }]),
    [NOT_VIEW]],
    ["a condition widened past the view", view([{ title: "x", description: null, expression:
      `resource.name == "${OPS_VIEW}" || resource.name.startsWith("projects/offline-google-ci/")` }]), [NOT_VIEW]],
    ["the view's bucket read, not its view", (p) => (plannedAt(p, `${VIEWS}[0]`).role = "roles/logging.viewer"),
      [`P6 ${VIEWS}[0]: roles/logging.viewer, not roles/logging.viewAccessor`]],
    ["the run permission with an expiry, not standing (ADR-0207 Q1)", (p) => (plannedAt(p, `${RUNS}[0]`).condition =
      [{ title: "x", description: null, expression: 'request.time < timestamp("2027-01-01T00:00:00Z")' }]),
    [`P6 ${RUNS}[0]: a binding with a condition, such as an expiry`]],
    ["the view given to someone not a runner", (p) => (plannedAt(p, `${VIEWS}[0]`).member = "user:b@example.com"),
      [`P6 ${VIEWS}[0]: a member not one of var.ops_runners`]],
    ["the runners' bindings planned with workloads off", (p) => (p.variables.workloads = { value: false }),
      [`P1 google_cloud_run_v2_service: 1 planned with workloads off, not none`,
        ...[MIGRATE, OPS, CHECKS].map((a) => `P1 ${a}: 1 planned with workloads off, not none`),
        ...ENTRANCE.map((a) => `P4 ${a}: 1 planned with workloads off, not none`),
        ...[RUNS, VIEWS].map((a) => `P6 ${a}: 1 planned with workloads off, not none`), ALERTS_OFF, ...COUNTERS_OFF]],
    ["a runner bound twice", (p) => {
      p.variables.ops_runners = { value: [RUNNER, "user:b@example.com"] };
      for (const at of [RUNS, VIEWS]) {
        const copy = structuredClone(p.resource_changes.find((c) => c.address === `${at}[0]`));
        if (copy !== undefined) p.resource_changes.push({ ...copy, address: `${at}[1]` });
      }
      plannedAt(p, `${VIEWS}[1]`).member = "user:b@example.com";
    }, [`P6 ${RUNS}[1]: a runner bound twice`, "P12 var.ops_runners: not the fixture's fixed fake value"]],
    ["a runner's binding destroyed or replaced", (p) => {
      const change = p.resource_changes.find((c) => c.address === `${RUNS}[0]`);
      if (change !== undefined) change.change.actions = ["delete", "create"];
    }, [`P6 ${RUNS}[0]: destroyed or replaced`]],
    ["the view binding in another project", (p) => (plannedAt(p, `${VIEWS}[0]`).project = "other-project-1"),
      [`P6 ${VIEWS}[0]: a binding in another project`]],
  ])("P6 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  const role = (permissions: string[]) => (p: Plan): void =>
    void (plannedAt(p, "google_project_iam_custom_role.ops_runner").permissions = permissions);
  const C16 = iam.roles.vtvOpsRunner;
  const ROLE_AT = "google_project_iam_custom_role.ops_runner";
  const notIam = `P6 ${ROLE_AT}: permissions not iam.json's`;
  const P8 = (address: string, problem: string): string => `P8 ${address}: ${problem}`;
  const secretX = "google_secret_manager_secret_iam_member.x";
  it.each<[string, string, (plan: Plan) => void, string[]]>([
    ["1, arguments only", "run.jobs.update in the role", role([...C16, "run.jobs.update"]),
      [notIam, P8(ROLE_AT, "run.jobs.update, updating, deleting or a policy's")]],
    ["1, arguments only", "run.jobs.delete in the role", role([...C16, "run.jobs.delete"]),
      [notIam, P8(ROLE_AT, "run.jobs.delete, updating, deleting or a policy's")]],
    ["1, arguments only", "run.jobs.setIamPolicy in the role", role([...C16, "run.jobs.setIamPolicy"]),
      [`P6 ${ROLE_AT}: run.jobs.setIamPolicy, a permission no account may hold`, notIam,
        P8(ROLE_AT, "run.jobs.setIamPolicy, updating, deleting or a policy's")]],
    ["1, arguments only", "a permission that is not run.'s", role([...C16, "logging.views.access"]),
      [notIam, P8(ROLE_AT, "logging.views.access, not a run. permission")]],
    ["2, the ops job alone", "the runner role on the whole project", bindAt("google_project_iam_member",
      { project: "offline-google-ci", role: RUNNER_ROLE, member: RUNNER }),
    ["P6 google_project_iam_member.x: a project-level binding",
      P8("google_project_iam_member.x", "a person bound on the project beyond the ops view")]],
    ["2, the ops job alone", "the runner binding on another job", (p) =>
      (plannedAt(p, `${RUNS}[0]`).name = "vtv-other-job"),
    [`P6 ${RUNS}[0]: not on google_cloud_run_v2_job.ops`, P8(`${RUNS}[0]`, "a runner on another job")]],
    ["3, not the migrate job", "a runner on the migrate job", bindAt("google_cloud_run_v2_job_iam_member",
      { location: "zz-offline1", name: jobList[MIGRATE].name, role: RUNNER_ROLE, member: RUNNER }),
    ["P6 google_cloud_run_v2_job_iam_member.x: google_cloud_run_v2_job_iam_member, not at the address iam.json lists",
      P8("google_cloud_run_v2_job_iam_member.x", "a person bound on the migrate job")]],
    ["3, not the accounts", "a runner acting as the ops account", bindAt("google_service_account_iam_member",
      { role: "roles/iam.serviceAccountUser", member: RUNNER }),
    [notListed("google_service_account_iam_member"), "P6 google_service_account_iam_member.x: " +
      "google_service_account_iam_member, an IAM type P6 does not allow",
    P8("google_service_account_iam_member.x", "a person bound on an account")]],
    ["4, no runner receives the credential", "a runner reading database-url-ops", bindAt(
      "google_secret_manager_secret_iam_member", { secret_id: "projects/offline-google-ci/secrets/database-url-ops",
        role: "roles/secretmanager.secretAccessor", member: RUNNER }),
    [`P6 ${secretX}: a member not a workload account on iam.json`,
      P8(secretX, "a person bound on a secret, so the credential")]],
    ["5, the database grants", "the ops account reading the migrate job's secret", bindAt(
      "google_secret_manager_secret_iam_member", { secret_id: "projects/offline-google-ci/secrets/" +
        "database-url-migrate", role: "roles/secretmanager.secretAccessor",
      member: `serviceAccount:${WEB_ACCOUNT.replace("vtv-web-run", "vtv-ops-job")}` }),
    [`P6 ${secretX}: roles/secretmanager.secretAccessor for vtv-ops-job on ` +
      'google_secret_manager_secret.this["database-url-migrate"], not on iam.json',
    P8(secretX, "the ops account bound beyond reading database-url-ops and database-server-ca")]],
    ["6, no scheduler or trigger", "a scheduler starting the ops job", bindAt("google_cloud_scheduler_job",
      { region: "zz-offline1", http_target: [{ uri: "https://run.googleapis.com/v2/vtv-ops-job:run" }] }),
    ["P1 google_cloud_scheduler_job.x: google_cloud_scheduler_job, a scheduler, trigger or event type"]],
    ["7, retries and timeout", "ops retries 3, not V12", onJob(OPS, "inner", "max_retries", 3),
      ["P7 V12: template.template.max_retries, not written as the listed constant",
        `P7 ${OPS}[0]: template.template.max_retries, not planned as listed`]],
    ["Q1, one or two people", "a third runner", (p) => (p.variables.ops_runners = { value: [RUNNER,
      "user:b@example.com", "user:c@example.com"] }),
    [`P6 ${RUNS}: 1 planned with workloads on, not one per runner`,
      `P6 ${VIEWS}: 1 planned with workloads on, not one per runner`,
      P8("var.ops_runners", "not one or two different people, each user:"),
      "P12 var.ops_runners: not the fixture's fixed fake value"]],
    ["Q1, one or two people", "a group: runner", (p) => {
      p.variables.ops_runners = { value: ["group:ops@example.com"] };
      for (const address of [`${RUNS}[0]`, `${VIEWS}[0]`]) plannedAt(p, address).member = "group:ops@example.com";
    }, [P8("var.ops_runners", "not one or two different people, each user:"),
      "P12 var.ops_runners: not the fixture's fixed fake value"]],
    ["2, the ops job alone", "a runner bound at the project level", bindAt("google_project_iam_member",
      { project: "offline-google-ci", role: "roles/run.developer", member: RUNNER }),
    ["P6 google_project_iam_member.x: a project-level binding",
      P8("google_project_iam_member.x", "a person bound on the project beyond the ops view")]],
    ["C-16, never widened", "a predefined role for a runner", (p) =>
      (plannedAt(p, `${RUNS}[0]`).role = "roles/run.invoker"),
    [`P6 ${RUNS}[0]: roles/run.invoker, not vtvOpsRunner`,
      P8(`${RUNS}[0]`, "roles/run.invoker, a predefined role for a runner, never widened")]],
    ["Q1, one or two people", "the same runner twice", (p) => (p.variables.ops_runners = { value: [RUNNER, RUNNER] }),
      [`P6 ${RUNS}: 1 planned with workloads on, not one per runner`,
        `P6 ${VIEWS}: 1 planned with workloads on, not one per runner`,
        P8("var.ops_runners", "not one or two different people, each user:"),
        "P12 var.ops_runners: not the fixture's fixed fake value"]],
    ["3, not the bucket", "a binding written from var.ops_runners, its member not known when planned", (p) =>
      add(p, "google_storage_bucket_iam_member", { bucket: { references: [`${BUCKET}.name`, BUCKET] },
        role: { constant_value: "roles/storage.objectViewer" }, member: { references: ["var.ops_runners"] } },
      { bucket: "x", role: "roles/storage.objectViewer" }),
    ["P6 google_storage_bucket_iam_member.x: a member not a workload account on iam.json",
      P8("google_storage_bucket_iam_member.x", "a person bound on the bucket")]],
    ["5, the database grants", "the ops account's own binding shared with a second member", (p) => {
      const values = plannedAt(p, "google_secret_manager_secret_iam_member.ops");
      values.members = [values.member, "serviceAccount:" + WEB_ACCOUNT];
    }, [P8("google_secret_manager_secret_iam_member.ops",
      "the ops account bound beyond reading database-url-ops and database-server-ca")]],
  ])("P8, line %s: refuses %s", (_, __, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("records line 1's other half, overrides beyond the arguments, as the owner's accepted residual risk", () => {
    // IAM cannot hold a run to its arguments (inferred): run.jobs.runWithOverrides also admits an environment, a task
    // count and a task timeout for that run. The owner accepted it for these runners alone (ADR-0207 Q1, PT-10 Q11).
    expect(C16).toEqual(["run.executions.get", "run.executions.list", "run.jobs.get", "run.jobs.run",
      "run.jobs.runWithOverrides", "run.operations.get"]);
    const adr = readFileSync(join(REPO, "docs/decisions/0220-the-migrate-and-ops-jobs-and-images-from-the-projects-" +
      "registry.md"), "utf8");
    const built = adr.slice(adr.indexOf("## Built in PT-10a12b")).replace(/\s+/g, " ");
    expect(built).toMatch(/^## Built in PT-10a12b/);
    for (const words of ["residual risk", "PT-10 Q11", "ADR-0207 Q1", "rotat"]) expect(built).toContain(words);
  });
});

/** An entry as the filters read it: each field's path and its value; `log_id` is the entry's log's id. */
type Entry = Record<string, string>;
/**
 * The filters' own part of Google's query language (PT-10a12b): `field = "v"`, `field = ("a" OR "b")`, `field : "v"`
 * (holds), `log_id("v")`, parentheses, AND and OR, OR binding tighter than AND, as Google's language has it.
 */
function matcher(filter: string): (entry: Entry) => boolean {
  const tokens = filter.match(/\(|\)|"(?:[^"\\]|\\.)*"|[=:]|[A-Za-z_][\w.]*/g) ?? [];
  let at = 0;
  const next = (): string => tokens[at++] ?? "";
  const peek = (): string => tokens[at] ?? "";
  const quoted = (): string => JSON.parse(next()) as string;
  const term = (): ((e: Entry) => boolean) => {
    if (peek() === "(") {
      next();
      const inner = all();
      next();
      return inner;
    }
    const field = next();
    if (field === "log_id") {
      next();
      const id = quoted();
      next();
      return (e) => e.log_id === id;
    }
    const op = next();
    const values: string[] = [];
    if (peek() === "(") {
      next();
      values.push(quoted());
      while (peek() === "OR") values.push((next(), quoted()));
      next();
    } else values.push(quoted());
    return (e) => values.some((v) => (op === "=" ? e[field] === v : (e[field] ?? "").includes(v)));
  };
  const any = (): ((e: Entry) => boolean) => {
    const parts = [term()];
    while (peek() === "OR") parts.push((next(), term()));
    return (e) => parts.some((part) => part(e));
  };
  const all = (): ((e: Entry) => boolean) => {
    const parts = [any()];
    while (peek() === "AND") parts.push((next(), any()));
    return (e) => parts.every((part) => part(e));
  };
  const whole = all();
  expect(at).toBe(tokens.length);
  return whole;
}

describe("the ops job's own record (PT-10a12b)", () => {
  const [OPS_SINK, SINK] = ["google_logging_project_sink.ops_records", "google_logging_project_sink.records"] as const;
  const RECORD_SINK = logging.sinks[SINK].filter;
  const job = (name: string, log: string): Entry =>
    ({ "resource.type": "cloud_run_job", "resource.labels.job_name": name, log_id: log });
  const audit = (service: string, type: string): Entry => ({ "resource.type": type,
    log_id: "cloudaudit.googleapis.com/data_access", "protoPayload.serviceName": service });
  /** Each kind of entry, and the buckets it must be kept in (vtv-app-logs keeps every Cloud Run entry 30 days). */
  const ENTRIES: [string, Entry, string[]][] = [
    ["an ops run's output", job("vtv-ops-job", "run.googleapis.com/stdout"), ["vtv-app-logs", "vtv-ops-records"]],
    ["an audit entry starting the ops job", { ...job("vtv-ops-job", "cloudaudit.googleapis.com/activity"),
      "protoPayload.serviceName": "run.googleapis.com" }, ["vtv-app-logs", "vtv-ops-records"]],
    ["a migrate run's output", job("vtv-migrate-job", "run.googleapis.com/stderr"), ["vtv-app-logs", "vtv-records"]],
    ["an audit entry changing the migrate job", { ...job("vtv-migrate-job", "cloudaudit.googleapis.com/activity"),
      "protoPayload.serviceName": "run.googleapis.com" }, ["vtv-app-logs", "vtv-records"]],
    ["a secret's value read", audit("secretmanager.googleapis.com", "audited_resource"), ["vtv-records"]],
    ["a pgaudit entry", audit("cloudsql.googleapis.com", "cloudsql_database"), ["vtv-records"]],
    ["another job's output", job("vtv-other-job", "run.googleapis.com/stdout"), ["vtv-app-logs"]],
    ["a web request", { "resource.type": "cloud_run_revision", log_id: "run.googleapis.com/requests" },
      ["vtv-app-logs"]],
    ["an ops entry whose URL holds a token", { ...job("vtv-ops-job", "run.googleapis.com/requests"),
      "httpRequest.requestUrl": "/x?token=y" }, []],
  ];
  const kept = (entry: Entry): string[] => Object.values(logging.sinks)
    .filter((sink) => matcher(sink.filter.join(" "))(entry) && !matcher(logging.tokenUrls.join(" "))(entry))
    .map((sink) => sink.name).sort();

  it("keeps each entry in exactly its buckets: none lost, none kept in both records, the view the ops job's", () => {
    for (const [what, entry, buckets] of ENTRIES) expect(`${what}: ${kept(entry).join()}`).toBe(`${what}: ${buckets}`);
    // PT-10a7's one record kept what the two now keep between them, each entry once.
    const old = '= ("vtv-migrate-job" OR "vtv-ops-job")';
    const before = matcher(RECORD_SINK.join(" ").replace('= "vtv-migrate-job"', old));
    for (const [what, entry] of ENTRIES) {
      const now = kept(entry).filter((name) => name !== "vtv-app-logs");
      const token = matcher(logging.tokenUrls.join(" "))(entry);
      expect(`${what}: ${now.length}`).toBe(`${what}: ${before(entry) && !token ? 1 : 0}`);
    }
    const shown = matcher(logging.views["google_logging_log_view.ops"].filter.join(" "));
    expect(ENTRIES.filter(([, e, buckets]) => buckets.includes("vtv-ops-records") && shown(e)).map(([what]) => what))
      .toEqual(["an ops run's output", "an audit entry starting the ops job"]);
    expect(logging.views["google_logging_log_view.ops"].bucket).toBe(OPS_RECORDS);
  });

  it("holds exactly two record buckets, each 7 years, unlocked and never destroyed by an apply", () => {
    expect(Object.entries(logging.buckets).filter(([, b]) => b.prevent).map(([a, b]) => [a, b.id])).toEqual([
      [OPS_RECORDS, "vtv-ops-records"], [LOG_BUCKETS[1], "vtv-records"]]);
    for (const bucket of [OPS_RECORDS, LOG_BUCKETS[1] ?? ""]) {
      expect(plannedAt(GOOD, bucket)).toMatchObject({ retention_days: 2557, locked: false, deletion_policy: "PREVENT",
        location: "zz-offline1" });
    }
    expect(plannedAt(GOOD, OPS_SINK).exclusions).toEqual(plannedAt(GOOD, SINK).exclusions);
  });

  const set = (address: string, values: Record<string, unknown>) => (p: Plan): void =>
    void Object.assign(plannedAt(p, address), values);
  const P16 = (address: string, problem: string): string => `P16 ${address}: ${problem}`;
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a third record bucket", bindAt("google_logging_project_bucket_config", { bucket_id: "vtv-records-3",
      location: "zz-offline1", locked: false, retention_days: 2557, deletion_policy: "PREVENT" }),
    ["P7 google_logging_project_bucket_config.x: locked, a time field planned, not listed",
      "P7 google_logging_project_bucket_config.x: retention_days, a time field planned, not listed",
      P16("google_logging_project_bucket_config.x", "google_logging_project_bucket_config, not on logging.json")]],
    ["the ops sink widened to the migrate job", set(OPS_SINK, { filter: "resource.type = \"cloud_run_job\" AND " +
      "resource.labels.job_name = (\"vtv-migrate-job\" OR \"vtv-ops-job\")" }),
    [P16(OPS_SINK, "filter, not logging.json's")]],
    ["vtv-records still holding the ops job", set(SINK, { filter: RECORD_SINK.join(" ")
      .replace('= "vtv-migrate-job"', '= ("vtv-migrate-job" OR "vtv-ops-job")') }),
    [P16(SINK, "filter, not logging.json's")]],
    ["the ops record kept 2556 days, not V29", set(OPS_RECORDS, { retention_days: 2556 }),
      [`P7 ${OPS_RECORDS}: retention_days, not planned as listed`]],
    ["the ops record locked", set(OPS_RECORDS, { locked: true }), [`P7 ${OPS_RECORDS}: locked, not planned as listed`,
      P16(OPS_RECORDS, "a locked bucket, or one not planned unlocked")]],
    ["the ops record destroyable by an apply", set(OPS_RECORDS, { deletion_policy: "DELETE" }),
      [P16(OPS_RECORDS, "deletion_policy, not PREVENT")]],
    ["the ops record keeping token URLs", set(OPS_SINK, { exclusions: [] }),
      [P16(OPS_SINK, "exclusions other than the token URLs' alone")]],
    ["the ops view back on vtv-records", (p) => Object.assign(p.configuration.root_module.resources.find((r) =>
      r.address === "google_logging_log_view.ops")?.expressions ?? {}, { bucket: { references: ["var.project_id",
      "var.region", `${LOG_BUCKETS[1] ?? ""}.bucket_id`, LOG_BUCKETS[1] ?? ""] } }),
    [P16("google_logging_log_view.ops", `bucket, not ${OPS_RECORDS}`)]],
  ])("refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });
});

/**
 * Real-plan mode (PT-10a14, ADR-0221): the good plan with every fake value of CI's fixture replaced by a placeholder
 * that is none of the fixture's values or shapes, and is still no real one: a project id that is no one's choice, the
 * owner's region of PT-10 Q13, hosts under the reserved `.test` name (RFC 6761), and digests of the image's name.
 * Each swap may be given one of the fixture's values instead, so the plan stays whole and P12 alone refuses it.
 * Since PT-10b3 the two alert recipients are swapped on their own, to near-fake hosts under `vtv-stg.notlocalhost`
 * (S2, S12): P17 refuses a recipient under `.test` in this mode, so the other hosts' `.test` would not do.
 */
interface Swap {
  project: string; region: string; host: string; runner: string; recipients: readonly [string, string];
  digest: (image: string) => string;
}
const PLACEHOLDER: Swap = { project: "vtv-stg-test1", region: "asia-northeast1", host: "vtv-stg.test",
  runner: "user:owner@vtv-stg.test", recipients: ["alerts@vtv-stg.notlocalhost", "alerts-2@vtv-stg.notlocalhost"],
  digest: (image) => createHash("sha256").update(image).digest("hex") };
function realPlan(swap: Partial<Swap> = {}): Plan {
  const s = { ...PLACEHOLDER, ...swap };
  const [runner, first, second] = ["\u0000", "\u0001", "\u0002"];
  return JSON.parse(JSON.stringify(GOOD).replaceAll("user:runner@example.com", runner)
    .replaceAll("alerts-2@example.com", second).replaceAll("alerts@example.com", first)
    .replaceAll("offline-google-ci", s.project).replaceAll("zz-offline1", s.region)
    .replaceAll("ZZ-OFFLINE1", s.region.toUpperCase()).replaceAll("example.com", s.host).replaceAll(runner, s.runner)
    .replaceAll(first, s.recipients[0]).replaceAll(second, s.recipients[1])
    .replace(/\/(\w+)@sha256:0{64}/g, (_, image: string) => `/${image}@sha256:${s.digest(image)}`)) as Plan;
}
const printedReal = (plan: unknown): string[] =>
  checkPlan(plan, SCHEMA, LISTS, "real").map((r) => `${r.rule} ${r.address}: ${r.problem}`);
/** The inputs whose fixture value is fake, in P12's order, and what real-plan mode says of each. */
const IMAGES_IN = ["checks_image", "clamav_image", "migrate_image", "ops_image", "web_image"];
const MAIL = ["email_from", "smtp_ehlo_name", "smtp_host"];
const CHANGED = ["alert_recipients", "checks_image", "clamav_image", "domain", "email_from", "migrate_image",
  "ops_image", "ops_runners", "project_id", "region", "smtp_ehlo_name", "smtp_host", "web_image"];
const FAKE = "a fake value or shape of CI's fixture";
const REAL_IN_CI = CHANGED.map((name) => `P12 var.${name}: not the fixture's fixed fake value`);
const fakeIn = (...names: string[]): string[] => names.sort().map((name) => `P12 var.${name}: ${FAKE}`);

describe("real-plan mode (PT-10a14)", () => {
  it("passes a plan of real inputs, holding none of the fixture's, which CI's mode refuses by fixture equality", () => {
    const real = realPlan();
    expect(JSON.stringify(real)).not.toMatch(/offline-google-ci|zz-offline1|example\.|\.invalid|0{64}|not-a-token/i);
    expect(printedReal(real)).toEqual([]);
    expect(printed(real)).toEqual(REAL_IN_CI);
    expect(printedReal(GOOD)).toEqual(fakeIn(...CHANGED));
  });

  it("passes a real plan with workloads off, and changes no rule but P12", () => {
    const off = realPlan();
    off.variables.workloads = { value: false };
    off.resource_changes = off.resource_changes.filter((c) => !COUNTED.has(c.address.split("[")[0] ?? ""));
    expect(printedReal(off)).toEqual([]);
    expect(printed(off).filter((line) => !line.startsWith("P12 "))).toEqual([]);
  });

  // The bootstrap's first apply (ADR-0221 Decision 4): off, no container is planned, so the image inputs may hold
  // the fixture's digests of zeros; on, the same digests are refused (the next case's table).
  it("passes digests of zeros with workloads off, and refuses them with workloads on", () => {
    const zeros = { digest: () => "0".repeat(64) };
    const off = realPlan(zeros);
    off.variables.workloads = { value: false };
    off.resource_changes = off.resource_changes.filter((c) => !COUNTED.has(c.address.split("[")[0] ?? ""));
    expect(printedReal(off)).toEqual([]);
    expect(printedReal(realPlan(zeros))).toEqual(fakeIn(...IMAGES_IN));
  });

  // What real-plan mode leaves alone (ADR-0221 Decision 2, "Reserved names"): the `.example` top-level name, a name
  // merely holding a refused one's letters, and a last label only ending in `invalid` or `localhost`.
  it.each<[string, Partial<Swap>, Record<string, string>]>([
    ["hosts under the reserved .example name", { host: "vtv-stg.example" }, {}],
    ["hosts under notexample.test", { host: "notexample.test" }, {}],
    ["mail names whose last label only ends in invalid or localhost", {}, { smtp_host: "smtp.vtv-stg.notinvalid",
      smtp_ehlo_name: "vtv-stg.notlocalhost", email_from: "noreply@vtv-stg.notlocalhost" }],
  ])("passes %s", (_, swap, values) => {
    const plan = realPlan(swap);
    for (const [name, value] of Object.entries(values)) plan.variables[name] = { value };
    expect(printedReal(plan)).toEqual([]);
  });

  it.each<[string, Partial<Swap>, string[]]>([
    ["the fixture's project id", { project: "offline-google-ci" }, fakeIn("project_id", ...IMAGES_IN)],
    ["a project id holding google, as Google refuses", { project: "vtv-google-stg1" }, fakeIn("project_id")],
    ["the fixture's region", { region: "zz-offline1" }, fakeIn("region", ...IMAGES_IN)],
    ["a region of the fixture's zz- shape", { region: "zz-other1" }, fakeIn("region")],
    ...["example.com", "example.net", "example.org", "mail.example.org", "ci.invalid", "localhost"].map(
      (host): [string, Partial<Swap>, string[]] => [`hosts under ${host}`, { host }, fakeIn("domain", ...MAIL)]),
    ["the fixture's runner", { runner: "user:runner@example.com" }, fakeIn("ops_runners")],
    ["a runner under example.com", { runner: "user:b@example.com" }, fakeIn("ops_runners")],
    ["the fixture's alert recipients (PT-10b3)", { recipients: ["alerts@example.com", "alerts-2@example.com"] },
      fakeIn("alert_recipients")],
    ["the fixture's digests of zeros", { digest: () => "0".repeat(64) }, fakeIn(...IMAGES_IN)],
    ["a digest of one digit repeated", { digest: () => "f".repeat(64) }, fakeIn(...IMAGES_IN)],
  ])("refuses %s, whole plans of it, by P12 alone", (_, swap, refusals) => {
    expect(printedReal(realPlan(swap))).toEqual(refusals);
  });

  it.each<[string, string, unknown]>([
    ["the fixture's sender", "email_from", "noreply@example.com"],
    ["the fixture's SMTP server", "smtp_host", "smtp.example.com"],
    ["the fixture's EHLO name", "smtp_ehlo_name", "app.example.com"],
    ["CI's dummy token", "smtp_ehlo_name", "offline-plan-not-a-token"],
    ["an image under ci.invalid", "migrate_image", `ci.invalid/migrate@sha256:${PLACEHOLDER.digest("x")}`],
  ])("refuses %s in one input", (_, name, value) => {
    const plan = realPlan();
    plan.variables[name] = { value };
    expect(printedReal(plan)).toEqual(fakeIn(name));
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["an input not planned", (p) => delete p.variables.email_from,
      ["P12 var.email_from: not planned as the kind of value its input takes"]],
    ["a number planned as a string", (p) => (p.variables.smtp_port = { value: "587" }),
      ["P12 var.smtp_port: not planned as the kind of value its input takes"]],
    ["a map with a key more", (p) => Object.assign(p.variables.secret_versions?.value ?? {}, { extra: "1" }),
      ["P12 var.secret_versions: a map whose keys are not the fixture's"]],
    ["an input not listed", (p) => {
      p.configuration.root_module.variables.worker_image = { type: "string", required: true };
      p.variables.worker_image = { value: "x" };
    }, ["P12 var.worker_image: an input not on inputs.json"]],
    ["an input with a default", (p) => (p.configuration.root_module.variables.domain = { type: "string",
      default: "app.vtv-stg.test", required: true }), ["P12 var.domain: a default"]],
  ])("refuses %s, as CI's mode does its own", (_, change, refusals) => {
    const plan = realPlan();
    change(plan);
    expect(printedReal(plan)).toEqual(refusals);
  });
});

/**
 * The monitoring types (PT-10b2, ADR-0223): the alert policy, the log-based metric and the notification channel are
 * admitted, with no place of their own, and every other monitoring type is refused as not listed, an uptime check and
 * a snooze included; the Monitoring API is the eleventh; and every time-like field of the three types is classified,
 * an alert's threshold, window and severity the owner's. No monitoring resource is declared before PT-10b3; P17, which
 * holds which and how many, and the uptime check and snooze as triggers, P2's `sensitive_labels` and P13's text are
 * PT-10b3 to PT-10b5's (the split at the row's seam, ADR-0223). Since PT-10b3 the uptime check and the snooze are
 * refused as triggers, and the channel alone is declared, P17's (the next suite).
 */
describe("the monitoring types (PT-10b2)", () => {
  const [POLICY, METRIC, CHANNEL] = ["google_monitoring_alert_policy", "google_logging_metric",
    "google_monitoring_notification_channel"];

  it.each(["google_monitoring_dashboard", "google_monitoring_group", "google_monitoring_slo",
    "google_monitoring_service", "google_monitoring_custom_service", "google_monitoring_metric_descriptor",
    "google_monitoring_monitored_project",
  ])("P1 refuses %s, not listed", (type) => {
    expect(printed(bad((p) => add(p, type, {}, {})))).toEqual([notListed(type)]);
  });

  // Since PT-10b3 (ADR-0223 Decision 2) an uptime check and a snooze are schedules, refused as triggers.
  it.each(["google_monitoring_uptime_check_config", "google_monitoring_snooze"])("P1 refuses %s as a trigger", (t) => {
    expect(printed(bad((p) => add(p, t, {}, {})))).toEqual([`P1 ${t}.x: ${t}, a scheduler, trigger or event type`]);
  });

  // Since PT-10b3 a channel at any address but the listed one, of any shape, is refused by P17 alone (the next
  // suite), since PT-10b4 a counter too, and since PT-10b5 a policy; P1 and P13 still admit the three types with no
  // place of their own.
  it("P1 and P13 admit the three types with no place; P17 refuses the stray channel, counter and policy", () => {
    const lines = printed(bad((p) => [POLICY, METRIC, CHANNEL].forEach((type) => add(p, type, {}, {}))));
    expect(lines.filter((line) => /^P1[3]? /.test(line))).toEqual([]);
    expect(lines).toEqual([...CHANNEL_ELSEWHERE, `P17 ${METRIC}.x: a counter not on monitoring.json`,
      `P17 ${METRIC}.x: count, not from var.workloads alone`, `P17 ${POLICY}.x: a policy not on monitoring.json`]);
  });

  // Since PT-10b4 the six counters are declared beside the channel; no policy before PT-10b7.
  it("declares the channel and the six counters in infra/tofu, in monitoring.tf, and no policy before PT-10b7", () => {
    const tofu = join(REPO, "infra/tofu");
    const files = readdirSync(tofu).filter((name) => name.endsWith(".tf"));
    const code = files.map((name) => readFileSync(join(tofu, name), "utf8")).join("\n");
    expect(code).not.toContain(`"${POLICY}"`);
    for (const type of [CHANNEL, METRIC]) {
      expect(files.filter((name) => readFileSync(join(tofu, name), "utf8").includes(`"${type}"`)))
        .toEqual(["monitoring.tf"]);
    }
    expect(code.split(`resource "${CHANNEL}"`).length).toBe(2);
    expect(code.split(`resource "${METRIC}"`).length).toBe(COUNTERS.length + 1);
  });

  it("enables the Monitoring API among the twelve, and refuses a plan without it", () => {
    const listed: unknown = JSON.parse(readFileSync(join(REPO, "infra/policy/apis.json"), "utf8"));
    expect(Array.isArray(listed) && listed.length === 12 && listed.includes("monitoring.googleapis.com")).toBe(true);
    const api = 'google_project_service.this["monitoring.googleapis.com"]';
    expect(printed(bad((p) => (p.resource_changes = p.resource_changes.filter((c) => c.address !== api)))))
      .toEqual(["P1 google_project_service: the API monitoring.googleapis.com, on apis.json but not enabled"]);
  });

  /** A policy with `path` written and planned, each block of it a list of one, no entry on the owner's list. */
  const THRESHOLD = "conditions.condition_threshold";
  const policy = (path: string, value: unknown) => (p: Plan): void => {
    const keys = path.split(".");
    const nest = (leaf: unknown): Record<string, unknown> => keys
      .reduceRight<Record<string, unknown>>((inner, key, i) => ({ [key]: i === keys.length - 1 ? leaf : [inner] }), {});
    add(p, POLICY, nest({ constant_value: value }), nest(value));
  };
  // Since PT-10b5 P17 also refuses the policy, not on monitoring.json.
  const unlisted = (path: string): string[] => [...["written", "planned"]
    .map((how) => `P7 ${POLICY}.x: ${path}, a time field ${how}, not listed`),
  `P17 ${POLICY}.x: a policy not on monitoring.json`];
  it.each<[string, string, unknown]>([
    ["a threshold", `${THRESHOLD}.threshold_value`, 0],
    ["a held duration", `${THRESHOLD}.duration`, "60s"],
    ["a window", `${THRESHOLD}.aggregations.alignment_period`, "300s"],
    ["what missing data means", `${THRESHOLD}.evaluation_missing_data`, "EVALUATION_MISSING_DATA_INACTIVE"],
    ["a count of series", `${THRESHOLD}.trigger.count`, 1],
    ["a forecast horizon", `${THRESHOLD}.forecast_options.forecast_horizon`, "3600s"],
    ["a severity", "severity", "ERROR"],
    ["an auto-close", "alert_strategy.auto_close", "1800s"],
    ["a notification rate", "alert_strategy.notification_rate_limit.period", "300s"],
  ])("P7 refuses %s written with no entry on the owner's list", (_, path, value) => {
    expect(printed(bad(policy(path, value)))).toEqual(unlisted(path));
    expect(RULES.P7).toContain("every alert threshold and severity");
  });

  it("holds every field but these on the owner's side: how series are aligned and compared, and deletion", () => {
    const reasons = notTime as Record<string, Record<string, string>>;
    const series = ["aggregations", "denominator_aggregations"].flatMap((block) =>
      ["cross_series_reducer", "group_by_fields", "per_series_aligner"].map((f) => `${THRESHOLD}.${block}.${f}`));
    expect(Object.keys(reasons[POLICY] ?? {}).sort()).toEqual([...series, ...["comparison", "denominator_filter",
      "filter"].map((f) => `${THRESHOLD}.${f}`), "deletion_policy"].sort());
    expect(Object.keys(reasons[METRIC] ?? {})).toEqual(["deletion_policy"]);
    expect(Object.keys(reasons[CHANNEL] ?? {})).toEqual(["deletion_policy", "force_delete"]);
  });

  it("classifies every time-like field of the three types, severity and auto-close by hand", () => {
    const [time, reasons] = [timeFields as Record<string, string[]>, notTime as Record<string, Record<string, string>>];
    const fields = LISTS.fields as Record<string, string[]>;
    for (const type of [POLICY, METRIC, CHANNEL]) {
      const flagged = (fields[type] ?? []).filter((path) => TIME_LIKE.test(path) && !path.startsWith("timeouts."));
      const sorted = [...(time[type] ?? []), ...Object.keys(reasons[type] ?? {})].filter((p) => TIME_LIKE.test(p));
      expect(`${type}: ${sorted.sort().join()}`).toBe(`${type}: ${flagged.join()}`);
    }
    expect(time[POLICY]).toEqual(expect.arrayContaining(["severity", "alert_strategy.auto_close"]));
    expect(["severity", "alert_strategy.auto_close"].filter((path) => TIME_LIKE.test(path))).toEqual([]);
  });
});

/**
 * The alert channels (PT-10b3, ADR-0223 Decision 8, "Built in PT-10b3"): P17.1. With `workloads` on, one email channel
 * per recipient of `var.alert_recipients`, by `count` from that input and `var.workloads` alone, its address from the
 * input and `count.index` alone and its texts as `monitoring.json` lists them; with it off, none. A literal address,
 * another kind, a second label, a credential and `for_each` are refused, and in real-plan mode a recipient under a
 * reserved or local name. P2 refuses `sensitive_labels`, and P13's text names the three types global. CI's two
 * recipients are under RFC 2606's `example.com`; real-mode placeholders under `vtv-stg.notlocalhost` (S12).
 */
describe("the alert channels (PT-10b3)", () => {
  const RECIPIENTS = ["alerts@example.com", "alerts-2@example.com"];
  const [ALERT0, ALERT1] = [`${ALERT}[0]`, `${ALERT}[1]`];
  const written = (p: Plan): Declared => {
    const found = p.configuration.root_module.resources.find((r) => r.address === ALERT);
    if (found === undefined) throw new Error("no channel declared");
    return found;
  };
  const planned = (p: Plan, address: string): Record<string, unknown> =>
    p.resource_changes.find((c) => c.address === address)?.change.after ?? {};
  const p17 = (address: string, ...problems: string[]): string[] => problems.map((x) => `P17 ${address}: ${x}`);

  it("passes the good plan: two channels, email, each address its own recipient's, the texts as listed", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(readFileSync(join(REPO, "infra/policy/inputs.json"), "utf8")).toContain(JSON.stringify(RECIPIENTS)
      .replaceAll(",", ", "));
    expect(GOOD.variables.alert_recipients).toEqual({ value: RECIPIENTS });
    expect([ALERT0, ALERT1].map((a) => planned(GOOD, a))).toEqual(RECIPIENTS.map((address, i) =>
      expect.objectContaining({ type: "email", labels: { email_address: address }, display_name: `vtv-alerts-${i + 1}`,
        enabled: true })));
    expect(written(GOOD).count_expression).toEqual({ references: ["var.workloads", "var.alert_recipients"] });
    expect(written(GOOD).expressions.labels).toEqual({ references: ["var.alert_recipients", "count.index"] });
  });

  it("lists texts with no address, link, template or domain, and no name of a person (C-9, S8)", () => {
    const listed: unknown = JSON.parse(readFileSync(join(REPO, "infra/policy/monitoring.json"), "utf8"));
    const channel = (listed as { channel: Record<string, string> }).channel;
    expect(channel).toEqual({ address: ALERT, type: "email", label: "email_address", display_name: "vtv-alerts-%d",
      description: "VTaVision alerts by email" });
    for (const value of [channel.display_name, channel.description]) {
      expect(value).not.toMatch(/@|:\/\/|\$\{|[a-z0-9-]+\.(?!example\b)[a-z]{2,}/i);
    }
  });

  it("names the three monitoring types global in P13's text (ADR-0223 Decision 7)", () => {
    expect(RULES.P13).toContain("the alert policy, log-based metric and notification channel among them");
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the channels planned with workloads off", (p) => {
      p.variables.workloads = { value: false };
      p.resource_changes = p.resource_changes.filter((c) => !COUNTED.has(c.address.split("[")[0] ?? "") ||
        c.address.startsWith(ALERT));
    }, [ALERTS_OFF]],
    ["one channel too few with workloads on", (p) => (p.resource_changes = p.resource_changes.filter((c) =>
      c.address !== ALERT1)), p17(ALERT, "1 planned with workloads on, not one per recipient")],
    ...["pubsub", "webhook_tokenauth", "slack", "sms"].map((type): [string, (plan: Plan) => void, string[]] =>
      [`the kind ${type}`, (p) => {
        written(p).expressions.type = { constant_value: type };
        planned(p, ALERT0).type = type;
      }, [...p17(ALERT, "type, not written as email"), ...p17(ALERT0, "type, not planned as email")]]),
    ["a literal address", (p) => (written(p).expressions.labels = { constant_value: { email_address: RECIPIENTS[0] } }),
      p17(ALERT, "labels, not from var.alert_recipients and count.index alone")],
    ["the first recipient for every channel", (p) => {
      written(p).expressions.labels = { references: ["var.alert_recipients[0]", "var.alert_recipients"] };
      planned(p, ALERT1).labels = { email_address: RECIPIENTS[0] };
    }, [...p17(ALERT, "labels, not from var.alert_recipients and count.index alone"),
      ...p17(ALERT1, "email_address, not its own recipient of var.alert_recipients")]],
    ["the recipients swapped", (p) => {
      planned(p, ALERT0).labels = { email_address: RECIPIENTS[1] };
      planned(p, ALERT1).labels = { email_address: RECIPIENTS[0] };
    }, [ALERT0, ALERT1].flatMap((a) => p17(a, "email_address, not its own recipient of var.alert_recipients"))],
    ["a credential in labels", (p) => (planned(p, ALERT0).labels = { email_address: RECIPIENTS[0], auth_token: "x" }),
      p17(ALERT0, "labels, not email_address alone")],
    ["for_each", (p) => {
      const declared = written(p);
      delete declared.count_expression;
      declared.for_each_expression = { references: ["var.alert_recipients"] };
    }, p17(ALERT, "for_each, which puts each key in an address",
      "count, not from var.workloads and var.alert_recipients alone")],
    ["count from the recipients alone, with workloads off too", (p) => (Object.assign(written(p),
      { count_expression: { references: ["var.alert_recipients"] } })),
    p17(ALERT, "count, not from var.workloads and var.alert_recipients alone")],
    ["a channel turned off", (p) => {
      written(p).expressions.enabled = { constant_value: false };
      planned(p, ALERT0).enabled = false;
    }, [...p17(ALERT, "enabled, written other than true"), ...p17(ALERT0, "enabled, planned false")]],
    ["user labels", (p) => {
      written(p).expressions.user_labels = { constant_value: { team: "ops" } };
      planned(p, ALERT0).user_labels = { team: "ops" };
    }, [...p17(ALERT, "user_labels, written"), ...p17(ALERT0, "user_labels, planned")]],
    ["a display name and a description not listed", (p) => {
      Object.assign(planned(p, ALERT1), { display_name: "vtv-alerts-1", description: "Mail" });
    }, p17(ALERT1, "display_name, not as monitoring.json lists it", "description, not as monitoring.json lists it")],
    ["a channel at another address", (p) => add(p, CHANNEL_TYPE, {}, {}), CHANNEL_ELSEWHERE],
    ["a count holding a constant beside the two references", (p) => (Object.assign(written(p),
      { count_expression: { constant_value: 2, references: ["var.workloads", "var.alert_recipients"] } })),
    p17(ALERT, "count, not from var.workloads and var.alert_recipients alone")],
    ["a channel planned alone at another address", (p) => {
      const copy = structuredClone(p.resource_changes.find((c) => c.address === ALERT0));
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: `module.m.${ALERT0}` });
    }, p17(`module.m.${ALERT0}`, `a channel other than ${ALERT}`)],
  ])("P17 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("P2 and P17 refuse sensitive_labels, written or planned set, and pass an empty block list", () => {
    const sensitive = [{ auth_token: "x", password: null, service_key: null }];
    expect(printed(bad((p) => (written(p).expressions.sensitive_labels = [{ auth_token: { constant_value: "x" } }]))))
      .toEqual([`P2 ${ALERT}: sensitive_labels, a value`, ...p17(ALERT, "sensitive_labels, written")]);
    expect(printed(bad((p) => (planned(p, ALERT0).sensitive_labels = sensitive))))
      .toEqual([`P2 ${ALERT0}: sensitive_labels, a value`, ...p17(ALERT0, "sensitive_labels, planned")]);
    expect(printed(bad((p) => (planned(p, ALERT0).sensitive_labels = [])))).toEqual([]);
  });

  const notRecipients = "P17 var.alert_recipients: not 1 to 16 different addresses, each name@host";
  it.each<[string, unknown]>([
    ["none", []],
    ["seventeen", Array.from({ length: 17 }, (_, i) => `alerts-${i}@example.com`)],
    ["one twice", [RECIPIENTS[0], RECIPIENTS[0]]],
    ["a principal's prefix", ["user:alerts@example.com", RECIPIENTS[1]]],
    ["a name with no host", ["alerts", RECIPIENTS[1]]],
    ["a string, not a list", RECIPIENTS.join(",")],
  ])("P17 refuses %s as the recipients, printing none", (_, value) => {
    const lines = printed(bad((p) => (p.variables.alert_recipients = { value })));
    expect(lines).toContain(notRecipients);
    expect(lines.join("\n")).not.toMatch(/alerts[^\s]*@/);
  });

  // Real-plan mode (S2, ADR-0223 Decision 8): a recipient under a reserved or local name never receives the mail;
  // under `invalid` or `localhost` P12 refuses it as well, as it does any input's (ADR-0221).
  const reserved = "P17 var.alert_recipients: a recipient under a reserved or local name, which no mail reaches";
  it.each<[string, string[]]>([
    ["alerts@vtv-stg.test", [reserved]], ["alerts@vtv-stg.example", [reserved]],
    ["alerts@vtv-stg.local", [reserved]], ["alerts@vtv-stg.internal", [reserved]],
    ["alerts@router.home.arpa", [reserved]], ["alerts@VTV-STG.TEST.", [reserved]],
    ["alerts@ci.invalid", ["P12 var.alert_recipients: a fake value or shape of CI's fixture", reserved]],
    ["alerts@localhost", ["P12 var.alert_recipients: a fake value or shape of CI's fixture", reserved]],
  ])("refuses the recipient %s in real-plan mode alone", (recipient, refusals) => {
    const plan = realPlan({ recipients: [recipient, PLACEHOLDER.recipients[1]] });
    expect(printedReal(plan)).toEqual(refusals);
    expect(printed(plan).filter((line) => line.startsWith("P17 "))).toEqual([]);
  });

  // A reserved name as a label short of the last is no reserved host; every placeholder stays under `.notlocalhost`.
  it.each([
    "alerts@test.vtv-stg.notlocalhost", "alerts@vtv-stg.test.notlocalhost", "alerts@example.vtv-stg.notlocalhost",
  ])("passes the recipient %s in real-plan mode", (recipient) => {
    expect(printedReal(realPlan({ recipients: [recipient, PLACEHOLDER.recipients[1]] }))).toEqual([]);
  });
});

/**
 * The counters (PT-10b4, ADR-0223 Decision 8, "Built in PT-10b4"): P17.2 and P17.3. With `workloads` on, the six
 * log-based counters M1 to M6 that `monitoring.json` lists, each once, by `count` from `var.workloads` alone; none off.
 * Each is project-scoped, with no `bucket_name` (C-5), a `DELTA` `INT64` count with no value, labelled by `code` or
 * `route` alone, each a `STRING` extracted from that field of the line, and its filter is the listed one, whole. The
 * listed filters name the service, the severity and the component first, and no field but the seven `FIELDS` lists
 * (C-14, S7). Where each counter's line is written is `monitoring-sources.test.ts`'s.
 */
describe("the counters (PT-10b4)", () => {
  type Listed = { name: string; labels: string[]; filter: string[] };
  const listed = monitoring.metrics as Record<string, Listed>;
  const [M1, M2] = [COUNTERS[0] ?? "", COUNTERS[1] ?? ""];
  const M1_0 = `${M1}[0]`;
  const written = (p: Plan, address = M1): Declared => {
    const found = p.configuration.root_module.resources.find((r) => r.address === address);
    if (found === undefined) throw new Error(`${address} not declared`);
    return found;
  };
  const planned = (p: Plan, address = M1_0): Record<string, unknown> =>
    p.resource_changes.find((c) => c.address === address)?.change.after ?? {};
  const descriptor = (p: Plan): Record<string, unknown> =>
    (planned(p).metric_descriptor as Record<string, unknown>[] | undefined)?.[0] ?? {};
  const p17 = (address: string, ...problems: string[]): string[] => problems.map((x) => `P17 ${address}: ${x}`);

  it("passes the good plan: the six counters, each planned once, project-scoped, as listed", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(COUNTERS.map((address) => listed[address]?.name)).toEqual(["vtv-scan-failures",
      "vtv-upload-request-failures", "vtv-malware-found", "vtv-image-failures", "vtv-leftover-objects",
      "vtv-email-failures"]);
    for (const address of COUNTERS) {
      const entry = listed[address];
      expect(planned(GOOD, `${address}[0]`)).toEqual(expect.objectContaining({ name: entry?.name, bucket_name: null,
        filter: entry?.filter.join(" "), disabled: null, value_extractor: null }));
      expect(written(GOOD, address).count_expression).toEqual({ references: ["var.workloads"] });
      expect(entry?.labels.every((label) => ["code", "route"].includes(label))).toBe(true);
    }
  });

  /** The fields a listed filter may name (P17.3), by `=` alone: the service's, the severity and the line's. */
  const FIELDS = new Set(["resource.type", "resource.labels.service_name", "severity", "jsonPayload.component",
    "jsonPayload.message", "jsonPayload.code", "jsonPayload.route"]);
  const web = String(planned(GOOD, `${WEB}[0]`).name);
  const HEAD = new RegExp(`^resource\\.type = "cloud_run_revision" AND resource\\.labels\\.service_name = "${web}" ` +
    'AND severity = "(?:WARNING|ERROR)" AND jsonPayload\\.component = "[a-z-]+" AND ');
  /** What a filter names beyond the listed fields and operators, and whether it starts with its four clauses. */
  const faults = (filter: string): string[] => [
    ...filter.replace(/"(?:[^"\\]|\\.)*"/g, " ").replace(/[()]|(?<=\s)=(?=\s)/g, " ").split(/\s+/)
      .filter((word) => word !== "" && !["AND", "OR", "NOT"].includes(word) && !FIELDS.has(word)),
    ...(HEAD.test(filter) ? [] : ["not the service, severity and component first"]),
  ];

  it("lists filters naming the service, severity and component first, and no other field (C-14, S7)", () => {
    expect(web).toBe("vtv-web");
    for (const entry of Object.values(listed)) expect(faults(entry.filter.join(" "))).toEqual([]);
  });

  const first = (listed[M1]?.filter ?? []).join(" ");
  it.each<[string, string]>([
    ["the request's URL", `${first} AND httpRequest.requestUrl = "x"`],
    ["a text payload", `${first} OR textPayload = "x"`],
    ["an address", `${first} AND jsonPayload.email = "x"`],
    ["an asset", `${first} AND jsonPayload.assetId = "x"`],
    ["a match, not equality", first.replace("jsonPayload.message =", "jsonPayload.message :")],
    ["a comparison", first.replace('severity = "WARNING"', 'severity >= "WARNING"')],
    ["no severity", first.replace(' AND severity = "WARNING"', "")],
    ["another service", first.replace('"vtv-web"', '"vtv-other"')],
  ])("the list test refuses a filter on %s", (_, filter) => {
    expect(faults(filter)).not.toEqual([]);
  });

  const bucket = "projects/offline-google-ci/locations/zz-offline1/buckets";
  const BAD_LABELS = p17(M1_0, "labels, not the listed code or route extracted from the line");
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a counter not listed", (p) => add(p, "google_logging_metric", {}, {}),
      p17("google_logging_metric.x", "a counter not on monitoring.json", "count, not from var.workloads alone")],
    ["a counter on the app-log bucket", (p) => {
      written(p).expressions.bucket_name = { constant_value: `${bucket}/vtv-app-logs` };
      planned(p).bucket_name = `${bucket}/vtv-app-logs`;
    }, [...p17(M1, "bucket_name, written: not project-scoped"),
      ...p17(M1_0, "bucket_name, planned: not project-scoped")]],
    ["a counter on _Default", (p) => (planned(p).bucket_name = `${bucket}/_Default`),
      p17(M1_0, "bucket_name, planned: not project-scoped")],
    ["a distribution", (p) => {
      descriptor(p).value_type = "DISTRIBUTION";
      planned(p).bucket_options = [{ explicit_buckets: [{ bounds: [1, 2] }] }];
    }, p17(M1_0, "not one DELTA INT64 counter", "bucket_options, planned")],
    ["a gauge", (p) => (descriptor(p).metric_kind = "GAUGE"), p17(M1_0, "not one DELTA INT64 counter")],
    ["two descriptors", (p) => {
      const descriptors = planned(p).metric_descriptor as unknown[];
      descriptors.push(structuredClone(descriptors[0]));
    }, p17(M1_0, "not one DELTA INT64 counter")],
    ["no descriptor", (p) => (planned(p).metric_descriptor = []), [...p17(M1_0, "not one DELTA INT64 counter"),
      ...BAD_LABELS]],
    ["a value", (p) => (planned(p).value_extractor = "EXTRACT(jsonPayload.code)"),
      p17(M1_0, "value_extractor, planned")],
    ["a label of the asset", (p) => {
      planned(p).label_extractors = { assetId: "EXTRACT(jsonPayload.assetId)" };
      descriptor(p).labels = [{ description: "", key: "assetId", value_type: "STRING" }];
    }, BAD_LABELS],
    ["the code label from the request id", (p) => (planned(p).label_extractors = {
      code: "EXTRACT(jsonPayload.requestId)" }), BAD_LABELS],
    ["a second label", (p) => (planned(p).label_extractors = { code: "EXTRACT(jsonPayload.code)",
      route: "EXTRACT(jsonPayload.route)" }), BAD_LABELS],
    ["the descriptor with no label", (p) => (descriptor(p).labels = []), BAD_LABELS],
    ["a label of numbers", (p) => (descriptor(p).labels = [{ description: "", key: "code", value_type: "INT64" }]),
      p17(M1_0, "a label not a STRING")],
    ["a counter turned off", (p) => (planned(p).disabled = true), p17(M1_0, "disabled")],
    ["a description and a display name", (p) => {
      planned(p).description = "Scans";
      descriptor(p).display_name = "Scans";
    }, p17(M1_0, "description, planned", "display_name, planned")],
    ["another name", (p) => (planned(p).name = "vtv-scans"), p17(M1_0, "name, not listed")],
    ["another project", (p) => (planned(p).project = "another-project"), p17(M1_0, "in another project")],
    ...["httpRequest.requestUrl", "textPayload", "jsonPayload.email"].map((field): [string, (p: Plan) => void,
      string[]] => [`a filter on ${field}`, (p) => (planned(p).filter = `${String(planned(p).filter)} OR ${field}:"x"`),
    p17(M1_0, "filter, not monitoring.json's")]),
    ["M2's filter counting the PUT's uncaught line", (p) => (planned(p, `${M2}[0]`).filter = String(planned(p,
      `${M2}[0]`).filter).replace('"POST /api/assets/[assetId]/retry")))', '"PUT /api/storage/upload")))')),
    p17(`${M2}[0]`, "filter, not monitoring.json's")],
    ["for_each", (p) => {
      delete written(p).count_expression;
      written(p).for_each_expression = { references: ["var.alert_recipients"] };
    }, p17(M1, "for_each, not count", "count, not from var.workloads alone")],
    ["a count from the recipients too", (p) => (written(p).count_expression = { references: ["var.workloads",
      "var.alert_recipients"] }), p17(M1, "count, not from var.workloads alone")],
    ["a count holding a constant", (p) => (written(p).count_expression = { constant_value: 1 }),
      p17(M1, "count, not from var.workloads alone")],
    ["a counter missing with workloads on", (p) => (p.resource_changes = p.resource_changes.filter((c) =>
      c.address !== M1_0)), p17(M1, "0 planned with workloads on, not one")],
    ["a counter planned twice", (p) => {
      const copy = structuredClone(p.resource_changes.find((c) => c.address === M1_0));
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: `${M1}[1]` });
    }, p17(M1, "2 planned with workloads on, not one")],
    ["the counters planned with workloads off", (p) => {
      p.variables.workloads = { value: false };
      p.resource_changes = p.resource_changes.filter((c) => !COUNTED.has(c.address.split("[")[0] ?? "") ||
        c.address.startsWith("google_logging_metric."));
    }, COUNTERS_OFF],
  ])("P17 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });
});

/**
 * The alert policies (PT-10b5, ADR-0223 Decision 8, "Built in PT-10b5"): P17.4 to P17.6, on hand-written fixture
 * policies alone. `monitoring.json` lists no policy before PT-10b7, and none is declared in `infra/tofu/`, so these
 * tests give the engine a list of their own: two policies, one on the counter M1 and one on Cloud Run's built-in
 * request count, built here as the offline plan of the same policies written in HCL gives them, with owner's
 * entries cited from a record of the tests' own and a runbooks' file holding the fixture's heading. Their values are
 * the fixture's, never the owner's (Q3 is unanswered).
 */
describe("the alert policies (PT-10b5)", () => {
  const POLICY = "google_monitoring_alert_policy";
  const [COUNTER_POLICY, BUILTIN_POLICY] = [`${POLICY}.fixture_counter`, `${POLICY}.fixture_builtin`];
  const [ONE, TWO] = [`${COUNTER_POLICY}[0]`, `${BUILTIN_POLICY}[0]`];
  const HEADING = "AL0. A fixture alert";
  const content = (what: string): string[] => [`A fixture alert on ${what}, for the engine's tests alone.`,
    `Runbook: docs/operator-procedures.md, "${HEADING}".`];
  type Listed = { id: string; display_name: string; severity: string; condition: string; metric: string;
    filter: string[]; content: string[] };
  const LISTED: Record<string, Listed> = {
    [COUNTER_POLICY]: { id: "AL0", display_name: "vtv-fixture-counter", severity: "WARNING",
      condition: "vtv-fixture-counter-condition", metric: COUNTERS[0] ?? "",
      filter: ["metric.type = \"logging.googleapis.com/user/vtv-scan-failures\"",
        "AND resource.type = \"cloud_run_revision\""], content: content("a counter") },
    [BUILTIN_POLICY]: { id: "AL9", display_name: "vtv-fixture-builtin", severity: "ERROR",
      condition: "vtv-fixture-builtin-condition", metric: "run.googleapis.com/request_count",
      filter: ["metric.type = \"run.googleapis.com/request_count\" AND resource.type = \"cloud_run_revision\"",
        "AND resource.labels.service_name = \"vtv-web\" AND metric.label.response_code_class = \"5xx\""],
      content: content("a built-in metric") },
  };
  const THRESHOLD = "conditions.condition_threshold";
  /** The fixture's owner fields and values, each policy's own; never an owner's answer. */
  const VALUES: [string, string, unknown][] = [[`${THRESHOLD}.threshold_value`, "V91", 1],
    [`${THRESHOLD}.duration`, "V92", "120s"], [`${THRESHOLD}.aggregations.alignment_period`, "V93", "600s"],
    [`${THRESHOLD}.evaluation_missing_data`, "V94", "EVALUATION_MISSING_DATA_INACTIVE"],
    ["alert_strategy.auto_close", "V95", "3600s"]];
  const valueOf = (path: string, values = VALUES): unknown => values.find(([p]) => p === path)?.[2];
  /** Declares and plans each listed policy, as `tofu show -json` gives the same policies written in HCL. */
  const withPolicies = (p: Plan, values = VALUES, listed = LISTED): void => {
    for (const [address, policy] of Object.entries(listed)) {
      const v = (path: string): unknown => valueOf(path, values);
      const c = (value: unknown): Expressions => ({ constant_value: value });
      const metric = policy.metric;
      const name = address.slice(POLICY.length + 1);
      p.configuration.root_module.resources.push({ address, mode: "managed", type: POLICY, name,
        provider_config_key: "google", count_expression: { references: ["var.workloads"] }, expressions: {
          alert_strategy: [{ auto_close: c(v("alert_strategy.auto_close")), notification_prompts: c(["OPENED",
            "CLOSED"]) }], combiner: c("OR"), conditions: [{ condition_threshold: [{ aggregations: [{
            alignment_period: c(v(`${THRESHOLD}.aggregations.alignment_period`)),
            cross_series_reducer: c("REDUCE_SUM"), per_series_aligner: c("ALIGN_DELTA") }],
          comparison: c("COMPARISON_GT"), duration: c(v(`${THRESHOLD}.duration`)),
          evaluation_missing_data: c(v(`${THRESHOLD}.evaluation_missing_data`)),
          filter: metric.startsWith("google_") ? { references: [`${metric}[0].name`, `${metric}[0]`, metric] } : {},
          threshold_value: c(v(`${THRESHOLD}.threshold_value`)) }], display_name: c(policy.condition) }],
          display_name: c(policy.display_name), documentation: [{ content: c(policy.content.join("\n")),
            mime_type: c("text/markdown") }], enabled: c(true), notification_channels: { references: [ALERT] },
          severity: c(policy.severity) } } as Declared);
      const none = { condition_absent: [], condition_matched_log: [], condition_monitoring_query_language: [],
        condition_prometheus_query_language: [], condition_sql: [] };
      p.resource_changes.push({ address: `${address}[0]`, mode: "managed", type: POLICY, name, index: 0,
        provider_name: PROVIDER,
        change: { actions: ["create"], after: { alert_strategy: [{ auto_close: v("alert_strategy.auto_close"),
          notification_channel_strategy: [], notification_prompts: ["OPENED", "CLOSED"],
          notification_rate_limit: [] }], combiner: "OR", conditions: [{ ...none, condition_threshold: [{
          aggregations: [{ alignment_period: v(`${THRESHOLD}.aggregations.alignment_period`),
            cross_series_reducer: "REDUCE_SUM", group_by_fields: null, per_series_aligner: "ALIGN_DELTA" }],
          comparison: "COMPARISON_GT", denominator_aggregations: [], denominator_filter: null,
          duration: v(`${THRESHOLD}.duration`), evaluation_missing_data: v(`${THRESHOLD}.evaluation_missing_data`),
          filter: policy.filter.join(" "), forecast_options: [], threshold_value: v(`${THRESHOLD}.threshold_value`),
          trigger: [] }], display_name: policy.condition }], deletion_policy: "DELETE",
        display_name: policy.display_name, documentation: [{ content: policy.content.join("\n"), links: [],
          mime_type: "text/markdown", subject: null }], enabled: true, project: "offline-google-ci",
        severity: policy.severity, timeouts: null, user_labels: null }, after_unknown: { alert_strategy: [{
          notification_channel_strategy: [], notification_prompts: [false, false], notification_rate_limit: [] }],
        conditions: [{ ...none, condition_threshold: [{ aggregations: [{}], denominator_aggregations: [],
          forecast_options: [], trigger: [] }], name: true }], creation_record: true, documentation: [{ links: [] }],
        id: true, name: true, notification_channels: true } } } as Change);
    }
  };
  const RECORD = "docs/decisions/9998-fixture.md";
  /** The engine's lists with the fixture's policies, their owner's entries and record, and the runbooks' heading. */
  const fixtureLists = (values = VALUES, listed = LISTED, runbooks = `### ${HEADING}\n`): Lists => {
    const lines = [...values.map(([path, id, value]) => `- ${id} ${path}: ${String(value)}.`),
      ...Object.values(listed).map((l, i) => `- V9${6 + i} severity: ${l.severity}.`)];
    const entry = (address: string, path: string, id: string, value: unknown): object => ({ id, address, path,
      kind: "value", value, decision: `${RECORD}:${lines.findIndex((line) => line.startsWith(`- ${id} `)) + 2}` });
    return { ...LISTS, policies: listed, cite: (file) => (file === RECORD ? `# ADR-9998\n${lines.join("\n")}\n` :
      LISTS.cite(file)), read: (file) => (file === "docs/operator-procedures.md" ? runbooks : LISTS.read(file)),
    approved: [...(LISTS.approved as object[]), ...Object.entries(listed).flatMap(([address, l], i) =>
      [...values.map(([path, id, value]) => entry(address, path, id, value)),
        entry(address, "severity", `V9${6 + i}`, l.severity)])] };
  };
  const FIXTURE = bad((p) => withPolicies(p));
  const check = (plan: Plan, lists = fixtureLists()): string[] => printed(plan, SCHEMA, lists);
  const on = (change: (p: Plan) => void): Plan => {
    const plan = structuredClone(FIXTURE);
    change(plan);
    return plan;
  };
  const written = (p: Plan, address = COUNTER_POLICY): Declared =>
    p.configuration.root_module.resources.find((r) => r.address === address) ?? ({} as Declared);
  const planned = (p: Plan, address = ONE): Record<string, unknown> =>
    p.resource_changes.find((c) => c.address === address)?.change.after ?? {};
  const first = (value: unknown): Record<string, unknown> => (value as Record<string, unknown>[])[0] ?? {};
  const threshold = (p: Plan, address = ONE): Record<string, unknown> =>
    first(first(planned(p, address).conditions).condition_threshold);
  const p17 = (address: string, ...problems: string[]): string[] => problems.map((x) => `P17 ${address}: ${x}`);

  it("passes the fixture's policies on every rule, and lists no policy of its own before PT-10b7", () => {
    expect(check(FIXTURE)).toEqual([]);
    expect(monitoring.policies).toEqual({});
    expect(printed(FIXTURE).filter((line) => line.startsWith("P17 "))).toEqual([...[COUNTER_POLICY, BUILTIN_POLICY]
      .map((a) => `P17 ${a}: a policy not on monitoring.json`), ...[ONE, TWO]
      .map((a) => `P17 ${a}: a policy not on monitoring.json`)]);
  });

  it("lists texts with no address, link, template or domain, and filters Google takes (C-8, C-9, S8)", () => {
    for (const listed of [monitoring.policies as Record<string, Listed>, LISTED]) {
      const ids = Object.values(listed).map((policy) => policy.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const policy of Object.values(listed)) {
        for (const value of [policy.display_name, policy.condition, ...policy.content]) {
          expect(value.replace("docs/operator-procedures.md", ""))
            .not.toMatch(/@|:\/\/|\$\{|[a-z0-9-]+\.(?!example\b)[a-z]{2,}/i);
        }
        const filter = policy.filter.join(" ");
        const type = policy.metric.startsWith("google_") ?
          `logging.googleapis.com/user/${monitoring.metrics[policy.metric as keyof typeof monitoring.metrics].name}` :
          policy.metric;
        expect(filter.startsWith(`metric.type = "${type}" AND resource.type = "cloud_run_revision"`)).toBe(true);
        expect(filter.length).toBeLessThanOrEqual(2048);
        expect(policy.content.filter((line) => /^Runbook: docs\/operator-procedures\.md, "[^"]+"\.$/.test(line)))
          .toHaveLength(1);
      }
    }
  });

  /** P7's refusals of the fixture's owner fields at an address no entry names. */
  const unlistedOwn = (address: string, how: string): string[] => ["alert_strategy.auto_close",
    ...["aggregations.alignment_period", "duration", "evaluation_missing_data", "threshold_value"]
      .map((f) => `${THRESHOLD}.${f}`), "severity"].map((f) => `P7 ${address}: ${f}, a time field ${how}, not listed`);
  const condition = (kind: string, block: object) => (p: Plan): void => {
    const conditions = planned(p).conditions as Record<string, unknown>[];
    conditions.push({ ...first(conditions), condition_threshold: [], [kind]: [block], display_name: "x" });
  };
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["for_each", (p) => {
      delete written(p).count_expression;
      written(p).for_each_expression = { references: ["var.workloads"] };
    }, p17(COUNTER_POLICY, "for_each, not count", "count, not from var.workloads alone")],
    ["a count holding a constant", (p) => (written(p).count_expression = { constant_value: 1 }),
      p17(COUNTER_POLICY, "count, not from var.workloads alone")],
    ["the first channel alone, by its index", (p) => (written(p).expressions.notification_channels = {
      references: [`${ALERT}[0].name`, `${ALERT}[0]`, ALERT] }), p17(COUNTER_POLICY, `notification_channels, not ${
      ALERT} whole`)],
    ["a literal channel", (p) => (written(p).expressions.notification_channels = { constant_value: ["x"] }),
      p17(COUNTER_POLICY, `notification_channels, not ${ALERT} whole`)],
    ["a filter from another counter", (p) => (first(first(written(p).expressions.conditions).condition_threshold)
      .filter = { references: [`${COUNTERS[1]}[0].name`, `${COUNTERS[1]}[0]`, COUNTERS[1]] }),
    p17(COUNTER_POLICY, `filter, not from ${COUNTERS[0]} alone`)],
    ["a built-in metric's filter from a counter", (p) => (first(first(written(p, BUILTIN_POLICY).expressions
      .conditions).condition_threshold).filter = { references: [COUNTERS[0]] }),
    p17(BUILTIN_POLICY, "filter, referencing a resource for a built-in metric")],
    ["a policy not listed", (p) => add(p, POLICY, {}, {}), [`P17 ${POLICY}.x: a policy not on monitoring.json`]],
    ...["condition_matched_log", "condition_absent", "condition_monitoring_query_language",
      "condition_prometheus_query_language", "condition_sql"].map((kind): [string, (p: Plan) => void, string[]] =>
      [`a ${kind} condition beside the threshold`, condition(kind, { filter: "x" }),
        p17(ONE, `a ${kind} condition`, "not one threshold condition")]),
    ["two threshold conditions", (p) => (planned(p).conditions as unknown[]).push(first(planned(p).conditions)),
      p17(ONE, "not one threshold condition")],
    ["a display name and a condition's name not listed", (p) => {
      planned(p).display_name = "vtv-alert";
      first(planned(p).conditions).display_name = "vtv-condition";
    }, p17(ONE, "display_name, not as monitoring.json lists it",
      "the condition's display_name, not as monitoring.json lists it")],
    ["another severity", (p) => (planned(p).severity = "CRITICAL"), [`P7 ${ONE}: severity, not planned as listed`,
      ...p17(ONE, "severity, not as monitoring.json lists it")]],
    ["the combiner AND", (p) => (planned(p).combiner = "AND"), p17(ONE, "not enabled with combiner OR")],
    ["a policy turned off", (p) => (planned(p).enabled = false), p17(ONE, "not enabled with combiner OR")],
    ["user labels", (p) => (planned(p).user_labels = { team: "ops" }), p17(ONE, "user_labels, planned")],
    ["a free text", (p) => (first(planned(p).documentation).content = "Free text."), p17(ONE,
      "documentation, not as monitoring.json lists it", "documentation, naming no runbook heading")],
    ["a subject, a link and plain text", (p) => Object.assign(first(planned(p).documentation), { subject: "x",
      links: [{ display_name: "x", url: "https://example.com" }], mime_type: "text/plain" }), p17(ONE,
      "documentation, not as monitoring.json lists it", "documentation.subject", "documentation.links")],
    ["a repeat notice", (p) => (first(planned(p).alert_strategy).notification_channel_strategy = [{
      renotify_interval: "600s" }]), [`P7 ${ONE}: alert_strategy.notification_channel_strategy.renotify_interval, ` +
      "a time field planned, not listed", ...p17(ONE, "alert_strategy, not prompting on open and close")]],
    ["a prompt on open alone", (p) => (first(planned(p).alert_strategy).notification_prompts = ["OPENED"]),
      p17(ONE, "alert_strategy, not prompting on open and close")],
    ["the comparison LT", (p) => (threshold(p).comparison = "COMPARISON_LT"),
      p17(ONE, "comparison, not COMPARISON_GT")],
    ...([["per_series_aligner", "ALIGN_RATE"], ["cross_series_reducer", "REDUCE_MEAN"],
      ["group_by_fields", ["resource.labels.revision_name"]]] as const).map(([field, value]):
      [string, (p: Plan) => void, string[]] => [`${field} ${String(value)}`, (p) =>
      (first(threshold(p).aggregations)[field] = value),
    p17(ONE, "aggregations, not one ALIGN_DELTA and REDUCE_SUM of every series")]),
    ["a denominator", (p) => (threshold(p).denominator_filter = "x"), p17(ONE, "denominator_filter, planned")],
    ["a filter not listed", (p) => (threshold(p).filter = `${String(threshold(p).filter)} AND severity = "ERROR"`),
      p17(ONE, "filter, not monitoring.json's")],
    ["the policy missing with workloads on", (p) => (p.resource_changes = p.resource_changes.filter((c) =>
      c.address !== ONE)), p17(COUNTER_POLICY, "0 planned with workloads on, not one")],
    ["the policy planned in another project", (p) => (planned(p).project = "another-project"),
      p17(ONE, "in another project")],
    ["the policies planned with workloads off", (p) => {
      p.variables.workloads = { value: false };
      p.resource_changes = p.resource_changes.filter((c) => !COUNTED.has(c.address.split("[")[0] ?? ""));
    }, [COUNTER_POLICY, BUILTIN_POLICY].map((a) => `P17 ${a}: 1 planned with workloads off, not none`)],
    ["seventeen channels", (p) => (planned(p).notification_channels = Array.from({ length: 17 }, (_, i) => `c${i}`)),
      p17(ONE, "more than 16 channels")],
    ["sixteen channels, passing", (p) => (planned(p).notification_channels = Array.from({ length: 16 }, (_, i) =>
      `c${i}`)), []],
    ["seventeen channels planned", (p) => {
      const copy = p.resource_changes.find((c) => c.address === `${ALERT}[0]`);
      for (let i = 2; i < 17 && copy !== undefined; i += 1) {
        p.resource_changes.push({ ...copy, address: `${ALERT}[${i}]` });
      }
    }, [`P17 ${ALERT}: 17 planned with workloads on, not one per recipient`,
      ...[ONE, TWO].flatMap((a) => p17(a, "more than 16 channels"))]],
    ["a counter's filter written as a constant", (p) => (first(first(written(p).expressions.conditions)
      .condition_threshold).filter = { constant_value: LISTED[COUNTER_POLICY]?.filter.join(" ") }),
    p17(COUNTER_POLICY, `filter, not from ${COUNTERS[0]} alone`)],
    ["a filter from its counter and another", (p) => (first(first(written(p).expressions.conditions)
      .condition_threshold).filter = { references: [COUNTERS[0], COUNTERS[1]] }),
    p17(COUNTER_POLICY, `filter, not from ${COUNTERS[0]} alone`)],
    ["a policy planned alone at another address", (p) => {
      const copy = p.resource_changes.find((c) => c.address === ONE);
      if (copy !== undefined) p.resource_changes.push({ ...copy, address: `module.m.${ONE}` });
    }, [...unlistedOwn(`module.m.${ONE}`, "planned"), `P17 module.m.${ONE}: a policy not on monitoring.json`]],
    ["a policy declared alone at another address", (p) => p.configuration.root_module.resources.push({
      ...written(p), address: `${POLICY}.y` }), [...unlistedOwn(`${POLICY}.y`, "written"),
      `P17 ${POLICY}.y: a policy not on monitoring.json`]],
    ["a notification rate", (p) => (first(planned(p).alert_strategy).notification_rate_limit = [{ period: "300s" }]),
      [`P7 ${ONE}: alert_strategy.notification_rate_limit.period, a time field planned, not listed`,
        ...p17(ONE, "alert_strategy, not prompting on open and close")]],
    ...([["denominator_aggregations", [{ per_series_aligner: "ALIGN_DELTA" }], ""],
      ["forecast_options", [{ forecast_horizon: "3600s" }], "forecast_horizon"],
      ["trigger", [{ count: 1, percent: null }], "count"]] as const)
      .map(([field, value, time]): [string, (p: Plan) => void, string[]] => [`${field} planned`, (p) =>
        (threshold(p)[field] = value), [...(time === "" ? [] : [`P7 ${ONE}: ${THRESHOLD}.${field}.${time}, ` +
        "a time field planned, not listed"]), ...p17(ONE, `${field}, planned`)]]),
  ])("P17.4 to P17.6 at %s", (_, change, refusals) => {
    expect(check(on(change))).toEqual(refusals);
  });

  // P17.5: an owner's value Google's API refuses, listed and cited, written and planned alike, fails before any apply.
  it.each<[string, string, unknown, string[]]>([
    ["a duration of 30 s", `${THRESHOLD}.duration`, "30s",
      ["duration, not whole minutes", "evaluation_missing_data, with a duration under 60 s"]],
    ["a duration of 0 s with missing data a rule", `${THRESHOLD}.duration`, "0s",
      ["evaluation_missing_data, with a duration under 60 s"]],
    ["a window of 10 s", `${THRESHOLD}.aggregations.alignment_period`, "10s",
      ["alignment_period, not 60 s to 90,000 s"]],
    ["a window of 90,060 s", `${THRESHOLD}.aggregations.alignment_period`, "90060s",
      ["alignment_period, not 60 s to 90,000 s"]],
    ["an auto-close of 600 s", "alert_strategy.auto_close", "600s", ["auto_close, under 1,800 s"]],
    ["a duration of 59 s", `${THRESHOLD}.duration`, "59s",
      ["duration, not whole minutes", "evaluation_missing_data, with a duration under 60 s"]],
    ["a duration of 1m", `${THRESHOLD}.duration`, "1m", ["duration, absent or not <seconds>s"]],
    ["a window of 59 s", `${THRESHOLD}.aggregations.alignment_period`, "59s",
      ["alignment_period, not 60 s to 90,000 s"]],
    ["a window of 90,001 s", `${THRESHOLD}.aggregations.alignment_period`, "90001s",
      ["alignment_period, not 60 s to 90,000 s"]],
    ["a window of 5m", `${THRESHOLD}.aggregations.alignment_period`, "5m",
      ["alignment_period, absent or not <seconds>s"]],
    ["an auto-close of 1,799 s", "alert_strategy.auto_close", "1799s", ["auto_close, under 1,800 s"]],
    ["an auto-close of 30m", "alert_strategy.auto_close", "30m", ["auto_close, not <seconds>s"]],
    ["a duration of 60 s with missing data a rule", `${THRESHOLD}.duration`, "60s", []],
    ["a window of 60 s", `${THRESHOLD}.aggregations.alignment_period`, "60s", []],
    ["a window of 90,000 s", `${THRESHOLD}.aggregations.alignment_period`, "90000s", []],
    ["an auto-close of 1,800 s", "alert_strategy.auto_close", "1800s", []],
  ])("P17.5 at %s, listed", (_, path, value, problems) => {
    const values = VALUES.map(([p, id, v]): [string, string, unknown] => [p, id, p === path ? value : v]);
    expect(check(bad((p) => withPolicies(p, values)), fixtureLists(values)))
      .toEqual([ONE, TWO].flatMap((address) => p17(address, ...problems)));
  });

  // An auto_close planned as null passes P17.5 (Google's 7-day default then applies); P7's lines are its own.
  it("P17.5 passes an auto-close planned as null", () => {
    const values = VALUES.map(([p, id, v]): [string, string, unknown] => [p, id, p.endsWith("auto_close") ? null : v]);
    const lines = check(bad((p) => withPolicies(p, values)), fixtureLists(values));
    expect(lines.filter((line) => !line.startsWith("P7 "))).toEqual([]);
  });

  const sized = (length: number): string[] => {
    const lines = LISTED[BUILTIN_POLICY]?.filter ?? [];
    return [...lines, `AND ${"x".repeat(length - lines.join(" ").length - 5)}`];
  };
  it.each<[string, string[], string[]]>([
    ["a filter over 2,048 characters", [...(LISTED[BUILTIN_POLICY]?.filter ?? []), `AND ${"x".repeat(2048)}`],
      ["filter, over 2,048 characters"]],
    ["a filter of 2,049 characters", sized(2049), ["filter, over 2,048 characters"]],
    ["a filter of 2,048 characters", sized(2048), []],
    ["a filter naming resource.type only as a label", ["metric.type = \"run.googleapis.com/request_count\"",
      "AND metric.label.resource.type = \"cloud_run_revision\""], ["filter, not naming metric.type and resource.type"]],
    ["a filter naming metric.type only as a label", ["resource.type = \"cloud_run_revision\"",
      "AND resource.label.metric.type = \"run.googleapis.com/request_count\""],
    ["filter, not naming metric.type and resource.type"]],
    ["a filter naming no resource type", ["metric.type = \"run.googleapis.com/request_count\""],
      ["filter, not naming metric.type and resource.type"]],
    ["a filter naming no metric type", ["resource.type = \"cloud_run_revision\""],
      ["filter, not naming metric.type and resource.type"]],
  ])("P17.5 at %s, listed", (_, filter, problems) => {
    expect([2048, 2049].map((length) => sized(length).join(" ").length)).toEqual([2048, 2049]);
    const listed = { ...LISTED, [BUILTIN_POLICY]: { ...(LISTED[BUILTIN_POLICY] as Listed), filter } };
    expect(check(bad((p) => withPolicies(p, VALUES, listed)), fixtureLists(VALUES, listed)))
      .toEqual(p17(TWO, ...problems));
  });

  // P17.6: each policy's runbook heading is a heading of docs/operator-procedures.md; the runbooks are PT-10b6's.
  it("P17.6 refuses a runbook heading the runbooks' file lacks, as a heading", () => {
    const missing = [ONE, TWO].flatMap((a) => p17(a, "the runbook's heading, not in docs/operator-procedures.md"));
    expect(check(FIXTURE, { ...fixtureLists(), read: LISTS.read })).toEqual(missing);
    expect(check(FIXTURE, fixtureLists(VALUES, LISTED, `${HEADING}\n`))).toEqual(missing);
    expect(check(FIXTURE, fixtureLists(VALUES, LISTED, `\`\`\`text\n# ${HEADING}\n\`\`\`\n`))).toEqual(missing);
    expect(check(FIXTURE, fixtureLists(VALUES, LISTED, `~~~\n# ${HEADING}\n~~~\n`))).toEqual(missing);
    expect(check(FIXTURE, fixtureLists(VALUES, LISTED, `#${HEADING}\n`))).toEqual(missing);
    expect(LISTS.read("docs/operator-procedures.md")).not.toContain(HEADING);
  });

  it("P17.6 reads an ATX heading closed by a # run, and one after a fenced block", () => {
    expect(check(FIXTURE, fixtureLists(VALUES, LISTED, `## ${HEADING} ##\n`))).toEqual([]);
    expect(check(FIXTURE, fixtureLists(VALUES, LISTED, `~~~\n# x\n~~~\n# ${HEADING}\n`))).toEqual([]);
  });

  // The fragment log-match.tf.fragment's shape: a log-match policy with no time field, refused by P17 alone. At a
  // listed address P17 refuses the same condition, and P7 the fixture's listed threshold values it no longer plans.
  it("P17 alone refuses the fragment's log-match policy; at a listed address P17 refuses its condition", () => {
    const conditions = [{ condition_matched_log: [{ filter: "x", label_extractors: null }], condition_threshold: [] }];
    const logMatch = (p: Plan): void => add(p, POLICY, { combiner: { constant_value: "OR" } }, { combiner: "OR",
      conditions, enabled: true, severity: null });
    expect(printed(bad(logMatch))).toEqual(p17(`${POLICY}.x`, "a policy not on monitoring.json",
      "a condition_matched_log condition"));
    const listed = check(on((p) => (planned(p).conditions = structuredClone(conditions))));
    expect(listed.filter((line) => !line.startsWith("P7 "))).toEqual(p17(ONE, "a condition_matched_log condition",
      "not one threshold condition"));
    expect(listed.filter((line) => line.startsWith("P7 "))).toEqual(VALUES.slice(0, 4).map(([path]) =>
      `P7 ${ONE}: ${path}, not planned as listed`));
  });
});

/**
 * The database server's CA (PT-11b4, ADR-0228): the tenth secret container, with no version in the code, read by the
 * three workload accounts alone, each by the accessor role, and its version's number a key of `secret_versions`.
 */
describe("the database server's CA (PT-11b4)", () => {
  const CA = "database-server-ca";
  const CA_REF = `google_secret_manager_secret.this["${CA}"]`;
  const READER = (key: string): string => `google_secret_manager_secret_iam_member.database_server_ca["${key}"]`;
  const X = "P6 google_secret_manager_secret_iam_member.x";
  const member = (account: string): string => `serviceAccount:${WEB_ACCOUNT.replace("vtv-web-run", account)}`;
  /** A copy of one reader's binding as `.x`, with `change` made to its planned values. */
  const reader = (key: string, change: Record<string, unknown>) => (p: Plan): void => {
    const copy = structuredClone(p.resource_changes.find((c) => c.address === READER(key)));
    if (copy !== undefined) p.resource_changes.push({ ...copy, address: "google_secret_manager_secret_iam_member.x",
      change: { ...copy.change, after: { ...copy.change.after, ...change } } });
  };
  const listedFor = (account: string): string =>
    `P6 iam.json: roles/secretmanager.secretAccessor for ${account} on ${CA_REF}, not planned`;

  it("passes the good plan: ten containers, three readers, and the version's key", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(secrets.containers).toHaveLength(10);
    expect(GOOD.resource_changes.filter((c) => c.type === "google_secret_manager_secret_version")).toEqual([]);
    const readers = GOOD.resource_changes.filter((c) => c.change.after.secret_id === CA && c.address !== CA_REF);
    expect(readers.map((c) => [c.address, c.change.after.role, c.change.after.member])).toEqual(
      [["migrate", "vtv-migrate-job"], ["ops", "vtv-ops-job"], ["web", "vtv-web-run"]].map(([key = "", account = ""]) =>
        [READER(key), "roles/secretmanager.secretAccessor", member(account)]));
    expect(Object.keys(inputs.secret_versions)).toEqual(secrets.containers);
    expect(Object.keys(GOOD.variables.secret_versions?.value ?? {})).toEqual(secrets.containers);
    const tfvars = readFileSync(join(REPO, "infra/tofu/ci-fixture.tfvars"), "utf8");
    const versions = /^secret_versions = \{\n((?: {2}[a-z-]+ += "1"\n)+)\}$/m.exec(tfvars)?.[1] ?? "";
    expect(versions.split("\n").filter(Boolean).map((line) => line.trim().split(" ")[0])).toEqual(secrets.containers);
    for (const granted of Object.values(iam.bindings)) {
      expect(granted["roles/secretmanager.secretAccessor"]).toContain(CA_REF);
    }
  });

  it("names the CA in the rules P2, P6 and P8", () => {
    expect(RULES.P2).toContain("the ten listed");
    expect(RULES.P6).toContain("the database server's CA read by each workload account, by the accessor alone");
    expect(RULES.P8).toContain("the ops account its own and the database server's CA");
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a version of it written in code", (p) => add(p, "google_secret_manager_secret_version",
      { secret: { references: [`${CA_REF}.id`, CA_REF, "google_secret_manager_secret.this"] },
        secret_data: { constant_value: "negative" } }, { secret: CA, secret_data: "negative" }),
    [notListed("google_secret_manager_secret_version"), "P2 google_secret_manager_secret_version.x: " +
      "google_secret_manager_secret_version, which holds a value or a key",
    "P2 google_secret_manager_secret_version.x: secret_data, a value"]],
    ["a fourth account reading it", reader("web", { member: member("vtv-negative") }),
      [`${X}: a member not a workload account on iam.json`]],
    ["a person reading it", reader("web", { member: "user:runner@example.com" }),
      [`${X}: a member not a workload account on iam.json`,
        "P8 google_secret_manager_secret_iam_member.x: a person bound on a secret, so the credential"]],
    ["the web account adding versions to it", reader("web", { role: "roles/secretmanager.secretVersionAdder" }),
      [`${X}: roles/secretmanager.secretVersionAdder for vtv-web-run on ${CA_REF}, not on iam.json`,
        `${X}: roles/secretmanager.secretVersionAdder on ${CA}, not the accessor role`]],
    ["the ops account administering it", reader("ops", { role: "roles/secretmanager.admin" }),
      [`${X}: roles/secretmanager.admin, a role no account may hold`,
        `${X}: roles/secretmanager.admin for vtv-ops-job on ${CA_REF}, not on iam.json`,
        `${X}: roles/secretmanager.admin on ${CA}, not the accessor role`,
        "P8 google_secret_manager_secret_iam_member.x: the ops account bound beyond reading database-url-ops and " +
          CA]],
    ["a reader by a wider role alone", (p) => Object.assign(p.resource_changes.find((c) => c.address ===
      READER("ops"))?.change.after ?? {}, { role: "roles/secretmanager.viewer" }),
    [`P6 ${READER("ops")}: roles/secretmanager.viewer for vtv-ops-job on ${CA_REF}, not on iam.json`,
      `P6 ${READER("ops")}: roles/secretmanager.viewer on ${CA}, not the accessor role`, listedFor("vtv-ops-job"),
      `P6 ${CA_REF}: vtv-ops-job, not reading ${CA}`, `P8 ${READER("ops")}: the ops account bound beyond reading ` +
        `database-url-ops and ${CA}`]],
    ["a reader missing", (p) => (p.resource_changes = p.resource_changes.filter((c) => c.address !== READER("ops"))),
      [listedFor("vtv-ops-job"), `P6 ${CA_REF}: vtv-ops-job, not reading ${CA}`]],
    ["every reader missing", (p) => (p.resource_changes = p.resource_changes.filter((c) =>
      !c.address.startsWith("google_secret_manager_secret_iam_member.database_server_ca"))),
    [...["vtv-migrate-job", "vtv-ops-job", "vtv-web-run"].map(listedFor),
      ...["vtv-migrate-job", "vtv-ops-job", "vtv-web-run"].map((a) => `P6 ${CA_REF}: ${a}, not reading ${CA}`)]],
    ["a reader under a condition", (p) => Object.assign(p.resource_changes.find((c) => c.address === READER("web"))
      ?.change.after ?? {}, { condition: [{ expression: "request.time < timestamp(\"2027-01-01\")", title: "x" }] }),
    [`P6 ${READER("web")}: a binding with a condition`]],
    ["its container not planned", (p) => (p.resource_changes = p.resource_changes.filter((c) => c.address !== CA_REF)),
      [`P2 google_secret_manager_secret: ${CA}, on secrets.json but not planned`,
        ...["migrate", "ops", "web"].map((key) => `P6 ${READER(key)}: a binding on no planned bucket or secret`),
        ...["vtv-migrate-job", "vtv-ops-job", "vtv-web-run"].map(listedFor)]],
    ["its version's key missing", (p) => delete (p.variables.secret_versions?.value as Record<string, string>)[CA],
      ["P12 var.secret_versions: not the fixture's fixed fake value"]],
  ])("refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  // Held word for word: the readers are the three accounts by name, with no count, condition or other role.
  it("holds the readers' block in iam.tf and the container in secrets.tf word for word", () => {
    const code = (file: string): string => readFileSync(join(REPO, "infra/tofu", file), "utf8");
    expect(code("iam.tf")).toContain(['resource "google_secret_manager_secret_iam_member" "database_server_ca" {',
      "  for_each = {", "    migrate = google_service_account.migrate.member",
      "    ops     = google_service_account.ops.member", "    web     = google_service_account.web.member", "  }", "",
      `  secret_id = google_secret_manager_secret.this["${CA}"].secret_id`,
      '  role      = "roles/secretmanager.secretAccessor"', "  member    = each.value", "}", ""].join("\n"));
    expect(code("iam.tf").match(/database-server-ca/g)).toHaveLength(1);
    expect(code("secrets.tf")).toContain(`  for_each = toset([\n    "${CA}",\n    "database-url-migrate",\n`);
    expect(code("secrets.tf")).not.toMatch(/secret_version|secret_data/);
  });

  it("refuses a real plan whose versions name no CA, and passes one that does", () => {
    const plan = realPlan();
    expect(printedReal(plan)).toEqual([]);
    delete (plan.variables.secret_versions?.value as Record<string, string>)[CA];
    expect(printedReal(plan)).toEqual(["P12 var.secret_versions: a map whose keys are not the fixture's"]);
  });
});

describe("the database server's CA volume and mount (PT-11b5)", () => {
  const CA = "database-server-ca";
  const [DIRECTORY, VOLUMES, MOUNTS] = ["/database-server-ca", "volumes, not the database server's CA alone, " +
    "read-only by a version's number", "volume_mounts, not the CA's one mount at /database-server-ca"];
  const READERS = [[WEB, "web"], [MIGRATE, "migrate"], [OPS, "ops"]] as const;
  /** A reader's template and its one mounting container, as written or as planned. */
  const template = (p: Plan, at: string, part: Part): Block => (at === WEB ? webTemplate(p, part) :
    jobTemplate(p, at, part));
  const mounting = (p: Plan, at: string, part: Part): Block => (at === WEB ? container(p, "web", part) :
    jobContainer(p, at, part));
  const volumeOf = (p: Plan, at: string, part: Part): Block =>
    ((template(p, at, part).volumes ?? []) as Block[])[0] ?? {};
  const secretOf = (p: Plan, at: string, part: Part): Block =>
    ((volumeOf(p, at, part).secret ?? []) as Block[])[0] ?? {};
  const itemsOf = (p: Plan, at: string, part: Part): Block[] => (secretOf(p, at, part).items ?? []) as Block[];
  const mountsOf = (p: Plan, at: string, part: Part): Block[] => (mounting(p, at, part).volume_mounts ?? []) as Block[];
  /** `change` made written and planned. */
  const eachPart = (change: (p: Plan, part: Part) => void) => (p: Plan): void =>
    PARTS.forEach((part) => change(p, part));
  const p3 = (address: string, ...problems: string[]): string[] =>
    [address, `${address}[0]`].flatMap((a) => problems.map((problem) => `P3 ${a}: ${problem}`));
  const content = ["google_storage_bucket.content.name", "google_storage_bucket.content"];
  const bucket = (part: Part): Block => ({ name: sets(part, "content"), gcs: [part === "plan" ?
    { bucket: "offline-google-ci-content", mount_options: null, read_only: false } :
    { bucket: { references: content }, read_only: sets(part, false) }] });

  it("passes the good plan: one CA volume and one mount on the web container and each job's container", () => {
    expect(printed(GOOD)).toEqual([]);
    for (const [at, name] of READERS) {
      expect(nameOf(mounting(GOOD, at, "plan"))).toBe(name);
      expect(template(GOOD, at, "plan").volumes).toEqual([{ cloud_sql_instance: [], empty_dir: [], gcs: [], name: CA,
        nfs: [], secret: [{ default_mode: 292, items: [{ mode: 292, path: "server-ca.pem", version: "1" }],
          secret: CA }] }]);
      expect(mountsOf(GOOD, at, "plan")).toEqual([{ mount_path: DIRECTORY, name: CA, sub_path: null }]);
      expect(mountsOf(GOOD, at, "configuration")).toEqual([{ mount_path: { constant_value: DIRECTORY },
        name: { constant_value: CA } }]);
    }
    expect(container(GOOD, "clamav", "plan").volume_mounts).toEqual([]);
    expect(RULES.P3).toContain("no volume but the database server's CA, read-only by a version's number at one " +
      "directory of each reader");
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a wider default_mode, 0644", eachPart((p, part) => (secretOf(p, WEB, part).default_mode = sets(part, 420))),
      p3(WEB, VOLUMES)],
    ["a wider items.mode, 0666", eachPart((p, part) => {
      const [item = {}] = itemsOf(p, MIGRATE, part);
      item.mode = sets(part, 438);
    }), p3(MIGRATE, VOLUMES)],
    ["the item's mode left to the volume's", eachPart((p, part) => void delete itemsOf(p, OPS, part)[0]?.mode),
      p3(OPS, VOLUMES)],
    ["a second item", eachPart((p, part) => {
      const items = itemsOf(p, OPS, part);
      items.push({ ...items[0], path: sets(part, "other.pem") });
    }), p3(OPS, VOLUMES)],
    ["the version unset, so latest on the service",
      eachPart((p, part) => void delete itemsOf(p, WEB, part)[0]?.version), p3(WEB, VOLUMES)],
    ["the version latest", eachPart((p, part) => {
      const [item = {}] = itemsOf(p, WEB, part);
      item.version = sets(part, "latest");
    }), p3(WEB, VOLUMES)],
    ["another secret in its place", eachPart((p, part) => (secretOf(p, MIGRATE, part).secret = part === "plan" ?
      "database-url-migrate" : { references: ['google_secret_manager_secret.this["database-url-migrate"].secret_id',
        'google_secret_manager_secret.this["database-url-migrate"]', "google_secret_manager_secret.this"] })),
    p3(MIGRATE, VOLUMES)],
    ["a second volume", eachPart((p, part) => void (template(p, WEB, part).volumes as Block[]).push({
      name: sets(part, "scratch"), empty_dir: [{ medium: sets(part, "MEMORY") }] })), p3(WEB, VOLUMES)],
    ["the bucket mounted beside it", eachPart((p, part) => void (template(p, OPS, part).volumes as Block[])
      .push(bucket(part))), p3(OPS, VOLUMES)],
    ["the bucket mounted in its place", eachPart((p, part) => {
      template(p, WEB, part).volumes = [bucket(part)];
      (mountsOf(p, WEB, part)[0] ?? {}).name = sets(part, "content");
    }), p3(WEB, VOLUMES, MOUNTS)],
    ["no volume and no mount", eachPart((p, part) => {
      delete template(p, MIGRATE, part).volumes;
      delete mounting(p, MIGRATE, part).volume_mounts;
    }), p3(MIGRATE, VOLUMES, MOUNTS)],
    ["a sub_path on the mount", eachPart((p, part) => ((mountsOf(p, OPS, part)[0] ?? {}).sub_path =
      sets(part, "server-ca.pem"))), p3(OPS, MOUNTS)],
    ["the mount at another directory", eachPart((p, part) => ((mountsOf(p, WEB, part)[0] ?? {}).mount_path =
      sets(part, "/app"))), p3(WEB, MOUNTS)],
    ["a second mount of it", eachPart((p, part) => {
      const mounts = mountsOf(p, MIGRATE, part);
      mounts.push({ ...mounts[0], mount_path: sets(part, "/etc/ssl/certs") });
    }), p3(MIGRATE, MOUNTS)],
    ["the mount missing", eachPart((p, part) => void delete mounting(p, OPS, part).volume_mounts), p3(OPS, MOUNTS)],
  ])("P3 refuses %s, written and planned (F18)", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  // One part alone: the written version must name the CA's own key, whatever number it plans (F18).
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the written version another secret's key, its planned number unchanged", (p) => {
      const [item = {}] = itemsOf(p, WEB, "configuration");
      item.version = { references: ['var.secret_versions["database-url-web"]', "var.secret_versions"] };
    }, [`P3 ${WEB}: ${VOLUMES}`]],
    ["the planned version 0", (p) => {
      const [item = {}] = itemsOf(p, OPS, "plan");
      item.version = "0";
    }, [`P3 ${OPS}[0]: ${VOLUMES}`]],
  ])("P3 refuses %s (F18)", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  it("reads no planned values of a reader being destroyed, which has none", () => {
    const plan = bad((p) => {
      const web = p.resource_changes.find((c) => c.address === WEB0);
      if (web !== undefined) web.change = { actions: ["delete"], after: null as unknown as Record<string, unknown> };
    });
    expect(printed(plan).filter((r) => r.startsWith("P3"))).toEqual([]);
  });

  it("refuses a volume on any other Cloud Run job, as before PT-11b5", () => {
    const plan = bad((p) => add(p, "google_cloud_run_v2_job", { template: [{ template: [{ volumes: [{
      name: { constant_value: CA } }] }] }] }, { template: [{ template: [{ volumes: [{ name: CA }] }] }] }));
    expect(printed(plan).filter((r) => r.startsWith("P3"))).toEqual(
      ["P3 google_cloud_run_v2_job.x: a volume, which could mount a secret or the bucket"]);
  });

  // A secret volume is read-only by Cloud Run, and a mount has no field to make one writable (F18): the schema holds
  // a mount's three fields alone and no read_only on a secret volume, so a writable mount cannot be written.
  it("finds no field in the provider's schema that would make the CA's mount writable", () => {
    const fields = JSON.parse(readFileSync(join(REPO, "infra/policy/schema-fields.json"), "utf8")) as
      Record<string, string[]>;
    for (const type of ["google_cloud_run_v2_service", "google_cloud_run_v2_job"]) {
      const listed = fields[type] ?? [];
      expect(listed.filter((f) => /\.containers\.volume_mounts\./.test(f)).map((f) => f.split(".").pop()))
        .toEqual(["mount_path", "name", "sub_path"]);
      expect(listed.filter((f) => /\.volumes\.secret\./.test(f)).map((f) => f.split(".volumes.secret.")[1]))
        .toEqual(["default_mode", "items.mode", "items.path", "items.version", "secret"]);
    }
  });

  // Held word for word: one block in web.tf, two in jobs.tf, each the volume by number at mode 292 and its mount.
  it("holds the volume and the mount in web.tf and jobs.tf word for word", () => {
    const code = (file: string): string => readFileSync(join(REPO, "infra/tofu", file), "utf8");
    const volume = (indent: string): string => ["volumes {", `  name = "${CA}"`, "  secret {",
      `    secret       = google_secret_manager_secret.this["${CA}"].secret_id`, "    default_mode = 292",
      "    items {", '      path    = "server-ca.pem"', `      version = var.secret_versions["${CA}"]`,
      "      mode    = 292", "    }", "  }", "}", ""].map((line) => (line === "" ? "" : indent + line)).join("\n");
    const mount = (indent: string): string => ["volume_mounts {", `  name       = "${CA}"`,
      `  mount_path = "${DIRECTORY}"`, "}", ""].map((line) => (line === "" ? "" : indent + line)).join("\n");
    expect(code("web.tf")).toContain(volume("    "));
    expect(code("web.tf")).toContain(mount("      "));
    expect(code("jobs.tf").split(volume("      "))).toHaveLength(3);
    expect(code("jobs.tf").split(mount("        "))).toHaveLength(3);
    for (const file of ["web.tf", "jobs.tf"]) {
      const lines = code(file).split("\n").filter((line) => !line.trimStart().startsWith("#"));
      expect(lines.filter((line) => /latest|sub_path|gcs|nfs|empty_dir|cloud_sql_instance/.test(line))).toEqual([]);
    }
  });
});

/**
 * The database server's CA mode (PT-11b6, ADR-0229): Google's shared CA, `GOOGLE_MANAGED_CAS_CA`, written and planned
 * on the one instance, since Prisma's strict mode refuses a certificate naming no host (ADR-0226) and the owner chose
 * the shared CA (Q2). P15 refuses it missing, another mode, either half alone, and a CA pool. No negative fragment: a
 * fragment can only add a resource, and a second instance would test P15's count, not the mode.
 */
describe("the database server's CA mode (PT-11b6)", () => {
  const [MODE, PATH] = ["GOOGLE_MANAGED_CAS_CA", "settings.ip_configuration.server_ca_mode"];
  const [PLANNED, WRITTEN] = [`P15 ${INSTANCE}: ${PATH}, not ${MODE}`,
    `P15 ${INSTANCE}: ${PATH}, not written as ${MODE}`];
  /** The instance's one `ip_configuration` block, as written or as planned. */
  const network = (p: Plan, part: Part): Block => {
    const [first] = (instance(p, part).settings ?? []) as Block[];
    return ((first?.ip_configuration ?? []) as Block[])[0] ?? {};
  };
  /** The mode set to `mode` in the parts named, or left out of them when `mode` is undefined. */
  const mode = (value: string | undefined, ...parts: Part[]) => (p: Plan): void => parts.forEach((part) => {
    if (value === undefined) delete network(p, part).server_ca_mode;
    else network(p, part).server_ca_mode = sets(part, value);
  });
  /** The planned mode left out of `after` and marked in `after_unknown`, as `tofu show -json` writes an unknown. */
  const unknown = (p: Plan): void => {
    mode(undefined, "plan")(p);
    const change = p.resource_changes.find((c) => c.address === INSTANCE)?.change as { after_unknown?: Block };
    const [settings] = (change.after_unknown?.settings ?? []) as Block[];
    const [marks] = (settings?.ip_configuration ?? []) as Block[];
    expect(marks).toBeDefined();
    Object.assign(marks ?? {}, { server_ca_mode: true });
  };

  it("passes the good plan, the mode written and planned as the shared CA, and names it in P15's text", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(network(GOOD, "configuration").server_ca_mode).toEqual({ constant_value: MODE });
    expect(network(GOOD, "plan")).toMatchObject({ server_ca_mode: MODE, server_ca_pool: null });
    expect(RULES.P15).toContain("its server CA mode Google's shared CA, GOOGLE_MANAGED_CAS_CA, written and planned");
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the mode missing, so a default's", mode(undefined, ...PARTS), [PLANNED, WRITTEN]],
    ["the per-instance CA", mode("GOOGLE_MANAGED_INTERNAL_CA", ...PARTS), [PLANNED, WRITTEN]],
    ["the customer's own CA", mode("CUSTOMER_MANAGED_CAS_CA", ...PARTS), [PLANNED, WRITTEN]],
    ["the mode written alone, its planned value missing", mode(undefined, "plan"), [PLANNED]],
    ["the mode written alone, its planned value unknown", unknown, [PLANNED]],
    ["the mode planned alone, left unwritten", mode(undefined, "configuration"), [WRITTEN]],
    ["another mode written alone", mode("GOOGLE_MANAGED_INTERNAL_CA", "configuration"), [WRITTEN]],
    ["another mode planned alone", mode("CUSTOMER_MANAGED_CAS_CA", "plan"), [PLANNED]],
    ["the mode in lower case", mode("google_managed_cas_ca", ...PARTS), [PLANNED, WRITTEN]],
    ["the mode written from an input", (p) => (network(p, "configuration").server_ca_mode =
      { references: ["var.server_ca_mode"] }), [WRITTEN]],
    ["the mode written as a choice holding it", (p) => (network(p, "configuration").server_ca_mode =
      { constant_value: MODE, references: ["var.environment"] }), [WRITTEN]],
    ["another mode in a second written block", (p) => {
      const [first] = (instance(p, "configuration").settings ?? []) as Block[];
      (first?.ip_configuration as Block[]).push({ server_ca_mode: { constant_value: "GOOGLE_MANAGED_INTERNAL_CA" } });
    }, [WRITTEN]],
    ["a CA pool written", (p) => (network(p, "configuration").server_ca_pool = { constant_value: "projects/x/pool" }),
      [`P15 ${INSTANCE}: settings.ip_configuration.server_ca_pool, written or planned`]],
    ["the customer's own CA with its pool planned", (p) => {
      mode("CUSTOMER_MANAGED_CAS_CA", ...PARTS)(p);
      network(p, "plan").server_ca_pool = "projects/x/locations/y/caPools/z";
    }, [PLANNED, WRITTEN, `P15 ${INSTANCE}: settings.ip_configuration.server_ca_pool, written or planned`]],
  ])("P15 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  // The pinned provider's schema has the field, optional and computed, so unwritten the API would choose the mode.
  it("finds the mode and the pool in the pinned provider's schema, the mode optional and computed", () => {
    const fields = JSON.parse(readFileSync(join(REPO, "infra/policy/schema-fields.json"), "utf8")) as
      Record<string, string[]>;
    expect(fields.google_sql_database_instance).toEqual(expect.arrayContaining([PATH,
      "settings.ip_configuration.server_ca_pool"]));
    expect(JSON.stringify(SCHEMA)).toContain('"server_ca_mode":{"type":"string","optional":true,"computed":true}');
  });

  it("holds the instance's ip_configuration block in database.tf word for word", () => {
    const code = readFileSync(join(REPO, "infra/tofu/database.tf"), "utf8");
    expect(code).toContain(["    ip_configuration {", "      ipv4_enabled    = false",
      "      private_network = google_compute_network.this.id", '      ssl_mode        = "ENCRYPTED_ONLY"',
      `      server_ca_mode  = "${MODE}"`, "    }", ""].join("\n"));
    expect(code.split("\n").filter((line) => /server_ca_pool|custom_subject|rotation_mode/.test(line)
      && !line.trimStart().startsWith("#"))).toEqual([]);
  });
});

/**
 * The database's private name (PT-11b6b, ADR-0229's shared CA): one private Cloud DNS zone named from the instance,
 * seen from the one network alone, and one A record in it holding the instance's private IP; Cloud DNS the twelfth API.
 * P15 holds the two, P13 reads them as global with no place, and P7 the record's TTL as the owner's, none written.
 */
describe("the database's private name (PT-11b6b)", () => {
  const [ZONE, RECORD] = ["google_dns_managed_zone.database", "google_dns_record_set.database"];
  type Part = "configuration" | "plan";
  const part = (p: Plan, address: string, which: Part): Record<string, unknown> => (which === "plan"
    ? p.resource_changes.find((c) => c.address === address)?.change.after
    : p.configuration.root_module.resources.find((r) => r.address === address)?.expressions) ?? {};
  const unknown = (p: Plan, address: string): Record<string, unknown> => {
    const change = p.resource_changes.find((c) => c.address === address)?.change as { after_unknown?: object };
    return (change.after_unknown ??= {}) as Record<string, unknown>;
  };
  const drop = (address: string) => (p: Plan): void => {
    p.resource_changes = p.resource_changes.filter((c) => c.address !== address);
    p.configuration.root_module.resources = p.configuration.root_module.resources.filter((r) => r.address !== address);
  };
  const p15 = (address: string, ...problems: string[]): string[] => problems.map((x) => `P15 ${address}: ${x}`);
  const NETWORK_REF = { references: ["google_compute_network.this.id", "google_compute_network.this"] };
  const NAME = "abc123.def456.zz-offline1.sql-psa.goog.";
  const [DNS_NAME, RRDATAS] = [`dns_name, not written from ${INSTANCE}.dns_names alone`,
    `rrdatas, not written as ${INSTANCE}.private_ip_address alone`];
  const refs = (from: string, attribute: string) => ({ references: [`${from}.${attribute}`, from] });

  it("passes the good plan, enables Cloud DNS as the twelfth API and names the two types in P13 and P15", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(JSON.parse(readFileSync(join(REPO, "infra/policy/apis.json"), "utf8"))).toContain("dns.googleapis.com");
    expect(RULES.P13).toContain("private DNS zone and record, kept by Cloud DNS with no place");
    expect(RULES.P15).toContain("its private name: exactly one private DNS zone, seen from the one network alone, " +
      "named from the instance, and in it exactly one A record holding the instance's private IP alone, with no " +
      "routing policy");
    expect(printed(bad((p) => (p.resource_changes = p.resource_changes.filter((c) =>
      c.address !== 'google_project_service.this["dns.googleapis.com"]')))))
      .toEqual(["P1 google_project_service: the API dns.googleapis.com, on apis.json but not enabled"]);
  });

  it("passes the names once the instance exists, in Google's private services access form", () => {
    expect(printed(bad((p) => {
      part(p, ZONE, "plan").dns_name = NAME;
      part(p, RECORD, "plan").name = NAME;
      part(p, RECORD, "plan").rrdatas = ["10.9.0.3"];
      part(p, INSTANCE, "plan").private_ip_address = "10.9.0.3";
      Object.assign(unknown(p, ZONE), { dns_name: false });
      Object.assign(unknown(p, RECORD), { name: false, rrdatas: [false] });
      Object.assign(unknown(p, INSTANCE), { private_ip_address: false });
    }))).toEqual([]);
  });

  it("passes the record's address when OpenTofu plans it as a list whose one element is unknown", () => {
    expect(printed(bad((p) => {
      part(p, RECORD, "plan").rrdatas = [null];
      Object.assign(unknown(p, RECORD), { rrdatas: [true] });
    }))).toEqual([]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    // A missing resource is also refused for each thing it no longer writes.
    ["the zone missing", drop(ZONE), [...p15("google_dns_managed_zone", "0 planned, not exactly one"),
      ...p15(ZONE, "visibility, not written as private",
        `dns_name, not written from ${INSTANCE}.dns_names alone`, "networks, not the network's alone")]],
    ["the record missing", drop(RECORD), [...p15("google_dns_record_set", "0 planned, not exactly one"),
      ...p15(RECORD, `managed_zone, not written as ${ZONE}.name`, `name, not written as ${ZONE}.dns_name`,
        "type, not written as A", `rrdatas, not written as ${INSTANCE}.private_ip_address alone`)]],
    ["a second, public zone, as public-dns-zone's fragment", (p) => add(p, "google_dns_managed_zone", {
      name: { constant_value: "vtv-public" },
      dns_name: { constant_value: "example.com." } }, { name: "vtv-public", dns_name: "example.com.",
      visibility: "public" }), [...p15("google_dns_managed_zone", "2 planned, not exactly one"),
      ...p15("google_dns_managed_zone.x", `not ${ZONE}`)]],
    ["a second record, as second-dns-record's fragment", (p) => add(p, "google_dns_record_set", {
      managed_zone: { references: [`${ZONE}.name`, ZONE] }, name: { references: [`${ZONE}.dns_name`, ZONE] },
      type: { constant_value: "AAAA" }, rrdatas: { constant_value: ["fd00::1"] } }, { managed_zone: "vtv-database",
      type: "AAAA", rrdatas: ["fd00::1"], routing_policy: [], ttl: null }),
    [...p15("google_dns_record_set", "2 planned, not exactly one"),
      ...p15("google_dns_record_set.x", `not ${RECORD}`)]],
    ["the zone public", (p) => {
      part(p, ZONE, "configuration").visibility = { constant_value: "public" };
      part(p, ZONE, "plan").visibility = "public";
    }, p15(ZONE, "visibility, not written as private", "visibility, not planned as private")],
    ["the zone's visibility left to the provider's public default", (p) => {
      delete part(p, ZONE, "configuration").visibility;
      part(p, ZONE, "plan").visibility = "public";
    }, p15(ZONE, "visibility, not written as private", "visibility, not planned as private")],
    ["the zone's name a constant", (p) => {
      part(p, ZONE, "configuration").dns_name = { constant_value: NAME };
    }, p15(ZONE, DNS_NAME)],
    ["the zone's name a choice holding a constant", (p) => {
      const chosen = { constant_value: NAME, references: [INSTANCE] };
      part(p, ZONE, "configuration").dns_name = chosen;
    }, p15(ZONE, DNS_NAME)],
    ["the zone's name from an input", (p) => {
      part(p, ZONE, "configuration").dns_name = { references: ["var.domain"] };
    }, p15(ZONE, DNS_NAME)],
    ["the zone's name planned public", (p) => {
      part(p, ZONE, "plan").dns_name = "db.example.com.";
      Object.assign(unknown(p, ZONE), { dns_name: false });
    }, p15(ZONE, "dns_name, not planned as a private services access name")],
    ["the zone's name planned as Private Service Connect's", (p) => {
      part(p, ZONE, "plan").dns_name = "abc123.def456.zz-offline1.sql.goog.";
      Object.assign(unknown(p, ZONE), { dns_name: false });
    }, p15(ZONE, "dns_name, not planned as a private services access name")],
    ["the zone seen from no network", (p) => {
      delete part(p, ZONE, "configuration").private_visibility_config;
    }, p15(ZONE, "networks, not the network's alone")],
    ["the zone seen from a second network", (p) => {
      part(p, ZONE, "configuration").private_visibility_config = [{ networks: [{ network_url: NETWORK_REF },
        { network_url: { constant_value: "projects/x/global/networks/y" } }] }];
      part(p, ZONE, "plan").private_visibility_config = [{ gke_clusters: [], networks: [{}, {}] }];
    }, p15(ZONE, "networks, not the network's alone", "networks, more than one planned")],
    ["the zone seen from another network", (p) => {
      part(p, ZONE, "configuration").private_visibility_config = [{ networks: [{ network_url:
        { constant_value: "projects/x/global/networks/y" } }] }];
    }, p15(ZONE, "networks, not the network's alone")],
    ["a GKE cluster's view of the zone", (p) => {
      part(p, ZONE, "configuration").private_visibility_config = [{ networks: [{ network_url: NETWORK_REF }],
        gke_clusters: [{ gke_cluster_name: { constant_value: "projects/x/locations/y/clusters/z" } }] }];
    }, p15(ZONE, "private_visibility_config.gke_clusters, written or planned")],
    ["forwarding written", (p) => {
      part(p, ZONE, "configuration").forwarding_config = [{ target_name_servers: [{ ipv4_address:
        { constant_value: "10.9.0.9" } }] }];
    }, p15(ZONE, "forwarding_config, written or planned")],
    ["peering planned", (p) => {
      part(p, ZONE, "plan").peering_config = [{ target_network: [{ network_url: "projects/x/global/networks/y" }] }];
    }, p15(ZONE, "peering_config, written or planned")],
    ["DNSSEC and logging written", (p) => Object.assign(part(p, ZONE, "configuration"), {
      dnssec_config: [{ state: { constant_value: "on" } }],
      cloud_logging_config: [{ enable_logging: { constant_value: true } }] }),
    p15(ZONE, "dnssec_config, written", "cloud_logging_config, written")],
    ["the record in another zone", (p) => {
      part(p, RECORD, "configuration").managed_zone = { constant_value: "vtv-other" };
    }, p15(RECORD, `managed_zone, not written as ${ZONE}.name`)],
    ["the record at another name", (p) => {
      part(p, RECORD, "configuration").name = { constant_value: "db.example.com." };
      part(p, RECORD, "plan").name = "db.example.com.";
      Object.assign(unknown(p, RECORD), { name: false });
    }, p15(RECORD, `name, not written as ${ZONE}.dns_name`, "name, not planned as a private services access name")],
    ["the record a CNAME", (p) => {
      part(p, RECORD, "configuration").type = { constant_value: "CNAME" };
      part(p, RECORD, "plan").type = "CNAME";
    }, p15(RECORD, "type, not written as A", "type, not planned as A")],
    ["the record's address a constant", (p) => {
      part(p, RECORD, "configuration").rrdatas = { constant_value: ["10.9.0.3"] };
    }, p15(RECORD, RRDATAS)],
    ["the record planned with two addresses", (p) => {
      part(p, RECORD, "plan").rrdatas = ["10.9.0.3", "10.9.0.4"];
      Object.assign(unknown(p, RECORD), { rrdatas: [false, false] });
    }, p15(RECORD, "rrdatas, not planned as one address")],
    ["the record planned with no address", (p) => {
      delete part(p, RECORD, "plan").rrdatas;
      delete unknown(p, RECORD).rrdatas;
    }, p15(RECORD, "rrdatas, not planned as one address")],
    ["a second zone declared at another address, planning nothing", (p) => {
      p.configuration.root_module.resources.push({ address: "google_dns_managed_zone.other", mode: "managed",
        type: "google_dns_managed_zone", provider_config_key: "google", expressions: {} });
    }, p15("google_dns_managed_zone.other", `not ${ZONE}`)],
    ["the zone's name from the instance's connection name", (p) => {
      part(p, ZONE, "configuration").dns_name = refs(INSTANCE, "connection_name");
    }, p15(ZONE, DNS_NAME)],
    ["the zone's name from the instance's Private Service Connect name", (p) => {
      part(p, ZONE, "configuration").dns_name = refs(INSTANCE, "dns_name");
    }, p15(ZONE, DNS_NAME)],
    ["the zone's name from another instance", (p) => {
      part(p, ZONE, "configuration").dns_name = refs(`${INSTANCE}2`, "dns_names");
    }, p15(ZONE, DNS_NAME)],
    ["the zone's name planned in Google's form, then another domain", (p) => {
      part(p, ZONE, "plan").dns_name = `${NAME}example.com.`;
      Object.assign(unknown(p, ZONE), { dns_name: false });
    }, p15(ZONE, "dns_name, not planned as a private services access name")],
    ["the zone's name planned null, not unknown", (p) => {
      part(p, ZONE, "plan").dns_name = null;
      delete unknown(p, ZONE).dns_name;
    }, p15(ZONE, "dns_name, not planned as a private services access name")],
    ["the zone seen from the network's name", (p) => {
      part(p, ZONE, "configuration").private_visibility_config = [{ networks: [{ network_url:
        refs("google_compute_network.this", "name") }] }];
    }, p15(ZONE, "networks, not the network's alone")],
    ["the record in the zone's name field read as its DNS name", (p) => {
      part(p, RECORD, "configuration").managed_zone = refs(ZONE, "dns_name");
    }, p15(RECORD, `managed_zone, not written as ${ZONE}.name`)],
    ["the record at the zone's resource name", (p) => {
      part(p, RECORD, "configuration").name = refs(ZONE, "name");
    }, p15(RECORD, `name, not written as ${ZONE}.dns_name`)],
    ["the record's address the instance's public one", (p) => {
      part(p, RECORD, "configuration").rrdatas = refs(INSTANCE, "public_ip_address");
    }, p15(RECORD, RRDATAS)],
    ["the record's address another instance's", (p) => {
      part(p, RECORD, "configuration").rrdatas = refs(`${INSTANCE}2`, "private_ip_address");
    }, p15(RECORD, RRDATAS)],
    ["the record planned with an address not the instance's", (p) => {
      part(p, RECORD, "plan").rrdatas = ["10.9.0.4"];
      part(p, INSTANCE, "plan").private_ip_address = "10.9.0.3";
      Object.assign(unknown(p, RECORD), { rrdatas: [false] });
      Object.assign(unknown(p, INSTANCE), { private_ip_address: false });
    }, p15(RECORD, "rrdatas, not planned as the instance's private IP")],
    ["a routing policy in place of the address", (p) => {
      part(p, RECORD, "configuration").routing_policy = [{ wrr: [{ weight: { constant_value: 1 } }] }];
      part(p, RECORD, "plan").routing_policy = [{ wrr: [{ weight: 1, rrdatas: ["10.9.0.4"] }] }];
    }, p15(RECORD, "routing_policy, written", "routing_policy, planned")],
  ])("P15 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  // No TTL is written: its value is the owner's (P7), and none is on the owner's list yet.
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["written and planned", (p) => {
      part(p, RECORD, "configuration").ttl = { constant_value: 300 };
      part(p, RECORD, "plan").ttl = 300;
    }, [`P7 ${RECORD}: ttl, a time field written, not listed`, `P7 ${RECORD}: ttl, a time field planned, not listed`]],
    ["planned unknown", (p) => Object.assign(unknown(p, RECORD), { ttl: true }),
      [`P7 ${RECORD}: ttl, a time field planned, not listed`]],
  ])("P7 refuses the record's TTL %s, with no owner's value listed", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
    expect(timeFields.google_dns_record_set).toEqual(["ttl"]);
  });

  // The fixture's schema was read from the provider's source at v8.12.0, not cut from an offline schema; CI's
  // infrastructure job reads the pinned provider's own schema, and P7 refuses any difference either way.
  it("finds the instance's computed names and address and the record's optional TTL in the fixture's schema", () => {
    const json = JSON.stringify(SCHEMA);
    for (const field of ['"dns_name":{"type":"string","computed":true}', '"dns_names":{"type":["list",["object",',
      '"private_ip_address":{"type":"string","computed":true}', '"ttl":{"type":"number","optional":true}']) {
      expect(json).toContain(field);
    }
    const fields = JSON.parse(readFileSync(join(REPO, "infra/policy/schema-fields.json"), "utf8")) as
      Record<string, string[]>;
    expect(fields).toEqual(fieldList(SCHEMA));
    expect(fields.google_dns_record_set).toEqual(expect.arrayContaining(["ttl", "rrdatas",
      "routing_policy.wrr.weight"]));
  });

  it("holds dns.tf word for word", () => {
    const code = readFileSync(join(REPO, "infra/tofu/dns.tf"), "utf8").split("\n")
      .filter((line) => !line.startsWith("#")).join("\n");
    expect(code).toBe(['resource "google_dns_managed_zone" "database" {', '  name       = "vtv-database"',
      '  visibility = "private"', "", "  dns_name = one([",
      '    for entry in google_sql_database_instance.main.dns_names : entry.name if endswith(entry.name, ' +
      '".sql-psa.goog.")', "  ])", "", "  private_visibility_config {", "    networks {",
      "      network_url = google_compute_network.this.id", "    }", "  }", "}", "",
      'resource "google_dns_record_set" "database" {', "  managed_zone = google_dns_managed_zone.database.name",
      "  name         = google_dns_managed_zone.database.dns_name", '  type         = "A"',
      "  rrdatas      = [google_sql_database_instance.main.private_ip_address]", "}", ""].join("\n"));
  });
});

/**
 * The check job (PT-11a7, ADR-0230; C-8, S9): planned only with `workloads` and `first_deployment_checks` both on, as
 * the web account, with its image's own entrypoint, jobs.json's two plain names and no secret, volume or
 * `vpc_access`, one task, no OpenTofu guard against a destroy, and the owner's V44 and V45; OpenTofu's own validation
 * refuses the input on outside staging. The good plan holds the job as the pinned OpenTofu planned it offline. P11's
 * zeros, P12's staging rule under `--real`, the engine's refusal of `vpc_access` and the rest of its refused shapes are
 * PT-11a8's (the next block). The real plan removing the job, its delete alone with the input off, passes (ADR-0230
 * Decision 5).
 */
describe("the check job (PT-11a7)", () => {
  const listed = jobList[CHECKS];
  const [TARGET = "", BUCKET_NAME = ""] = listed.plain;
  const ON = "first_deployment_checks";
  const switchOff = (p: Plan): void => void (p.variables[ON] = { value: false });
  const unplanned = (p: Plan): void => void (p.resource_changes = p.resource_changes.filter((c) =>
    c.address !== `${CHECKS}[0]`));
  const notFixture = `P12 var.${ON}: not the fixture's fixed fake value`;
  /** A refusal of `rule`, written and planned. */
  const both = (rule: string, ...problems: string[]): string[] =>
    [CHECKS, `${CHECKS}[0]`].flatMap((a) => problems.map((problem) => `${rule} ${a}: ${problem}`));

  it("passes the good plan: the job as ADR-0230 writes it, as the web account, with jobs.json's two names", () => {
    expect(printed(GOOD)).toEqual([]);
    expect(listed).toEqual({ name: "vtv-checks-job", account: "vtv-web-run", container: "checks",
      image: "var.checks_image", plain: [TARGET, "GOOGLE_CLOUD_STORAGE_BUCKET"], secrets: {} });
    expect(plannedAt(GOOD, `${CHECKS}[0]`).deletion_protection).toBe(false);
    expect(jobTemplate(GOOD, CHECKS, "plan").service_account).toBe(WEB_ACCOUNT);
    expect(jobContainer(GOOD, CHECKS, "plan").env).toEqual([{ name: TARGET, value: "google", value_source: [] },
      { name: BUCKET_NAME, value: "offline-google-ci-content", value_source: [] }]);
    for (const field of ["vpc_access", "volumes"]) {
      expect(jobTemplate(GOOD, CHECKS, "plan")[field]).toEqual([]);
      expect(jobTemplate(GOOD, CHECKS, "configuration")).not.toHaveProperty(field);
    }
    expect([inputs[ON], GOOD.variables[ON]?.value]).toEqual([true, true]);
  });

  it("passes the input off with no job planned, which CI's fixture equality alone refuses, and so a real plan", () => {
    expect(printed(bad((p) => (switchOff(p), unplanned(p))))).toEqual([notFixture]);
    const real = realPlan();
    switchOff(real);
    unplanned(real);
    expect(printedReal(real)).toEqual([]);
  });

  it("says in P1's text that the job needs both inputs and has no OpenTofu guard against a destroy", () => {
    expect(RULES.P1).toContain("and the check job only with first_deployment_checks on too");
    expect(RULES.P1).toContain("OpenTofu's guard against a destroy on each but the check job, whose delete alone " +
      "with that input off is none planned");
  });

  /** The job at `job` planned for its delete alone, as an apply removing it plans it, with nothing planned after. */
  const removing = (job: string) => (p: Plan): void => {
    const change = p.resource_changes.find((c) => c.address === `${job}[0]`);
    const nothing = null as unknown as Record<string, unknown>;
    if (change !== undefined) change.change = { actions: ["delete"], after: nothing };
  };
  /** The check job planned for `actions`, its planned values kept, as a replacement plans it. */
  const replacing = (...actions: string[]) => (p: Plan): void => {
    const change = p.resource_changes.find((c) => c.address === `${CHECKS}[0]`);
    if (change !== undefined) change.change = { ...change.change, actions };
  };
  const OTHER = "registry.opentofu.org/example/google";
  /** What P6 and P7 say of a job planned with nothing after. */
  const emptied = (job: string): string[] => [`P6 ${job}[0]: a Cloud Run resource without service_account`,
    ...["max_retries", "timeout"].map((field) => `P7 ${job}[0]: template.template.${field}, not planned as listed`)];

  // Step 8b (ADR-0230 Decision 5): the input turned off after G1 plans the job's delete alone, which no rule reads as
  // a planned job; P12 reads the input off as it does with no job planned, refused in CI's fixture alone.
  it("passes the real plan of step 8b, which removes the job with the input off", () => {
    const real = realPlan();
    switchOff(real);
    removing(CHECKS)(real);
    expect(printedReal(real)).toEqual([]);
    expect(printed(bad((p) => (switchOff(p), removing(CHECKS)(p))))).toEqual([notFixture]);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the job's delete with the input on", removing(CHECKS), emptied(CHECKS)],
    ["the job's delete with the input planned as a string", (p) => {
      p.variables[ON] = { value: "false" };
      removing(CHECKS)(p);
    }, [`P1 var.${ON}: not planned true or false`, ...emptied(CHECKS),
      `P12 var.${ON}: not planned as the kind of value its input takes`]],
    ["the job's delete by another provider with the input off", (p) => {
      switchOff(p);
      removing(CHECKS)(p);
      const change = p.resource_changes.find((c) => c.address === `${CHECKS}[0]`);
      if (change !== undefined) change.provider_name = OTHER;
    }, [`P1 ${CHECKS}[0]: the provider ${OTHER}, not registry.opentofu.org/hashicorp/google`,
      `P1 ${CHECKS}: 1 planned with ${ON} off, not none`, ...emptied(CHECKS)]],
    ["the job's delete as a data source with the input off", (p) => {
      switchOff(p);
      removing(CHECKS)(p);
      const change = p.resource_changes.find((c) => c.address === `${CHECKS}[0]`);
      if (change !== undefined) change.mode = "data";
    }, [`P1 ${CHECKS}[0]: data.${CHECKS.split(".")[0] ?? ""}, not on resource-types.json`, ...emptied(CHECKS)]],
    ["the job's delete with values planned after it and the input off", (p) => (switchOff(p), replacing("delete")(p)),
      [`P1 ${CHECKS}: 1 planned with ${ON} off, not none`]],
    ["the job's update with the input off", (p) => (switchOff(p), replacing("update")(p)),
      [`P1 ${CHECKS}: 1 planned with ${ON} off, not none`]],
    ["the job forgotten, nothing planned after it, with the input off",
      (p) => (switchOff(p), removing(CHECKS)(p), replacing("forget")(p)),
      [`P1 ${CHECKS}: 1 planned with ${ON} off, not none`, ...emptied(CHECKS)]],
    ["the job's delete twice over, nothing planned after it, with the input off",
      (p) => (switchOff(p), removing(CHECKS)(p), replacing("delete", "delete")(p)),
      [`P1 ${CHECKS}: 1 planned with ${ON} off, not none`, ...emptied(CHECKS)]],
    ["the job's replacement with the input off", (p) => (switchOff(p), replacing("delete", "create")(p)),
      [`P1 ${CHECKS}: 1 planned with ${ON} off, not none`]],
    ["the job's replacement, created first, with the input off",
      (p) => (switchOff(p), replacing("create", "delete")(p)),
      [`P1 ${CHECKS}: 1 planned with ${ON} off, not none`]],
  ])("refuses under --real %s", (_, change, refusals) => {
    const real = realPlan();
    change(real);
    expect(printedReal(real)).toEqual(refusals);
  });

  it("reads the ops job's delete alone as before, with the input on, or off and the check job removed", () => {
    for (const off of [false, true]) {
      const real = realPlan();
      if (off) {
        switchOff(real);
        removing(CHECKS)(real);
      }
      removing(OPS)(real);
      expect(printedReal(real)).toEqual(emptied(OPS));
    }
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["the job planned with the input off", switchOff,
      [`P1 ${CHECKS}: 1 planned with ${ON} off, not none`, notFixture]],
    ["no job with both inputs on", unplanned, [`P1 ${CHECKS}: 0 planned with workloads and ${ON} on, not exactly one`]],
    ["the input planned as a string", (p) => (p.variables[ON] = { value: "true" }),
      [`P1 var.${ON}: not planned true or false`, notFixture]],
    ["the input not planned", (p) => delete p.variables[ON], [`P1 var.${ON}: not planned true or false`, notFixture]],
    ["the job protected from a destroy, which would keep it after G1", (p) =>
      void (plannedAt(p, `${CHECKS}[0]`).deletion_protection = true),
    [`P1 ${CHECKS}[0]: deletion_protection, not planned as false`]],
    ["the ops job unprotected, as the check job is", (p) =>
      void (plannedAt(p, `${OPS}[0]`).deletion_protection = false),
      [`P1 ${OPS}[0]: deletion_protection, not planned as true`]],
    ["two tasks", onJob(CHECKS, "outer", "task_count", 2), [`P1 ${CHECKS}[0]: template.task_count, not planned as 1`]],
    ["the job under another name", (p) => void (plannedAt(p, `${CHECKS}[0]`).name = "vtv-checks"),
      [`P1 ${CHECKS}[0]: name, not jobs.json's`]],
  ])("P1 refuses %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  const caVolume = (p: Plan, part: Part): unknown => (jobTemplate(p, OPS, part).volumes as Block[] | undefined);
  it.each<[string, (plan: Plan) => void, string[]]>([
    ["a command", onJob(CHECKS, "container", "command", ["sh"]),
      both("P3", "command stored on a job's container, not its image's own")],
    ["arguments", onJob(CHECKS, "container", "args", ["--target", "emulator"]),
      both("P3", "args stored on a job's container, not its image's own")],
    ["the CA's volume, as its three readers have it", (p) => PARTS.forEach((part) =>
      void (jobTemplate(p, CHECKS, part).volumes = caVolume(p, part))),
    both("P3", "a volume, which could mount a secret or the bucket")],
  ])("P3 refuses %s on the job (CTO, PT-11b5)", (_, change, refusals) => {
    expect(printed(bad(change)).filter((r) => r.startsWith("P3"))).toEqual(refusals);
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["running as the ops job's account", (p) => void (jobTemplate(p, CHECKS, "plan").service_account =
      WEB_ACCOUNT.replace("vtv-web-run", "vtv-ops-job")),
    [`P6 ${CHECKS}[0]: a Cloud Run resource not running as its own account on iam.json`]],
    ["retries other than V44", onJob(CHECKS, "inner", "max_retries", 3),
      ["P7 V44: template.template.max_retries, not written as the listed constant",
        `P7 ${CHECKS}[0]: template.template.max_retries, not planned as listed`]],
    ["a timeout other than V45", onJob(CHECKS, "inner", "timeout", "600s"),
      ["P7 V45: template.template.timeout, not written as the listed constant",
        `P7 ${CHECKS}[0]: template.template.timeout, not planned as listed`]],
    ["retries left to Google's 3", (p) => delete jobTemplate(p, CHECKS, "configuration").max_retries,
      ["P7 V44: template.template.max_retries, left to Google's default, not written"]],
    ["the ops image", (p) => void (jobContainer(p, CHECKS, "configuration").image = { references: ["var.ops_image"] }),
      [`P11 ${CHECKS}: the checks container's image, not its own image input alone`]],
    ["a secret", (p) => PARTS.forEach((part) => void (jobContainer(p, CHECKS, part).env = [
      ...((jobContainer(p, CHECKS, part).env ?? []) as Block[]), part === "plan" ?
        { name: "SESSION_SECRET", value: "", value_source: [{ secret_key_ref: [{ secret: "session-secret",
          version: "1" }] }] } :
        { name: { constant_value: "SESSION_SECRET" }, value_source: [{ secret_key_ref: [{
          secret: { references: ['google_secret_manager_secret.this["session-secret"].secret_id'] },
          version: { references: ['var.secret_versions["session-secret"]'] } }] }] }])),
    both("P14", "SESSION_SECRET, not on jobs.json", "SESSION_SECRET, not a plain value")],
    ["no bucket", (p) => PARTS.forEach((part) => void (jobContainer(p, CHECKS, part).env =
      ((jobContainer(p, CHECKS, part).env ?? []) as Block[]).filter((e) => nameOf(e) !== BUCKET_NAME))),
    both("P14", `${BUCKET_NAME}, on jobs.json, not set`)],
    ["the target from a secret", (p) => void (((jobContainer(p, CHECKS, "plan").env ?? []) as Block[])[0] = {
      name: TARGET, value: "", value_source: [{ secret_key_ref: [{ secret: "session-secret", version: "1" }] }] }),
    [`P2 ${CHECKS}[0]: ${TARGET}, from a secret, not on secrets.json`,
      `P14 ${CHECKS}[0]: ${TARGET}, not a plain value`]],
  ])("P2, P6, P7, P11 and P14 refuse %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
  });

  // Held word for word (S9): the inputs' validations, and the job, with no vpc_access, secret, volume or command.
  it("holds the inputs' validations in variables.tf and the job in jobs.tf word for word", () => {
    const code = (file: string): string => readFileSync(join(REPO, "infra/tofu", file), "utf8");
    expect(code("variables.tf")).toContain([`variable "${ON}" {`,
      '  description = "Whether the first-deployment check job is planned: on for G1 alone, in staging alone ' +
      '(ADR-0230)."', "  type        = bool", "  nullable    = false", "  validation {",
      `    condition     = !var.${ON} || var.environment == "staging"`,
      `    error_message = "${ON} may be true only when environment is staging."`, "  }", "}", ""].join("\n"));
    expect(code("variables.tf")).toContain(['variable "checks_image" {',
      '  description = "The check image (apps/ops/checks.Dockerfile), by digest: the check job\'s."',
      "  type        = string", "  nullable    = false", "  validation {",
      '    condition     = can(regex("^[a-z0-9][a-z0-9./_-]*@sha256:[0-9a-f]{64}$", var.checks_image))',
      '    error_message = "checks_image must name an image by its sha256 digest alone, with no tag."', "  }", "}",
      ""].join("\n"));
    const jobs = code("jobs.tf");
    expect(jobs.slice(jobs.indexOf('resource "google_cloud_run_v2_job" "checks" {'))).toBe([
      'resource "google_cloud_run_v2_job" "checks" {', `  count               = var.workloads && var.${ON} ? 1 : 0`,
      '  name                = "vtv-checks-job"', "  location            = var.region",
      "  deletion_protection = false", "", "  template {", "    task_count  = 1", "    parallelism = 1", "",
      "    template {", "      service_account = google_service_account.web.email", "      max_retries     = 0",
      '      timeout         = "300s"', "", "      containers {", '        name  = "checks"',
      "        image = var.checks_image", "", "        env {", `          name  = "${TARGET}"`,
      '          value = "google"', "        }", "        env {", `          name  = "${BUCKET_NAME}"`,
      "          value = google_storage_bucket.content.name", "        }", "      }", "    }", "  }", "}", ""]
      .join("\n"));
  });
});

/**
 * The check job's engine rules (PT-11a8; ADR-0230 "Not here"; C-8, S2, S9; plan P11 and P12). P1 refuses
 * `vpc_access` on the check job, written or planned, the migrate and ops jobs keeping theirs. With `--real`, P12
 * refuses `first_deployment_checks` on outside staging, as OpenTofu's own validation does, `workloads` on or off;
 * and it admits `checks_image`'s digest of zeros while the job is not planned, `workloads` or that input planned off,
 * every other image input's rule unchanged. A CI fragment can only add a resource, and P1 refuses a new Cloud Run
 * one, so each case is the policy suite's (as PT-10a12's, PT-11b5's, PT-11b6's and PT-11a7's).
 */
describe("the check job's engine rules (PT-11a8)", () => {
  const ON = "first_deployment_checks";
  const [VPC, STAGING_ONLY] = ["vpc_access, a path to the database's network", "on, with environment not staging"];
  const outside = [`P12 var.${ON}: ${STAGING_ONLY}`];
  const set = (name: string, value: unknown) => (p: Plan): void => void (p.variables[name] = { value });
  const unplanned = (p: Plan): void => void (p.resource_changes = p.resource_changes.filter((c) =>
    c.address !== `${CHECKS}[0]`));
  const workloadsOff = (p: Plan): void => (set("workloads", false)(p),
    void (p.resource_changes = p.resource_changes.filter((c) => !COUNTED.has(c.address.split("[")[0] ?? ""))));
  /** The job's delete alone, nothing planned after it, as step 8b's apply plans it (ADR-0230 Decision 5). */
  const removed = (p: Plan): void => {
    const change = p.resource_changes.find((c) => c.address === `${CHECKS}[0]`);
    const nothing = null as unknown as Record<string, unknown>;
    if (change !== undefined) change.change = { actions: ["delete"], after: nothing };
  };
  /** An image input's real path, its digest turned to zeros, as the bootstrap's input file holds an unbuilt image. */
  const zeros = (name: string) => (p: Plan): void =>
    set(name, String(p.variables[name]?.value).replace(/@sha256:[0-9a-f]{64}$/, IMAGE_ID))(p);
  const real = (...changes: ((p: Plan) => void)[]): string[] => {
    const plan = realPlan();
    for (const change of changes) change(plan);
    return printedReal(plan);
  };
  /** The images whose input P9 does not compare with the planned sidecar's, each zeros below. */
  const IMAGED = ["checks_image", "migrate_image", "ops_image", "web_image"];
  const vpc = (p: Plan, part: Part, job: string = OPS): unknown => jobTemplate(p, job, part).vpc_access;

  it("says so in P1's and P12's texts", () => {
    expect(RULES.P1).toContain("; no vpc_access on the check job, written or planned");
    expect(RULES.P12).toContain("but checks_image's digest of zeros while the check job is not planned, and " +
      "first_deployment_checks on in staging alone");
  });

  it.each<[string, (plan: Plan) => void, string[]]>([
    ["written and planned, as the other jobs have it", (p) => PARTS.forEach((part) =>
      void (jobTemplate(p, CHECKS, part).vpc_access = vpc(p, part))),
    [`P1 ${CHECKS}: ${VPC}`, `P1 ${CHECKS}[0]: ${VPC}`]],
    ["written alone", (p) => void (jobTemplate(p, CHECKS, "configuration").vpc_access = vpc(p, "configuration")),
      [`P1 ${CHECKS}: ${VPC}`]],
    ["planned alone", (p) => void (jobTemplate(p, CHECKS, "plan").vpc_access = vpc(p, "plan")),
      [`P1 ${CHECKS}[0]: ${VPC}`]],
    ["planned as an egress setting alone", (p) => void (jobTemplate(p, CHECKS, "plan").vpc_access =
      [{ egress: "ALL_TRAFFIC", network_interfaces: [] }]), [`P1 ${CHECKS}[0]: ${VPC}`]],
  ])("P1 refuses vpc_access on the check job %s", (_, change, refusals) => {
    expect(printed(bad(change))).toEqual(refusals);
    const plan = realPlan();
    change(plan);
    expect(printedReal(plan)).toEqual(refusals);
  });

  it("passes the migrate and ops jobs' vpc_access, and the check job's planned empty", () => {
    for (const [job, part] of [MIGRATE, OPS].flatMap((j) => PARTS.map((p): [string, Part] => [j, p]))) {
      expect((vpc(GOOD, part, job) as Block[]).length).toBe(1);
    }
    expect(jobTemplate(GOOD, CHECKS, "plan").vpc_access).toEqual([]);
    expect(printed(GOOD)).toEqual([]);
  });

  it.each<[string, ((p: Plan) => void)[], string[]]>([
    ["staging, the job planned", [], []],
    ["production, the job planned", [set("environment", "production")], outside],
    ["production, workloads off", [set("environment", "production"), workloadsOff], outside],
    ["production, the input off and no job", [set("environment", "production"), set(ON, false), unplanned], []],
    ["production, the input as a string", [set("environment", "production"), set(ON, "true")],
      [`P1 var.${ON}: not planned true or false`, `P12 var.${ON}: not planned as the kind of value its input takes`]],
    ["an environment not written as staging", [set("environment", "Staging")], outside],
    ["no environment planned", [(p) => delete p.variables.environment],
      ["P12 var.environment: not planned as the kind of value its input takes", ...outside]],
  ])("under --real, P12 reads the input on in %s", (_, changes, refusals) => {
    expect(real(...changes)).toEqual(refusals);
  });

  it("leaves CI's mode to the fixture's equality, staging and the input on", () => {
    expect([inputs.environment, inputs[ON]]).toEqual(["staging", true]);
    expect(printed(bad(set("environment", "production")))).toEqual(
      ["P12 var.environment: not the fixture's fixed fake value"]);
  });

  it.each<[string, ((p: Plan) => void)[], string[]]>([
    ["the input off, no job planned", [set(ON, false), unplanned], []],
    ["the input off, the job removed (step 8b)", [set(ON, false), removed], []],
    ["workloads off, the input on", [workloadsOff], []],
    ["production, the input off, no job planned", [set("environment", "production"), set(ON, false), unplanned], []],
    ["the job planned", [], fakeIn("checks_image")],
    ["the input planned as a string", [set(ON, "false"), unplanned], [`P1 var.${ON}: not planned true or false`,
      ...fakeIn("checks_image"), `P12 var.${ON}: not planned as the kind of value its input takes`]],
    ["the input not planned", [(p) => delete p.variables[ON], unplanned], [`P1 var.${ON}: not planned true or false`,
      ...fakeIn("checks_image"), `P12 var.${ON}: not planned as the kind of value its input takes`]],
  ])("under --real, P12 reads checks_image's digest of zeros with %s", (_, changes, refusals) => {
    expect(real(zeros("checks_image"), ...changes)).toEqual(refusals);
  });

  it.each<[string, ((p: Plan) => void)[], string[]]>([
    ["another image's zeros, the input off", [zeros("web_image"), set(ON, false), unplanned], fakeIn("web_image")],
    ["the jobs' and the web's zeros, the input off", [...IMAGED.map(zeros), set(ON, false), unplanned],
      fakeIn(...IMAGED.filter((name) => name !== "checks_image"))],
    ["the fixture's own checks_image, the input off", [set("checks_image", inputs.checks_image), set(ON, false),
      unplanned], fakeIn("checks_image")],
  ])("under --real, P12 still refuses %s", (_, changes, refusals) => {
    expect(real(...changes)).toEqual(refusals);
  });
});
