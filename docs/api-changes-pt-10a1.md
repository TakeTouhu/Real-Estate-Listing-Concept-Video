# API Changes — PT-10a1

OpenTofu and its Google provider pinned, an offline infrastructure
check and its preflight (ADR-0212). Production readiness, part 2.
**No API change**: no route, request, response, stored value, setting,
permission or migration changes, and no application code. What
changes is a new OpenTofu root under `infra/tofu/`, its preflight
`infra/policy/preflight.ts`, an eleventh CI job and the image guard's
third job kind. Nothing is applied, deployed or pushed. The repository
keeps no OpenAPI file; this summary is the change record.

## The root

`infra/tofu/` pins OpenTofu 1.13.11 and
`registry.opentofu.org/hashicorp/google` 8.12.0, with the lock file's
hashes, and holds no backend. It enables ten Google APIs, has five
inputs with no default, and plans offline on `ci-fixture.tfvars`,
whose values are all fake. To check it locally, with OpenTofu 1.13.11
on the path and no Google credential in the environment, in a copy of
the root outside the repository:

```bash
node infra/policy/preflight.ts .
root="$(mktemp -d)" && cp -R infra/tofu/. "$root" && cd "$root"
tofu init -backend=false -input=false -lockfile=readonly
GOOGLE_OAUTH_ACCESS_TOKEN=offline-plan-not-a-token tofu plan \
  -refresh=false -lock=false -input=false \
  -var-file=ci-fixture.tfvars -out=ci.tfplan
```

The token is a fixed dummy that reaches nothing. Only CI's plan runs
with no network at all; this local plan is not cut off from it, so
"checked offline" holds for CI's step alone.

## The CI job

`infrastructure`, the eleventh check: it fetches the tool and checks
its SHA-256, runs the preflight in the pinned Node.js image with no
network, fetches the provider on the runner with no credential, then
runs `fmt -check`, `validate`, `plan`, `show -json` and `providers
schema -json` in that image with no network. Its 20-minute job limit
is the owner's answer to PT-10 Q1 (2026-12-02 08:48Z); the step
limits, 3 to 5 minutes each, are the CTO's values inside it, as that
answer recommended.

## Tests

- `tests/infra/preflight.test.ts`: the repository passes; a copy of
  the root fails with a second provider, another version, source or
  tool, a backend or cloud block, a module, provisioner, connection
  or import block, written with or without spaces, another
  provider's resource, data, ephemeral or provider block, a label
  holding an escape, a header with a body beside it, a provider
  meta-argument, a second `terraform` block, a block comment, an
  override, `.tofu`, JSON or input file, a subfolder, OpenTofu
  outside `infra/tofu/`, and a lock file that is not the one
  provider with its hashes; an argument named like a block passes.
  Git tracks no state, plan or input file but the fixture, and
  ignores them.
- `tests/container-images.test.ts`: the `TOOL_JOBS` kind holds the
  job's keys, env and steps word for word, every `docker run`
  offline, confined and the runner's user, the OpenTofu subcommands
  allowed, the one `init` line and the one `GOOGLE_` name; the
  no-`docker`-elsewhere rule names it.

## The runtime images carry no npm, npx or corepack

Added in this pull request after GHSA-ghv9-86vm-4v8m, a critical
advisory against `cross-spawn` 7.0.6 inside the base image's own npm,
turned the image scans red (ADR-0213). Each image's own stage, web,
worker, ops and migration, now first removes
`/usr/local/lib/node_modules` and the `npm`, `npx` and `corepack`
links, as root, and the build fails if any of them is still reachable.
No entrypoint, command or API changes: each image runs `node` (the
worker its refusal) as before. The build stages and the worker's
media stage keep corepack for pnpm. `worker-image`'s layer check now
sets the image's top four layers aside, the removal and the three
`COPY` lines; `tests/container-images.test.ts` requires the removal
line in each runtime stage.
