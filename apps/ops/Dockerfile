# check=error=true
# The ops image (PT-9b, ADR-0206): provision-subscription bundled, and
# @prisma/client with its generated client and one engine; nothing else of
# the repository. From the repository root:
#   docker buildx build --platform linux/amd64 -f apps/ops/Dockerfile .
# The build stage up to the install is the migration image's, line for line.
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
# Debian 13's OpenSSL 3 decides Prisma's engine; a 1.1 one could not load.
# The name is amd64's: another platform's engine is refused.
RUN { find node_modules/.pnpm -path '*/.prisma/client/*' \
        -name 'libquery_engine-debian-openssl-3.0.x.so.node' | grep -q . \
   && ! find node_modules/.pnpm -path '*/.prisma/client/*' \
        -name 'libquery_engine-debian-openssl-1.1.x.so.node' | grep -q . ; } \
 || { echo "refusing to build: no debian-openssl-3.0.x engine alone (build linux/amd64)" >&2; exit 1; }
# One file of JavaScript; the client stays outside it. Not minified, so the
# class name a failed run reports survives (ADR-0205 Decision 3).
RUN pnpm --filter @app/ops exec esbuild src/bin/provision-subscription.ts \
      --bundle --platform=node --format=esm --target=node22 \
      --external:@prisma/client --outfile=/out/provision-subscription.mjs
# The client's one folder, the pattern matching exactly one; without its
# link to the Prisma CLI, which the image does not hold, and without type
# declarations or TypeScript. node_modules/@prisma/client links into it, so
# the generated .prisma/client beside it resolves.
RUN mkdir -p /out/node_modules/.pnpm /out/node_modules/@prisma \
 && set -- node_modules/.pnpm/@prisma+client@* \
 && if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then \
      echo "refusing to build: @prisma+client@* is not one folder" >&2; exit 1; fi \
 && cp -a "$1" /out/node_modules/.pnpm/ \
 && test -L "/out/node_modules/.pnpm/${1##*/}/node_modules/prisma" \
 && rm "/out/node_modules/.pnpm/${1##*/}/node_modules/prisma" \
 && ln -s "../.pnpm/${1##*/}/node_modules/@prisma/client" /out/node_modules/@prisma/client \
 && find /out -name '*.ts' -delete

FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS runtime
# No npm, npx or corepack at run time (ADR-0213): nothing here runs them, and
# the base image's own npm carried GHSA-ghv9-86vm-4v8m. As root, first; the
# build fails if any of them is still reachable.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && for c in npm npx corepack; do \
      if command -v "$c"; then echo "refusing to build: $c is still reachable" >&2; exit 1; fi; \
    done \
 && test ! -e /usr/local/lib/node_modules
# For a verified TLS connection to the database, if one is chosen.
RUN apt-get -o Acquire::Retries=3 update \
 && apt-get -o Acquire::Retries=3 install --yes --no-install-recommends \
      ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && test -s /etc/ssl/certs/ca-certificates.crt
# Production, so the start check runs (ADR-0205 Decision 4). The two names:
# set before any client exists (TODO "Set the two names").
ENV NODE_ENV=production \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt SSL_CERT_DIR=/etc/ssl/certs
WORKDIR /app
COPY --from=build /out ./
USER 1000:1000
# The command alone; no default arguments, so a bare run prints the usage
# and exits 2. A job overrides the arguments only (ADR-0206 Decision 4).
ENTRYPOINT ["node", "/app/provision-subscription.mjs"]
