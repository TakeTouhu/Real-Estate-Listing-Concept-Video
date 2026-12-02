/**
 * The infrastructure policy engine (PT-10a2, ADR-0214). It reads OpenTofu's plan JSON (`tofu show -json`) and
 * refuses what a rule forbids. Each refusal names its rule id, an address and the problem. It prints no input's
 * value: an API's name only in the form of a Google API's, and an address as the plan writes it, so only an instance
 * key the code took from an input would show one. A later milestone adds the rule for what it builds, with its id.
 *
 * Like the preflight, it imports only `node:` built-ins and its own JSON lists, so the pinned Node.js image runs it
 * by type stripping with no network: `node infra/policy/check-plan.ts <plan.json>`. It prints each refusal and
 * exits 1; a file it cannot read as JSON is refused with one fixed line, never a piece of it. Vitest imports the
 * same rules.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import apis from "./apis.json" with { type: "json" };
import inputs from "./inputs.json" with { type: "json" };
import types from "./resource-types.json" with { type: "json" };

/** Each rule's id and what it holds. */
export const RULES = {
  P1: "No scheduler, trigger or other provider, and nothing OpenTofu itself runs (ADR-0054 Decision 7)",
  P12: "Exactly the listed inputs, none with a default, and CI's fixture holding their fixed fake values",
  P13: "Every location referencing var.region alone and planned in that region",
} as const;
export type RuleId = keyof typeof RULES;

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
/** Each planned instance, with its values after the change. */
const changes = (plan: unknown): Record<string, unknown>[] => list(object(plan).resource_changes).map(object);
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

  // The APIs this code enables are exactly apis.json, the list G1 compares the project with (ADR-0212 Decision 6).
  const enabled = new Set<string>();
  for (const change of changes(plan).filter((c) => c.type === "google_project_service" && c.mode === "managed")) {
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
  return found;
}

/** P12: the declared inputs are exactly the fixed set, none has a default, and each value is the fixture's. */
function p12(plan: unknown): Refusal[] {
  const found: Refusal[] = [];
  const refuse = (name: string, problem: string): void =>
    void found.push({ rule: "P12", address: `var.${name}`, problem });
  const fixed = own(inputs);
  const variables = own(rootModule(plan).variables);
  const given = own(object(plan).variables);
  for (const name of [...new Set([...variables.keys(), ...fixed.keys()])].sort()) {
    if (!fixed.has(name)) refuse(name, "an input not on inputs.json");
    else if (!variables.has(name)) refuse(name, "an input on inputs.json, not declared");
    else {
      const variable = object(variables.get(name));
      if ("default" in variable || variable.required !== true) refuse(name, "a default");
      // Compared, never printed: a value here could be a real one.
      const value = object(given.get(name)).value;
      if (JSON.stringify(value) !== JSON.stringify(fixed.get(name))) refuse(name, "not the fixture's fixed fake value");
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
 * P13: each configuration of the provider, an alias included, and every written location reference `var.region`
 * alone; every planned location is in the region.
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
  }
  return found;
}

/** Every refusal for a plan, by rule, each once; empty when the plan passes. */
export function checkPlan(plan: unknown): Refusal[] {
  const all = [...p1(plan), ...p12(plan), ...p13(plan)];
  const seen = new Set<string>();
  return all.filter((refusal) => {
    const key = `${refusal.rule} ${refusal.address}: ${refusal.problem}`;
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

const invoked = process.argv[1];
if (invoked !== undefined && import.meta.url === pathToFileURL(invoked).href) {
  const path = process.argv[2];
  if (path === undefined) {
    console.error("Usage: node infra/policy/check-plan.ts <plan.json>");
    process.exit(2);
  }
  let plan: unknown;
  try {
    plan = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // A fixed line: Node.js's own message would quote a piece of the file, and a value could be in it.
    console.error("Refused: not a plan's JSON");
    process.exit(1);
  }
  const refusals = checkPlan(plan);
  for (const { rule, address, problem } of refusals) console.error(`Refused: ${rule} ${address}: ${problem}`);
  if (refusals.length > 0) process.exit(1);
  console.log(`Policies passed: ${Object.keys(RULES).join(", ")}.`);
}
