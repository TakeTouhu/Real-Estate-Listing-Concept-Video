# API Changes — PT-10a2

The infrastructure policy engine's core: rule ids, P1, P12 and P13
(ADR-0214). Production readiness, part 2. **No API change**: no route,
request, response, stored value, setting, permission or migration
changes, and no application code. What changes is a new engine,
`infra/policy/check-plan.ts`, with its lists `apis.json`, `inputs.json`
and `resource-types.json`, a first negative fragment and one more step
in CI's `infrastructure` job. Nothing is applied, deployed or pushed.
The repository keeps no OpenAPI file; this summary is the change
record.

## The engine

It reads a plan's JSON and refuses, each line naming its rule:

- **P1:** a resource or data source type not on the allowlist (today
  `google_project_service` alone), a scheduler, trigger or event type
  by name, another provider, a module, a provisioner, an execution
  token, a secret's rotation or topics, and any API but exactly the
  ten of `apis.json`.
- **P12:** an input not on `inputs.json`, a listed one not declared,
  a default, and a fixture value other than its fake one.
- **P13:** a provider region, an alias's included, or a written
  location referencing anything but `var.region` alone, a planned
  location outside the region (compared without case), and a secret
  replicated automatically. The plan keeps references, not text, so
  the preflight now also refuses a `location` or `region` written as
  anything but `var.region` alone, such as `upper(var.region)`. A
  location planned null is not refused.

A file that is not JSON is refused with one fixed line, quoting none
of it, and an API name is printed only in a Google API's form.

To check a plan locally, after the plan of `docs/api-changes-pt-10a1.md`:

```bash
tofu show -json ci.tfplan > plan.json
node <repository>/infra/policy/check-plan.ts plan.json
```

## The CI job

`infrastructure`'s offline step also plans each
`tests/infra/negative/*.tf.fragment`, copied alone into the root's
copy. The new step **Check the policies** (3 minutes, the CTO's value
inside the owner's 20-minute job limit) runs the engine with no
network: the plan must pass, and each fragment's plan must be refused
by exactly the rule its first line names. Still 11 checks.

## Tests

- `tests/infra/policy.test.ts`: the good plan
  (`tests/infra/fixtures/plan-good.json`) passes; each bad plan, the
  good one with one change, is refused with the engine's exact lines;
  the engine run by Node.js exits 0 and 1; it imports only `node:` and
  its JSON; `apis.json` is the list `apis.tf` enables; and each
  fragment names one rule the engine holds.
- `tests/infra/preflight.test.ts`: a location or region written as a
  function of `var.region`, a template, a name or across lines is
  refused, and `var.region` at any depth passes.
- `tests/container-images.test.ts`: the offline step's new lines and
  the new step, word for word.
