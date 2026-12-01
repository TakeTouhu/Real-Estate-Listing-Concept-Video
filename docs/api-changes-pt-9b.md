# API Changes — PT-9b

The ops image (ADR-0206). Production readiness, part 2. **No route,
request, response, stored value, setting, permission or migration
changes**, and the command behaves as PT-9a2 left it. What changes is
a new container image, its ignore file, a tenth CI job, the image
guard and one exact development dependency. The repository keeps no
OpenAPI file; this summary is the change record.

## The image

`apps/ops/Dockerfile`, with its own ignore file
`apps/ops/Dockerfile.dockerignore` (the 22 lines every image leaves
out of its context), built from the repository root:

```bash
docker buildx build --load --platform linux/amd64 \
  -f apps/ops/Dockerfile -t vtavision-ops:local .
```

It holds `/app/provision-subscription.mjs`, the command bundled by
esbuild, and `@prisma/client` 5.22.0 in its one `.pnpm` folder with
the generated client and the Debian 13 OpenSSL 3 engine, reached
through the link `/app/node_modules/@prisma/client`; also
`ca-certificates`, on ADR-0175's pinned base, as `1000:1000`, with
`NODE_ENV=production`, `SSL_CERT_FILE` and `SSL_CERT_DIR`. No Prisma
CLI, migrations, TypeScript, `tsx`, app or setting.

## How it runs

The entrypoint is `node /app/provision-subscription.mjs`, with no
default arguments. Arguments are the command's own, as in
`docs/local-setup.md`, and `DATABASE_URL` comes from the environment:

```bash
docker run --rm --env-file ops.env vtavision-ops:local \
  --organization <id> --plan premium \
  --starts 2026-11-01T00:00:00+09:00 --contract <number> \
  --operator <name> --reason <why>
```

Its exit codes are ADR-0205's: 0 done, 1 refused, 2 unusable
arguments, 3 not completed, 4 not started. Because the image sets
`NODE_ENV=production`, the start check refuses the five settings the
web app refuses (ADR-0205 Decision 4). How production is to run it
(arguments only, run permission on the one job, the database grants)
is ADR-0206 Decision 4, a recommendation for PT-10; the operator
procedure is PT-9c2's.

## What runs it

Only CI's new `ops-image` job, which builds it, checks its files,
runs it six times with no network (exits 2, 2, 2, 4, 4 and 3, the
last reaching `P1001`) and scans it. Nothing deploys or pushes it;
PT-9c1 is to provision through it in `production-mode`. A pull request
now shows 10 checks.

## Code and dependencies

- `apps/ops/package.json`: `esbuild` 0.28.1 as an exact development
  dependency; the version was already locked as `tsx`'s
  (`pnpm-lock.yaml`: the importer entry only). The bundle is built
  only inside the image build.
- `tests/container-images.test.ts`: the Dockerfile in `DOCKERFILES`,
  the job in `IMAGE_JOBS`, and "the ops image": its entrypoint, no
  `CMD`, three `ENV` names, `ca-certificates` alone, the build stage
  equal to the migration image's through the install, the bundle
  command unminified, the client's one-folder copy, its link, the
  `*.ts` deletion and the engine check, the ignore file, and the job's
  steps: every step bounded, the checkout's included, every run of
  the image offline, read-only, with no capability and
  `no-new-privileges`, and the files check, the six runs and the print
  step each pinned whole.
