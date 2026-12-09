# ADR-0237 — The worker's environment schema and start check

Status: Accepted (PT-14a1, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, calls C-1 to C-5 and findings F4, F13, S1, S2,
S13 and S18. A milestone of production readiness, part 2, approved by
the product owner on 2026-11-26. No migration; CI still runs 13
checks. Nothing calls the check yet: PT-14a2 points the worker's
`main.ts` at it and retires the Phase 0 self-check.

Builds on: ADR-0151 (Decision 4: the worker's start is checked when
its runtime is assembled; Decision 5: a start check loads no adapter),
ADR-0159 (the storage pair, and that neither `NODE_ENV` value vouches
for the other), ADR-0184 (the settings that widen what Node.js
trusts), ADR-0226 (a production database address verifies its
server), ADR-0205 (the ops command's exit codes and its start check on
the raw environment), ADR-0182 (a log message is a constant), ADR-0075
Decision 3 (the composer proves each disclosure image is the reviewed
one) and ADR-0176 Decision 4 (where the image puts those images).

## Context

The worker's start file runs the Phase 0 bootstrap, which parses the
web app's whole schema. That schema requires the session secret and
the health token of every process that parses it, and the worker uses
neither; giving them to the worker would widen what a compromised
worker exposes. No production start of the worker is checked: its
image runs no Node.js (ADR-0176 Decision 1), and the only assembly of
its runners is the development one, which refuses production.

Part 2 gives the worker a production runtime (PT-14 to PT-16). Its
start must be refused, with a reason an operator can act on, before
anything is built.

## Decision 1 — The worker's own schema (C-1, F13, S18)

`workerEnvSchema` in `@app/shared` names `NODE_ENV`, `DATABASE_URL`,
`GOOGLE_CLOUD_STORAGE_BUCKET`, `GOOGLE_CLOUD_STORAGE_ENDPOINT` and
`LOG_LEVEL`, each taken from the web app's schema, not copied. The
storage pair's rules and the production address's TLS rules are
functions the web app's schema and the worker's both run
(`cloudStorageIssues`, `databaseAddressIssues`). The web app's schema
accepts and refuses exactly what it did, in the same order.

No session, health or signing secret, and nothing of a provider: the
route's settings are PT-25's. Settings the worker does not name are
ignored, never kept.

The trust-widening rule runs on the raw environment, as the ops
command's start check does, since the worker's schema does not name
those settings. They are `NODE_DEBUG`, `NODE_TLS_REJECT_UNAUTHORIZED`,
`NODE_OPTIONS`, `NODE_USE_SYSTEM_CA` and `OPENSSL_CONF` (ADR-0159,
ADR-0167, ADR-0184).

`loadWorkerEnv` never throws and caches nothing. A refusal carries the
names of the refused settings, drawn only from the schema's keys (C-1):
a refused trust-widening setting refuses the environment unnamed. It
carries no value, no message and none of the schema's text. It also
carries the configured `NODE_ENV` when that one setting can be read
alone.

## Decision 2 — The start check's rules (C-2)

`checkWorkerStart` in `apps/worker/src/production/start-check.ts`
reads the worker's configuration and the image's disclosure images,
and nothing else: no database, store or provider is asked, no process
is launched and no adapter is built. Each rule is a closed code, and
the line names every problem the rules find on that start:

- **`NOT_PRODUCTION`, `NODE_ENV_MISMATCH`.** The production worker
  starts only where both `NODE_ENV` values say production. Neither
  saying it is `NOT_PRODUCTION`; one alone is `NODE_ENV_MISMATCH`.
  Where the configured value cannot be read, the ambient one decides
  alone, as the web app's check does.
- **`ENVIRONMENT_INVALID`**, with the refused settings' names.
- **`DATABASE_URL_UNSET`.** Its TLS rules are the schema's.
- **`STORAGE_NOT_GOOGLE`.** A bucket, and no emulator's endpoint.
- **`NO_PRODUCTION_ROUTE`** (Decision 3).
- **`DISCLOSURE_ASSETS_INVALID`** (Decision 6).

A rule that needs no parsed setting is judged on every start. The
database and store rules need one, so they are judged only when the
environment parses; a start refused as `ENVIRONMENT_INVALID` may
reveal them once it is fixed.

## Decision 3 — No route, no start (C-3, S1)

The production routes are a typed, empty constant in
`start-check.ts`. No setting, file or argument is read for it, so
nothing configurable lifts the refusal: every production start of the
worker is refused until a route exists. A static test pins the
constant's text. Only PT-25's milestone changes it, and turning
anything on stays behind A5 and A6.

This keeps production dormant by structure: the steps PT-14 builds can
only move work a route has started.

## Decision 4 — Both `NODE_ENV` values (C-4, F4, S2)

The configured value comes through the schema. The ambient value is
the process's own `process.env.NODE_ENV`, read inside the check at the
point of decision and never passed in; tests stub it. No bundle step
fixes it.

In the image both values come from the same variable, so a mismatch is
reachable only in a test or with an injected loader. The rule's force
is that no test, and no loader alone, can make a production start: the
process itself must say production too.

## Decision 5 — One line, and the exit codes (C-5, S13)

A refused start writes one line through the logger: the constant
message `worker start refused`, its closed `problems` and the refused
settings' names as `variables`, beside the logger's own `severity` and
`time`. Never a value, an error's text or a stack. The line is written
at error level, which every level of the logger writes.

The exit codes follow the ops command's: 0 done, 2 arguments refused,
3 a pass stopped, 4 not started. A refused start sets 4. The exit code
is set, never forced, so the line is not lost on a pipe.

## Decision 6 — The disclosure images, by the composer's own check

The images in `/app/assets/disclosure` must each be the reviewed one.
The DS-1 guard (ADR-0071, ADR-0075) lets no application read the
images' table, so the start check does not read it. It asks the
composer's own check instead, `disclosureLayersAreReviewed`, which
reads and hashes each image as a run does; any image that cannot be
read counts as not reviewed. The plan named this option. The check
compares each image's SHA-256, which fixes its size too.

The check is reached through a narrow subpath,
`@app/storage/disclosure-check`, so the start check loads no other
adapter's code (ADR-0151 Decision 5). The composer still checks each
image before every use.

## Considered and not done

- **The web app's schema for the worker.** It would hand the worker
  the web app's secrets.
- **A route read from `VIDEO_PROVIDER`.** One setting would lift the
  refusal (S1).
- **An ambient value passed in.** A caller could vouch for it (F4).
- **A named exception in the DS-1 guard** for the start check. It
  would loosen a guard to read a table the composer already checks.
- **The image's checksum list** (`/app/assets/disclosure.sha256`).
  The image's own check reads it; the worker trusts the table the
  composer uses.

## Consequences

- Nothing runs differently: no file calls `checkWorkerStart` until
  PT-14a2, and the image still refuses by default.
- The check is asynchronous, as the composer's file reads are.
- `@app/storage` gains one subpath; its index is unchanged.
- When PT-25 adds a route, the start may pass; until then, a complete
  production environment is refused with `NO_PRODUCTION_ROUTE` alone.

## Tests

`packages/shared/src/worker-env.test.ts`: the schema's keys, no web
secret needed or kept, the storage and TLS rules, the trust-widening
rule on the raw environment, names without values, and the configured
`NODE_ENV` read alone. `packages/shared/src/env.test.ts` gains two
tests that the web app's schema refuses and accepts as before, in the
same order; its other tests pass unchanged.

`apps/worker/src/production/start-check.test.ts`: each rule alone
where it can occur alone, and together, with the ambient value
stubbed; `variables` only the schema's keys; a complete production
environment with provider settings beside it and the committed images
gives exactly `NO_PRODUCTION_ROUTE` and exit 4, by the rules and by
`checkWorkerStart`; the composer's check takes the committed images
and refuses a changed or missing one; the line's exact keys and no
value in it; exit 4 set, never forced; and a static test of the file's
text: the route constant, one read of `process.env`, its imports, and
the images' default directory.
