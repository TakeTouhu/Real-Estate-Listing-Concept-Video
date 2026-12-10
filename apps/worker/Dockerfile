# check=error=true
# The worker's image (RD-10c, ADR-0176; PT-15b2, ADR-0247): the pinned base,
# Debian 13's FFmpeg, the six disclosure images and the worker's bundle with
# Prisma's client, run by its entrypoint. From the repository root:
#   docker buildx build --platform linux/amd64 -f apps/worker/Dockerfile .
FROM node:22-trixie-slim@sha256:f0960f8dc047f358e3fb428f36ccba21732194fa5f0cac849f401e63e62fb9e6 AS ffmpeg
# Debian's own FFmpeg, floating within the release the digest fixes; no font
# of its own (one its dependencies may bring is unused; inferred).
RUN apt-get -o Acquire::Retries=3 update \
 && apt-get -o Acquire::Retries=3 install --yes --no-install-recommends \
      ffmpeg \
 && rm -rf /var/lib/apt/lists/*

# CI only: the media suites against this very FFmpeg (ADR-0072), never the
# image. Vitest runs directly, so nothing fetches pnpm when it runs offline.
FROM ffmpeg AS media-test
ENV CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
RUN pnpm fetch --frozen-lockfile
COPY . .
RUN pnpm install --frozen-lockfile --offline
CMD ["node_modules/.bin/vitest", "run", "--config", "vitest.media.config.ts"]

# The worker's bundle (PT-15b1, ADR-0246), built on the media suites' installed
# repository, so nothing is installed twice; the image copies its /out
# (ADR-0247). The ops build's two refusals first, word for word.
FROM media-test AS bundle
# No .env where Prisma reads one (TODO, "Keep a .env out").
RUN for f in .env packages/database/.env packages/database/prisma/.env; do \
      if [ -e "$f" ]; then echo "refusing to build: $f exists" >&2; exit 1; fi; \
    done
# Debian 13's OpenSSL 3 decides Prisma's engine; a 1.1 one could not load.
# The name is amd64's: another platform's engine is refused.
RUN { find node_modules/.pnpm -path '*/.prisma/client/*' \
        -name 'libquery_engine-debian-openssl-3.0.x.so.node' | grep -q . \
   && ! find node_modules/.pnpm -path '*/.prisma/client/*' \
        -name 'libquery_engine-debian-openssl-1.1.x.so.node' | grep -q . ; } \
 || { echo "refusing to build: no debian-openssl-3.0.x engine alone (build linux/amd64)" >&2; exit 1; }
# One file of JavaScript; the client stays outside it, imported at the top, so
# the bundle loads only beside the client's folder. Not minified.
RUN pnpm --filter @app/worker exec esbuild src/main.ts \
      --bundle --platform=node --format=esm --target=node22 \
      --external:@prisma/client --outfile=/out/worker.mjs
# The client's one folder, exactly as the ops build assembles it.
RUN mkdir -p /out/node_modules/.pnpm /out/node_modules/@prisma \
 && set -- node_modules/.pnpm/@prisma+client@* \
 && if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then \
      echo "refusing to build: @prisma+client@* is not one folder" >&2; exit 1; fi \
 && cp -a "$1" /out/node_modules/.pnpm/ \
 && test -L "/out/node_modules/.pnpm/${1##*/}/node_modules/prisma" \
 && rm "/out/node_modules/.pnpm/${1##*/}/node_modules/prisma" \
 && ln -s "../.pnpm/${1##*/}/node_modules/@prisma/client" /out/node_modules/@prisma/client \
 && find /out -name '*.ts' -delete
# The bundle's text (C-15), by exact names, never a bare provider word: no
# image library, mail sender or S3 client; no provider class (the classes of
# packages/video-providers' wavespeed/, fal/ and http.ts), provider host
# (fal/h3-max-mapping.ts, fal/output-url-policy.ts, fake/fake-provider.ts) or
# export of the test provider's kit (src/fake/). WaveSpeed's host once, as the
# web schema's default in packages/shared/src/env.ts and nowhere else. NODE_ENV
# read where the start check and the store decide, never fixed or assigned,
# dotted or bracketed.
RUN cd /out \
 && for name in sharp nodemailer @aws-sdk \
      WaveSpeedVideoProvider FalH3MaxSubmissionProvider FalQueueCompletionStatusSource \
      FalProviderOutputByteSource FetchHttpClient queue.fal.run fal.media fake-provider.internal \
      FakeVideoProvider fakePredictionIdFor createFakeRouteKit createFakeClipStudio \
      FAKE_ROUTE_VERSION FAKE_VIDEO_MODEL_ID FAKE_VIDEO_MODEL_KEY; do \
      if grep -qF -- "$name" worker.mjs; then echo "refusing to build: the bundle names $name" >&2; exit 1; fi; \
    done \
 && { test "$(grep -oF 'api.wavespeed.ai' worker.mjs | wc -l)" -eq 1 \
   && test "$(grep -F 'api.wavespeed.ai' worker.mjs | sed 's/^ *//')" = \
        'WAVESPEED_API_BASE_URL: absoluteUrl.default("https://api.wavespeed.ai/api/v3"),' ; } \
 || { echo "refusing to build: api.wavespeed.ai is not the schema default's alone" >&2; exit 1; } \
 && { test "$(sed 's/^ *//' worker.mjs | grep -cxF 'const ambient = process.env.NODE_ENV === "production";')" -eq 1 \
   && test "$(sed 's/^ *//' worker.mjs | grep -cxF 'const ambient = process.env.NODE_ENV;')" -eq 1 \
   && ! grep -qE 'process\.env(\.NODE_ENV|\[[^]]*NODE_ENV[^]]*\]) *(\|\||\?\?|&&)?=($|[^=])' worker.mjs ; } \
 || { echo "refusing to build: the bundle fixes NODE_ENV" >&2; exit 1; }
# One run, as the image will run it: no argument is the arguments refusal, one
# constant line and exit code 2.
RUN cd /out \
 && { node worker.mjs > /tmp/bare-run.log 2>&1; test "$?" -eq 2; } \
 && test "$(grep -c . /tmp/bare-run.log)" -eq 1 \
 && grep -qF '"message":"worker arguments refused"' /tmp/bare-run.log \
 || { echo "refusing to build: a bare run of the bundle is not the arguments refusal" >&2; exit 1; }

# The image: the bundle stage's /out in /app, and the six images where the
# development assembly's relative path lands when /app mirrors the repository,
# their checksums and the check. No WORKDIR: the entrypoint, the images'
# directory and the two programs are absolute paths, and Node.js finds the
# client beside the bundle. check.sh keeps the mode Git gives it (100755);
# COPY leaves the files root's, which CI checks.
FROM ffmpeg AS runtime
# No npm, npx or corepack at run time (ADR-0213): nothing here runs them, and
# the base image's own npm carried GHSA-ghv9-86vm-4v8m. As root, first; the
# build fails if any of them is still reachable.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && for c in npm npx corepack; do \
      if command -v "$c"; then echo "refusing to build: $c is still reachable" >&2; exit 1; fi; \
    done \
 && test ! -e /usr/local/lib/node_modules
# For a verified TLS connection to the database, whose production address
# must ask for one (ADR-0237 Decision 1); as the ops image, line for line.
RUN apt-get -o Acquire::Retries=3 update \
 && apt-get -o Acquire::Retries=3 install --yes --no-install-recommends \
      ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && test -s /etc/ssl/certs/ca-certificates.crt
# Production, which the start check requires of both NODE_ENV values
# (ADR-0237 Decision 4). The two names: set before any client exists (TODO
# "Set the two names").
ENV NODE_ENV=production \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt SSL_CERT_DIR=/etc/ssl/certs
COPY --from=bundle /out /app
COPY assets/disclosure/layer-v1-*.png /app/assets/disclosure/
COPY apps/worker/image/disclosure-layers.sha256 /app/assets/disclosure.sha256
COPY apps/worker/image/check.sh /usr/local/bin/worker-image-check
USER 1000:1000
# The bundle alone, with no default arguments: a bare run is the arguments
# refusal (exit 2), and `pass` runs the start check, which refuses every
# production start until a route exists (exit 4). The image's check runs by
# `--entrypoint worker-image-check` (ADR-0247).
ENTRYPOINT ["node", "/app/worker.mjs"]
