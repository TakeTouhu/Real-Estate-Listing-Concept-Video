# ADR-0206 — The ops image runs the provisioning command and nothing else

Amends ADR-0066 Decision 2 (who holds the privilege), as a
recommendation for PT-10.

Status: Accepted (PT-9b, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26 (row
PT-9 of the plan named in
`docs/production-readiness-part2-gap-analysis.md`: the ops image, so an
operator can set up a customer's plan in production). No migration.
PT-9b builds Decisions 1 to 3 and 5. Decision 4 is a recommendation
that PT-10 encodes; nothing here deploys it. PT-9c1 takes no ADR of its
own (the CTO's split, call C-2): what it is to build is recorded here
as "Built in PT-9c1", planned, not built. ADR-0066 itself is not edited.

## Context

`provision-subscription` (ADR-0066 Decision 1, hardened by ADR-0205)
ran only through `tsx`, a development dependency, from a checkout. The
workspace packages it imports export TypeScript source, and the
migration image refuses the Prisma client the command needs (ADR-0192
Decision 4). Every first customer needs a plan before it can upload
(ADR-0194), so production needs an artifact that runs the command, and
nothing else, from CI.

ADR-0066 Decision 2 makes the privilege "the database credentials of
whoever runs it". The CTO's review found that a job can narrow this
only if a run cannot change what the job executes: code that
`NODE_OPTIONS` loads runs before any check in the command (ADR-0184
Decision 1; the CTO's S1 and F2), and the migration image's entrypoint
is the whole Prisma CLI (S2).

## Decision 1 — Contents and entrypoint

`apps/ops/Dockerfile`, with its own ignore file of exactly the 22
required lines, builds `vtavision-ops:ci` on ADR-0175's pinned base:

- `/app/provision-subscription.mjs`, the command bundled;
- `/app/node_modules/.pnpm/@prisma+client@…`, the client's one folder
  copied whole, with the generated `.prisma/client` and one engine,
  `libquery_engine-debian-openssl-3.0.x.so.node`, and without its link
  to the Prisma CLI;
- `/app/node_modules/@prisma/client`, a link into that folder, so
  `.prisma/client` resolves beside it;
- `ca-certificates`; `NODE_ENV=production`, so ADR-0205's start check
  runs, and `SSL_CERT_FILE` and `SSL_CERT_DIR`; user `1000:1000`.

**The entrypoint is the bundle**: `node /app/provision-subscription.mjs`,
with no `CMD`, so a run with no arguments prints the usage and exits 2.
The image holds no Prisma CLI, schema engine, migrations, TypeScript,
`tsx`, app or setting. Other commands remain: the base image keeps
`sh` (the runtime stage's own `RUN` uses it), `npm`, `corepack` and
`dpkg`; CI's checks run `dpkg-query`, `find`, `id` and `node` in it.
What keeps a run to provisioning is Decision 4, not the image.

## Decision 2 — A bundle, not tsx

The build stage is the migration image's, line for line, through the
offline install from the lockfile (the CTO's F16), so the layers are
shared. It then requires the OpenSSL 3 engine alone, as the web image
does, and bundles the command with esbuild 0.28.1, already locked as
`tsx`'s dependency and now an exact development dependency of
`@app/ops` (no new version): `--bundle --platform=node --format=esm
--target=node22 --external:@prisma/client`, **not minified**, so the
class name a failed run reports survives (ADR-0205 Decision 3). The
bundle is built only inside the image build.

The client's folder must match `@prisma+client@*` exactly once. Its
peer link to the CLI is removed, and every `*.ts` file under it is
deleted: the 18 type declarations and Prisma's one Deno source,
`scripts/default-deno-edge.ts`, which the CTO's F4 count of `.d.ts`
files did not name (measured on this commit's lockfile).

## Decision 3 — Its own job, the tenth check

The `ops-image` job builds the image and checks, with no network, a
read-only root, no capability and `no-new-privileges`:

- user `1000:1000` and `id -u` 1000; the entrypoint literal; `Cmd`
  null; the exact environment names, the base image's included;
- `/app` holding exactly the bundle and `node_modules`; `node_modules`
  exactly `.pnpm`, `@prisma` and the `@prisma/client` link; `.pnpm`
  exactly the client's folder, which holds exactly `.prisma` and
  `@prisma`; one engine, the OpenSSL 3 one;
- every entry root's and none but a link writable by others; no
  `*.ts`, `node_modules/prisma`, `.pnpm/prisma@*`, `schema-engine*`,
  `migrations`, `tsx` or `apps`; no dead link.

Then it runs the command, asserting each exit code and fixed line: no
arguments, 2; a positional `x://u:p@h` and an option `--x://u:p@h`,
2, with `u:p@h` absent from the log; no `DATABASE_URL`, 4;
`NODE_OPTIONS=--no-warnings`, 4; and an env file naming
`127.0.0.1:1`, with no password, 3 with `Not completed (P1001)`, the
log holding no `    at `, no `binaries.prisma.sh` and none of the
run's distinctive stand-in values (the address, the database user and
name, the organization id, the contract). That last run loads the
client and its engine from the image's own layout. It prints what
the image holds, then runs ADR-0180's three scan steps word for word.
Every step has a time limit, the checkout's included.

It is a job of its own for ADR-0192 Decision 4's reason: one tag per
image job, the scan last. A pull request now shows 10 checks. As for
the ninth, its Actions minutes are accepted (the CTO's call C-9), and
naming it in branch protection is the owner's action under T14.

## Decision 4 — The run model recommended for PT-10

The CTO's lines (decisions, PT-9b item 4), verbatim:

- an execution overrides arguments only, never the entrypoint,
  environment, image, service account, secrets or network;
- run permission is on the ops job resource only, and is standing
  until PT-22a unless Q1 chooses per-run expiry;
- it does not cover the migrate job, updating or deleting either job,
  their service accounts or their secrets;
- no ops-job runner receives the credential through this job;
- the database grants are those of section 5 below;
- no scheduler or trigger;
- retries and timeout are taken from Q10.

"Section 5" is the table below. Q1 is the owner's question on who may
run the job and on what terms. The quoted line's Q10 is the retry
and timeout question, numbered Q9 in the decisions' question table and
in the questions sent to the owner. Both are open, and nothing here
answers them.

| Object | Grant |
| --- | --- |
| `organization_subscriptions` | `SELECT`, `INSERT` |
| `organizations` | `SELECT ("id")` only |
| `audit_logs` | `INSERT`, `SELECT ("id")` |
| schema `public` | `USAGE`; the enum types keep PostgreSQL's default `USAGE` to `PUBLIC` (inferred) |
| anything else | nothing: no `UPDATE`, `DELETE`, DDL, sequence or other table |

So the privilege moves from "the database credentials of whoever runs
it" to "executing this one job with arguments". No ops-job runner
receives the credential through this job (the CTO's S15); how the job
receives it is PT-10's. The permission is standing, the same posture
as ADR-0066 Decision 2, narrowed to one job, unless the owner's Q1
chooses a per-run expiry.
ADR-0054 Decision 6's time limit is not cited for it: that limit
governs inspecting customer content. PT-10 encodes each line and gets
a policy test for it; until then nothing runs the image outside CI.

**Residual risk.** If the platform cannot grant "arguments only", a
runner who can change the environment runs any code as the job's
database role (the base image's shell included), bounded by the grants
above. That is recorded here and put to the owner in Q1; PT-9b does not
accept it on the owner's behalf.

## Decision 5 — Never pushed

The image is built and checked in CI and pushed nowhere; ADR-0175
Decision 1 stands. Artifact Registry, the job resource, its service
account and the database role are PT-10's.

## What changes in ADR-0066 Decision 2

Nothing yet in force. Decision 4 is what PT-10 is to encode. ADR-0066
Decision 2's other parts stand: the command does one thing, reads no
customer content, changes no member or permission, and records a
declared operator and reason. The declared name stays its accepted
cost until operator sign-in exists (PT-22a, the CTO's call C-8).

## Built in PT-9c1

Planned, not built:

- `production-mode` also builds `vtavision-ops:ci`: the guard's
  `STAND_IN_JOBS` builds gain `apps/ops/Dockerfile`, and its tag list
  holds three tags; its `runs` and `networks` stay word for word.
- One grants file, `infra/database/provision-subscription-grants.sql`
  (the CTO's call C-13), holds the table above, creates no role and
  holds no password. CI and PT-10 both use it.
- A CI-only role holding exactly those grants is made after the
  migrations and before the spec runs: its password random for the run
  and masked, its env file `0600` under the job's folder, and without
  `docker exec -i`, which the guard bans.
- The spec's helper derives that env file from `productionRun().folder`
  (no new env name), and runs the image with one pinned argument list:
  `--rm --network rd11-int --read-only --cap-drop ALL --security-opt
  no-new-privileges --env-file <folder>/ops.env vtavision-ops:ci …`.
  Its own guard bans `--privileged`, `--entrypoint`, `-e` or `--env`
  and any other network.
- Three runs through the image, as that role: exit 0 provisioned,
  exit 0 replay, exit 1 conflict, each log checked for no listed value.
  A missing grant fails CI, which proves the table before G1.

## Not decided here

- Who may run the job and on what terms, including per-run expiry and
  the residual risk: the owner's Q1.
- The job's retry count and timeout: the quoted line's Q10, numbered
  Q9 in the decisions' question table and as sent to the owner (T8(k)).
- The database's TLS path: PT-10's and G1's.
- That the platform's execution record of a refused run holds the
  principal, the arguments and the exit code, and an audit mechanism
  for any break-glass SQL: G3 preconditions owned by PT-10 and G1 (the
  CTO's call C-10). The record and its log are kept 7 years, as
  ADR-0053 Decision 7's audit retention (call C-7).
- `cancel-unit-purchase` and `export-unit-purchases` stay
  development-only; the image does not hold them (the owner's Q7).

## Consequences

- A pull request shows 10 checks. A change that ships the CLI, a
  `.ts` file, a second engine, a dead link or another entrypoint into
  the image fails, as does one whose command prints an address it
  refused, a stack or one of its distinctive stand-in values.
- The development path is unchanged: `pnpm --filter @app/ops
  provision-subscription`.

## Risks

- **The bundle differs from the source.** The offline run proves the
  bundle loads the client and its engine and reaches `P1001`; the write
  path through the image is PT-9c1's.
- **A new dependency of `apps/ops` grows the bundle silently.** The
  bundle's inputs are not checked, and third-party code inlined into
  the bundle (`zod` today) leaves no package manifest in the image, so
  it is outside the SBOM: Grype's scan covers the base image and
  `@prisma/client` only. How to close that gap is the CTO's call.
- **An entrypoint override yields a shell**, because the base image
  holds one. Decision 4 forbids the override; the image cannot.
