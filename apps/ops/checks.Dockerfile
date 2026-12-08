# check=error=true
# The check image (PT-11a5, ADR-0227): the first-deployment checks bundled
# whole, run by Node.js alone; nothing else of the repository, and no Prisma.
# From the repository root:
#   docker buildx build --platform linux/amd64 -f apps/ops/checks.Dockerfile .
# The build stage up to the install is the ops image's, line for line.
FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS build
ENV CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
RUN pnpm fetch --frozen-lockfile
COPY . .
# No .env where Prisma reads one (TODO, "Keep a .env out").
RUN for f in .env packages/database/.env packages/database/prisma/.env; do \
      if [ -e "$f" ]; then echo "refusing to build: $f exists" >&2; exit 1; fi; \
    done
RUN pnpm install --frozen-lockfile --offline
# One file of JavaScript, every dependency inside it. Not minified, so a
# class name a failed run reports survives (ADR-0205 Decision 3).
RUN pnpm --filter @app/ops exec esbuild src/bin/first-deployment-checks.ts \
      --bundle --platform=node --format=esm --target=node22 \
      --outfile=/out/first-deployment-checks.mjs

FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS runtime
# No npm, npx or corepack at run time (ADR-0213): nothing here runs them, and
# the base image's own npm carried GHSA-ghv9-86vm-4v8m. As root, first; the
# build fails if any of them is still reachable.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && for c in npm npx corepack; do \
      if command -v "$c"; then echo "refusing to build: $c is still reachable" >&2; exit 1; fi; \
    done \
 && test ! -e /usr/local/lib/node_modules
# Production, so the gate can open `google` and refuses a setting that widens
# trust (ADR-0225 Decision 2). No package is added: Node.js's own roots verify
# Google's origin. The target, the bucket and any CA are the job's, never here.
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out ./
USER 1000:1000
# The command alone; no default arguments. An argument refuses the run.
ENTRYPOINT ["node", "/app/first-deployment-checks.mjs"]
