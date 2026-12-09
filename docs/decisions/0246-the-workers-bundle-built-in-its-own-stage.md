# ADR-0246 — The worker's bundle, built in its own stage

Status: Accepted (PT-15b1, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, calls C-2 and C-15 with findings F8, F16, F17,
S8 and S15, and the CTO's amendments "PT-15b1 (PR to be opened)",
"PT-15b1 (C-15 reachability)" and "PT-15b1 (size and calls)" of the
same day. A milestone of
production readiness, part 2, approved by the product owner on
2026-11-26. No migration, setting, number or production value; CI
still runs 13 checks. The worker image is unchanged: no image takes
the bundle yet, and the start check still refuses every production
start.

Builds on: ADR-0176 (the worker image: its FFmpeg stage, the media
suites' stage and the runtime layer), ADR-0206 Decision 2 (the ops
image's bundle, its engine refusal and its client folder), ADR-0205
Decision 3 (not minified, so a failed run's class name survives),
ADR-0213 (no npm, npx or corepack at run time), ADR-0237 (the start file and
the start check, and the worker schema built beside the web schema),
ADR-0240 (the production folder's guard) and ADR-0245 (the one-pass
command).

## Context

The worker image carries FFmpeg and the disclosure images and no code
(ADR-0176). Part 2 runs the worker as one JavaScript file, as the ops
and check images do (plan 5.3): `tsx` would need the whole installed
workspace in the image and a compile at every start, and Node.js's own
type stripping cannot read the repository's imports. PT-15b splits in
two (F16): this PR builds the bundle in a stage of its own and checks
it there, with the runtime stage unchanged; PT-15b2 copies it into the
runtime stage and runs the image.

A first build of this PR stopped before committing, as the CTO's
amendment asked: a scratch bundle of `main.ts` held `sharp`, through
`@app/storage`'s root, and WaveSpeed's host. The CTO decided both
(amendment "C-15 reachability"); this PR is the second build.

## Decision 1 — Storage through two narrow subpaths

`@app/storage` gains two subpaths beside its existing ones, each a
folder whose `index.ts` re-exports named modules and nothing else:

- `@app/storage/managed-output-steps`: the probe, its clean-master
  inspector, the composer, the media validator and its temporary-file
  factory, the clean-master store, the composition's source
  materializer and output publisher, the two absolute program
  constants, `createDefaultProcessRunner` and the process runner's
  types. `assembly.ts` and `pass.ts` import them here.
- `@app/storage/production-refusal`: `assertNotProduction`,
  `NonProductionAdapterError` and the type `ProductionGuardOptions`.
  `store.ts` imports the first here.

With `start-check.ts`'s `@app/storage/disclosure-check` (ADR-0237)
and `store.ts`'s `@app/storage/google-cloud-storage`, the production
folder and `main.ts` import nothing through the package's root, which
re-exports the image processor (`sharp`), the development outbox, the
fake clip renderer and the S3 adapters. Each subpath is a folder,
because the test runner resolves `@app/storage/<name>` to
`src/<name>/index.ts`. `tsconfig.base.json` names both.

## Decision 2 — esbuild pinned for the worker, as for ops

`esbuild` 0.28.1 is a dev dependency of `@app/worker`, the version
`@app/ops` pins; the lock file records the importer and no new package
version. It was recorded offline: the lock file's importer entry was
written and `pnpm install --offline --frozen-lockfile` accepted it.

## Decision 3 — The `bundle` stage

`apps/worker/Dockerfile` gains `FROM media-test AS bundle`, before the
runtime stage, which is unchanged byte for byte. `media-test` already
holds the installed repository, so nothing is installed twice. In
order:

1. The ops build's two refusals, word for word (F17, S15): no `.env`
   where Prisma reads one, and Prisma's `debian-openssl-3.0.x` engine
   alone. Here the `.env` refusal follows `media-test`'s install, where
   `prisma generate` ran, not precedes it as in the ops build; the
   worker's ignore file, which leaves out `**/.env` and `**/.env.*`,
   is what keeps a `.env` from that install.
2. The worker's esbuild, not minified, with nothing defined, injected
   or added as a banner:

   ~~~sh
   pnpm --filter @app/worker exec esbuild src/main.ts --bundle \
     --platform=node --format=esm --target=node22 \
     --external:@prisma/client --outfile=/out/worker.mjs
   ~~~

3. The client's one folder copied into `/out` exactly as the ops build
   does, so `/out` is what PT-15b2 copies into the image.
4. The text check (Decision 4).
5. One run of the bundle with no argument (Decision 5).

## Decision 4 — The bundle's text check (C-15, S8)

The build fails on a hit, by exact names, never a bare provider word:

- `sharp`, `nodemailer` and `@aws-sdk`;
- the provider classes, `WaveSpeedVideoProvider`,
  `FalH3MaxSubmissionProvider`, `FalQueueCompletionStatusSource`,
  `FalProviderOutputByteSource` and `FetchHttpClient`: every exported
  class of `packages/video-providers`' `wavespeed/`, `fal/` and
  `http.ts`;
- the provider hosts `queue.fal.run`, `fal.media` and
  `fake-provider.internal`, the hosts that package's code names;
- the test provider's kit's exports, every function, constant and
  class `src/fake/` exports: `FakeVideoProvider`,
  `fakePredictionIdFor`, `createFakeRouteKit`, `createFakeClipStudio`,
  `FAKE_ROUTE_VERSION`, `FAKE_VIDEO_MODEL_ID` and
  `FAKE_VIDEO_MODEL_KEY`.

`api.wavespeed.ai` is admitted once, by name, as C-8 admits named
files for named calls: the bundle must hold it exactly once, on a line
that is, without its indent, the web schema's default in
`packages/shared/src/env.ts`:

```js
WAVESPEED_API_BASE_URL: absoluteUrl.default("https://api.wavespeed.ai/api/v3"),
```

It is there because the worker schema is built from the web schema's
fields (ADR-0237), so the web schema is built when that module loads;
no worker code reads it and the worker schema has no provider field.
A second occurrence anywhere fails the build. `env.ts` is unchanged.

`NODE_ENV` is not fixed (C-4): the start check's line and the store's
must each be in the text once:

```js
const ambient = process.env.NODE_ENV === "production";
const ambient = process.env.NODE_ENV;
```

No assignment to `process.env.NODE_ENV`, dotted or bracketed
(`process.env["NODE_ENV"] =`), plain or logical (`||=`, `??=`, `&&=`),
may be in it. A bundler's `--define` removes the two lines, so it is
refused too. An assignment through `Object.assign` or
`Object.defineProperty` is not matched.

**What remains in the text, and why it is allowed.** The words
`wavespeed` (on 10 lines), `WaveSpeed` (4) and `fal` as a word (9):
the web schema's `VIDEO_PROVIDER` choices and its `WAVESPEED_*` fields
and their messages, built with the schema, and the domain's catalog
and pricing entries and their comments (provider names, the model ID
`wavespeed-ai/open-video/image-to-video`, the pricing keys). They are
names and data, not classes or hosts; none can call a provider. C-15
does not list them (amendment "C-15 reachability").

## Decision 5 — One run: the arguments refusal

In `/out`, beside the client's folder, `node worker.mjs` with no
argument must exit 2 and write exactly one line, holding
`"message":"worker arguments refused"` (ADR-0237's start file, C-5).
The run proves the file loads with its client as the image will hold
it; it reads no setting and reaches no check, database, store or
network.

## Decision 6 — F8, as measured

`@prisma/client` is imported at the top of the bundle, statically, so
the bundle does not load at all without the client's folder beside
it. Measured on the bundle the stage's command makes:

- `grep -c 'from "@prisma/client";' worker.mjs`: 14 import statements
  (12 on one line, two over several);
- esbuild's metafile (`--metafile`): 15 modules of `@app/database`
  import it, and the output's 14 imports of it are all
  `import-statement`;
- copied alone into an empty folder, `node worker.mjs` exits 1 with
  `ERR_MODULE_NOT_FOUND`, "Cannot find package '@prisma/client'",
  before `main.ts` runs.

So the refusal does not work without the client's folder; the stage
assembles `/out` with it, and its run (Decision 5) is made there. ESM
imports are linked before any code runs, wherever esbuild writes them.
The pass (ADR-0245) is in the same file: `main.ts`'s `import()` became
a lazy initializer, so the pass's own code runs only after an accepted
start, but its imports are linked at load.

The other externals, all Node.js's own: `node:` modules imported
statically; `https` and `stream` imported statically and `crypto`
imported with `import()` by gaxios; and `require` calls kept inside
CommonJS dependencies: `os` and `tty` (`supports-color`), `tty` and
`util` (`debug`), `http`, `https`, `net` (`agent-base`), `net`, `tls`,
`assert`, `url` (`https-proxy-agent`), `node:process`,
`node:stream/web`, `buffer` (`fetch-blob`) and `worker_threads`
(`node-domexception`). An ESM bundle cannot `require` at run time:
esbuild's `__require` throws. Those of `debug`, `supports-color`,
`agent-base` and `https-proxy-agent` run only through a proxy setting,
which the image refuses to bake (TODO, "A set proxy would stop the
bundle", for the check image). fetch-blob's `node:process` and
`node:stream/web`, and node-domexception's `worker_threads`, run only
where Node.js lacks `ReadableStream` or `DOMException`, which Node.js
22 has. fetch-blob's `buffer` is required, with no condition, when
node-fetch loads, which gaxios does on the first Cloud Storage request,
since the storage client passes no `fetchImplementation`: it throws
inside fetch-blob's own `try`, which ignores it, and nothing is lost,
since Node.js 22's `Blob` already has `stream()`. Loading the pass's
module in a bundle was tried once by hand and loaded; no CI run
reaches it, since every production start is refused.

## Decision 7 — CI builds the stage

BuildKit builds only what the target needs, so the image's build skips
the `bundle` stage. The `worker-image` job gains one step, "Build the
worker's bundle", after the media suites and before the image:

```sh
docker buildx build --provenance=false --load --platform linux/amd64 \
  -f apps/worker/Dockerfile --target bundle \
  --label "org.opencontainers.image.revision=$REVISION" \
  --tag vtavision-worker-bundle:ci .
```

Nothing is pushed; no new job.

## Considered and not done

- **One subpath named for the worker.** A barrel named for its user
  ties storage to the worker; the two are named for what they hold.
- **The existing `managed-output` barrel as the subpath** (plan 5.3).
  It re-exports the S3 staging sink and the S3 client adapter, which
  reach `@aws-sdk`.
- **Changing `env.ts` so the host leaves the bundle.** The CTO kept it
  and admitted the line by name.
- **Refusing the words `wavespeed` or `fal`.** They are data in the
  schema and the catalogs (Decision 4).

## Consequences

- The worker's bundle is built and checked in CI on every run; the
  image is unchanged until PT-15b2 copies `/out` into it.
- A provider class declared `export class` in `wavespeed/`, `fal/`,
  `fake/` or `http.ts`, a kit export declared `export class`,
  `function` or `const` in `fake/`, or a host written with its scheme
  or held in a `*_HOST` constant fails `tests/container-images.test.ts`
  until it joins the Dockerfile's list; other forms are not read. A
  new storage import through the root fails the folder guard.

## Tests

`tests/container-images.test.ts`: the worker image's instructions
word for word with the new stage before the unchanged runtime stage;
the stage's two refusals and the client's folder equal to the ops
build's lines; no `--minify`, `--define`, `--inject`, `--banner` or
`--footer`; the runtime takes nothing from another stage; the refused
names equal those derived from `packages/video-providers`' classes,
hosts and kit exports, with no bare provider word; the schema default's
line and the two `NODE_ENV` lines each once in their sources; the
`worker-image` job's builds and steps word for word.
`apps/worker/src/production/dormancy.test.ts`: the production folder,
`main.ts` and `tally.ts` import storage through the four subpaths
alone. `packages/storage/src/managed-output/dormancy.test.ts` admits
`managed-output-steps/index.ts` for the word `ffprobe` alone, the
probe's module path it re-exports; every other ban holds for it.
`assembly.test.ts`, `store.test.ts`, `pass.test.ts` and
`main.test.ts` name the new subpaths where they pin or mock the
production files' imports; the first two still import an error class
and a helper from the root, as tests, which are not bundled. The
stage's refusals were proved by mutation (`docs/migration-notes.md`,
PT-15b1).
