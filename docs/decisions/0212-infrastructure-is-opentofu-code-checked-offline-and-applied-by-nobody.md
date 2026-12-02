# ADR-0212 — Infrastructure is OpenTofu code, checked offline and applied by nobody

Status: Accepted (PT-10a1, 2026-12-02), except Decision 7's time
limits, which are the CTO's default **pending the owner's answer to
PT-10 Q1**, not approved; the pull request is opened only once Q1 is
answered. A milestone of production readiness, part 2, approved by the
product owner on 2026-11-26 (row PT-10, gaps G-1 and G-2 of the PT-10
plan). No migration. ADR-0054 is not edited.

## Context

Before PT-10a1, `infra/` held a README and one grants file, and CI's
ten checks held no infrastructure code. PT-10 is to describe ADR-0054
Decision 1's uploads-only platform as code that CI checks offline on
every pull request; applying it is G1's, under the owner's
authorization A2. Nothing may schedule, trigger or loop (ADR-0054
Decision 7), and no credential may exist in code or CI. The CTO split
PT-10 into thirteen PRs; PT-10a1 lays the tool, the root and the
check, and measures whether a plan can run with no network at all
(the CTO's call C-4). The engine that reads the plan is PT-10a2's.

## Decision 1 — The tool and its one provider, pinned

- **OpenTofu 1.13.11** (released 2026-11-30), not Terraform: MPL-2.0,
  the same language and provider. CI downloads
  `tofu_1.13.11_linux_amd64.zip` from the release and checks its
  SHA-256, `3bbd0388…98ba` in full in `ci.yml`, before opening it. On
  the pin day the release's `SHA256SUMS` was checked against its GPG
  signature, by OpenTofu's key `E3E6 E43D 84CB 852E ADB0 051D 0C0A
  F313 E5FD 9F80`, and its cosign signature against its certificate,
  issued to `opentofu/opentofu`'s `release.yml` on `refs/heads/v1.13`.
  One pinned zip, not a container image (the CTO's S12 decision).
- **The provider `registry.opentofu.org/hashicorp/google`, exactly
  8.12.0** (2026-11-17), the only one. **Read from the registry's
  metadata** (`opentofu/registry`, `providers/h/hashicorp/google.json`,
  version 8.12.0), not from the registry itself: OpenTofu's registry
  serves OpenTofu's own signed build of it
  (`opentofu/terraform-provider-google`), whose zips differ from
  HashiCorp's, and its 15 targets' SHA-256 values are the lock file's
  15 `zh:` hashes. The lock file holds that build's hashes: the `h1:`
  hash OpenTofu computed installing its `linux_amd64` zip (SHA-256
  `3d9eee56…7eb5c`, matching the build's `SHA256SUMS`, which OpenTofu's
  key signs), and a `zh:` hash for each zip that list names.
  `init -lockfile=readonly` refuses a provider whose bytes match no
  hash (measured with one hash changed).

## Decision 2 — One flat root, its inputs and the fixture

`infra/tofu/` is the one root: `versions.tf`, `providers.tf` (project
and region only), `variables.tf`, `apis.tf`, `outputs.tf`,
`ci-fixture.tfvars` and the lock file. No module and no subfolder.
The inputs are `project_id`, `region`, `domain`, `environment` and
`ops_runners`, each validated and **none with a default**; the real
values are G1's, in a file outside the repository. `ops_runners`
takes one or two different `user:` principals (ADR-0207 Q1; the CTO's
call C-9). Each later milestone adds the inputs its resources use.

The fixture is fake: project `offline-google-ci` (Google refuses a
project id holding `google`, inferred), region `zz-offline1`, which
the offline plan accepts (measured), `app.example.com` and
`user:runner@example.com`. `.gitignore` keeps out `.terraform/`,
state, plans, `plan.json` and every `.tfvars` but the fixture; a test
fails if Git tracks any of them.

## Decision 3 — No backend, no override, no other root

The root has no `backend` block (the CTO's call C-2): CI plans on the
local backend with an empty state. At G1 a person works in a copy of
the root outside the repository, adds one file holding:

```hcl
terraform {
  backend "gcs" {}
}
```

and gives `tofu init` the bucket (Q13) and a prefix through
`-backend-config`, from a file also outside the repository. No
override file, `.tofu` file, JSON-syntax file or `.tf` file outside
`infra/tofu/` is allowed (Decision 4).

## Decision 4 — The preflight, before the provider is fetched

`infra/policy/preflight.ts` reads the repository as text, with no
network, before `tofu init` (the CTO's call C-3, step 2); only the
checkout and the tool's download come before it. It refuses:
a `terraform` block other than `versions.tf`'s pinned one, word for
word; a `module`, `backend`, `cloud`, `provisioner`, `connection` or
`import` block; a resource, data or ephemeral type not starting
`google_`, a provider other than `google`, or a `provider` meta-
argument anywhere outside a string, each of which would make `init`
fetch another provider; a resource, data, ephemeral or provider
header in any form but plain quoted labels and `{` ending the line,
so no escape in a label, which HCL decodes, and no body beside it; a
block comment, which could hide a line from its reading; a lock file
holding anything but the one provider at 8.12.0 with its hashes; any
file in `infra/tofu/` but its listed kinds (`override.tf` and
`*_override.tf` included) or any subfolder; and any OpenTofu file,
state or plan elsewhere. A header is any line whose keyword is
followed by a space, a quote, `{` or the line's end, as HCL allows,
so `module"x"{` is one; HCL puts no line break inside a header
(measured with the pinned tool). It imports only `node:` built-ins,
so the pinned Node.js image runs it by type stripping, on by default
from Node.js 22.18: ADR-0192 measured Node.js v22.23.5 in an image
built in CI from this same base digest, and it ran locally on
22.23.4. Vitest runs it on the repository and on copies with one
change each.

## Decision 5 — The offline check

`init -backend=false -input=false -lockfile=readonly` runs on the
runner, in a copy of the root, with no credential: the pinned Node.js
image holds no CA bundle. Then `fmt -check`, `validate`, `plan
-refresh=false -lock=false` on the fixture, `show -json` and
`providers schema -json` run in that image with `--network none`, a
read-only root, no capability, `no-new-privileges`, the runner's user,
and `TMPDIR` in the root's copy. **Measured:** the provider refuses to
plan with no credential; given the fixed dummy token
`offline-plan-not-a-token` it plans with no network, and the token
appears in no output. The provider's plugin socket lives in `TMPDIR`:
a 108-character temp path stopped it (measured), so the path is
`/work/tmp`. No other OpenTofu command is run; the guard refuses
`apply`, `import`, `state`, `-target`, `-backend-config` and the rest.

## Decision 6 — The APIs this code enables

`apis.tf` enables exactly `artifactregistry`, `cloudresourcemanager`,
`compute`, `iam`, `logging`, `run`, `secretmanager`,
`servicenetworking`, `sqladmin` and `storage`, with
`disable_on_destroy = false`. No scheduler, event, task, workflow,
function, build or messaging API is **enabled by this code**; a new
project may have others on, so G1 compares the project's enabled
services against `apis.json` (the CTO's call C-22). Until `apis.json`
exists (the plan puts it in PT-10a2), the output `enabled_services`,
this milestone's own addition, names the same list for it.

## Decision 7 — The eleventh check and its limits

The `infrastructure` job is the eleventh check: `ubuntu-24.04`,
`contents: read`, env `TOFU_VERSION`, `TOFU_SHA256` and `NODE_IMAGE`
(the images' one base digest), and no secret, login, backend, cache or
`id-token`. The image guard gains a third kind, `TOOL_JOBS`: no build,
each step word for word, and every `docker run` offline, confined and
the runner's user; the no-`docker`-elsewhere rule now names it too.

**Time limits, the CTO's default pending PT-10 Q1:** the job at most
20 minutes; steps 5 (checkout), 3 (fetch), 3 (preflight), 5 (init)
and 5 (offline check). They are not the owner's answer; a different
answer changes them before the pull request is opened.

## The offline probe (C-4)

Measured on 2026-12-02 and **not committed** (the CTO's S11 decision):
a throwaway root with one of each of 32 resource types the PT-10 plan
and the CTO's decisions use, the network, bucket, registry, secret,
account, role, Cloud SQL, logging, audit, Cloud Run and load balancer
types alike, planned 34 creates on the same provider build in about
one second with no network (an empty network namespace), the dummy
token and the fake region; `show -json` and `providers schema -json`
also ran offline, the schema naming the one provider. So no fallback
is chosen; each later milestone's CI plan still proves its own types.

## Not decided here

- How often OpenTofu and the provider are re-pinned (`TODO.md`).
- The engine, its rules and the negative fragments: PT-10a2 onwards.
- Every owner value (PT-10 Q2 to Q13): no later resource is written.

## Consequences

- A pull request shows 11 checks. A pull request that adds a second
  provider, a module, a backend, an override file or OpenTofu code
  outside `infra/tofu/` fails before the provider is fetched; one whose
  code does not plan offline fails in the offline step.
- `tsconfig.json` includes `infra/**/*.ts`.

## Risks

- **The registry is first read in CI.** The build environment's proxy
  refused `registry.opentofu.org`, so the registry's own answer is
  first seen in CI; the lock file then fails closed.
- **The tool and provider are fetched on every run.** Each is pinned
  by hash, and every later step has no network.
- **A later provider may plan only online.** The pin holds the build
  measured here; an upgrade is a reviewed PR whose CI plan proves it.
