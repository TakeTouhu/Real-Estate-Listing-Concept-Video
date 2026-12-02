# infra

Placeholder for infrastructure-as-code (containers, environments, deployment).

Deployment infrastructure is delivered in **Phase 7 — SaaS operations and
production readiness** (see `docs/Roadmap.md`). The only automation present in
Phase 0 is the GitHub Actions CI pipeline at `.github/workflows/ci.yml`.

The container images live beside their apps, not here, and are built
from the repository root (ADR-0175):

- `apps/web/Dockerfile`, with its own ignore file
  `apps/web/Dockerfile.dockerignore`: the web app's production image,
  built and run by CI's `web-image` job and pushed nowhere.
- `apps/worker/Dockerfile`, with its own ignore file
  `apps/worker/Dockerfile.dockerignore` and its check and checksum list
  in `apps/worker/image/`: the worker's runtime layer, Debian 13's FFmpeg
  and the six disclosure images with no worker code (ADR-0176), built
  and checked by CI's `worker-image` job and pushed nowhere.
- `packages/database/Dockerfile`, with its own ignore file
  `packages/database/Dockerfile.dockerignore`: the migration image, the
  Prisma CLI, its engines, `schema.prisma` and the migrations, running
  `migrate deploy` by default (ADR-0192), built, checked offline and
  scanned by CI's `migrate-image` job, and pushed nowhere. Nothing
  deploys it yet; the production job that runs it is PT-10's.
- `apps/ops/Dockerfile`, with its own ignore file
  `apps/ops/Dockerfile.dockerignore`: the ops image, whose entrypoint
  is the bundled `provision-subscription`, with the Prisma client and
  one engine and nothing else of the repository (ADR-0206), built,
  checked offline and scanned by CI's `ops-image` job, and pushed
  nowhere. The production job, and the run model it is to keep
  (ADR-0206 Decision 4), are PT-10's.
  *Amended in PT-9c2: the privileges of the role that is to run it are
  in `infra/database/provision-subscription-grants.sql` (ADR-0206
  Decision 4; applied in CI's `production-mode` since PT-9c1), which
  makes no role and holds no credential. How the production job is to
  be run, who may run it and on what terms, is the target procedure
  `docs/operator-procedures.md`, not in force until PT-10 and G1
  provide the job (the owner's answers, ADR-0207).*
