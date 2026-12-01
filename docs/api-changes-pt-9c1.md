# API Changes — PT-9c1

Production-mode provisions through the ops image, as a least-privilege
role (ADR-0206 "Built in PT-9c1"). Production readiness, part 2. **No
route, request, response, stored value, setting, permission, command
or migration changes.** What changes is one grants file, two steps of
CI's `production-mode` job, how its browser spec gives a plan, and the
image guard. The repository keeps no OpenAPI file; this summary is the
change record. No ADR is added: ADR-0206 decided this PR, and it is
not edited.

## The grants file

`infra/database/provision-subscription-grants.sql` holds the
privileges of the database role that runs `provision-subscription`,
ADR-0206 Decision 4's table and nothing more:

| Object | Grant |
| --- | --- |
| `organization_subscriptions` | `SELECT`, `INSERT` |
| `organizations` | `SELECT (id)` |
| `audit_logs` | `INSERT`, `SELECT (id)` |
| schema `public` | `USAGE` |

It makes no role and holds no credential (the CTO's call C-13). Whoever
applies it names an existing role in psql's variable `role`, in one
transaction:

```bash
psql -X -w -q -1 -v ON_ERROR_STOP=1 -v role=<name> \
  -f infra/database/provision-subscription-grants.sql
```

CI applies it now; PT-10 is to apply the same file to the production
job's role. The role also keeps what PostgreSQL gives `PUBLIC`, which
the file does not change (`docs/decisions/TODO.md`, "Open in PT-9c1").

## The provisioning role in CI

`production-mode` builds `vtavision-ops:ci` beside the web and
migration images, so it builds three tags. After the migrations and
just before the browser, a new step, "Make the provisioning role",
makes `rd11_provisioning`, a role of this run alone:

- its password is 32 random bytes from `openssl rand`, masked with
  `::add-mask::` and appended to the job's `all-values`, so every log
  the job already checks is checked for it too;
- it is made through the runner's `psql`, over the database's loopback
  port, with the password in psql's standard input, never in an
  argument, and never with `docker exec`;
- the grants file is then applied to it, and its address on the
  internal network is written to `ops.env` in the job's own folder,
  mode `0600`, checked.

## The spec's three runs

`tests/production/sign-up-to-storage.spec.ts` no longer runs the
command with `pnpm` on the runner, and reads no database address. Its
new helper, `tests/production/support/ops.ts`, runs the image with one
argument list (the CTO's call C12):

```bash
docker run --rm --network rd11-int --read-only --cap-drop ALL \
  --security-opt no-new-privileges --env-file <folder>/ops.env \
  vtavision-ops:ci --organization <id> --plan premium ...
```

`<folder>` is `productionRun().folder`, the job's `rd11` folder in
`RUNNER_TEMP`; no new setting name is added (the CTO's F7). For a new
organization, the spec expects, as that role:

1. exit 0, `Provisioned organization …`, then "Premium plan" on the
   Units page after a reload;
2. the same arguments: exit 0, `… already has exactly this plan …
   Nothing was written.`;
3. another contract: exit 1, `Refused: … already has … Nothing was
   written.`

Each output is returned only once it holds none of the values listed
in the job's `all-values` and `browser-values`, and it is never
printed. A grant the command needs and the file lacks makes a run exit
3, which fails the spec and so CI.

## Code and tests

- `tests/production/support/run.ts`: `productionRun()` gains `folder`
  and no longer reads `DATABASE_URL`. The role's step is that
  address's only user; `runner.env` still exports it to the bucket
  and browser steps, so the spec's process holds it in its
  environment, and nothing there reads it.
- `tests/e2e/support/owner.ts` is unchanged: the e2e specs still give
  a plan with `pnpm`.
- `tests/container-images.test.ts`: `production-mode`'s builds gain
  the ops image (its runs and networks held word for word), its tags
  are three, and "production-mode's provisioning" holds the grants
  file's five statements and no role made or credential, the role's
  step whole and in place, the helper's argument list, its env file
  from `productionRun().folder`, its check of each output against
  the listed values, no other Docker flag in any file the spec
  reaches, no browser file naming the e2e specs' `pnpm` path, and
  three runs.

## Measured locally

On PostgreSQL 16 with this commit's migrations, through the command's
development path as a role holding only the file: a first write, a
replay and a conflict exit 0, 0 and 1. Each table privilege, revoked
alone, makes a run exit 3 with nothing written; the file's `USAGE` on
`public`, revoked alone, changes nothing, since `PUBLIC` holds it. The
image's own run against a database, the CI role and the three runs
are first seen in CI.
