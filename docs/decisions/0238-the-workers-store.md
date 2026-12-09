# ADR-0238 — The worker's store

Status: Accepted (PT-14b1, 2026-12-09). The CTO's decisions for PT-14
to PT-16 of 2026-12-09, call C-9 and findings S4 and S17, with C-4 on
the two `NODE_ENV` values. A milestone of production readiness, part
2, approved by the product owner on 2026-11-26. No migration; CI still
runs 13 checks. Nothing calls the store yet: the production assembly
is PT-14a3's.

Builds on: ADR-0158 (Decision 2: a token is sent to Google's own
origin alone), ADR-0159 (Decision 2: Google's store is built only
where both `NODE_ENV` values say production, and neither vouches for
the other), ADR-0160 (the worker's view of Google's store), ADR-0162
(Decision 2: the development pipeline never builds Google's store) and
ADR-0237 (Decision 4: the worker's two `NODE_ENV` values).

## Context

The worker's runners take their store as a dependency. The only
assembly that builds one is the development pipeline's, which refuses
production and builds an emulator's views or the shared folder
(ADR-0162). The production worker needs Google's own store, built
under the rules the web app's adapters follow, and nothing else.

The views take a signing secret because they can sign links
(`createSignedUploadUrl`, `createSignedDownloadUrl`). The steps the
production assembly builds sign none. A worker holding the web app's
secret could mint a link to any organization's object through the web
app's `/api/storage` (S4).

## Decision 1 — One factory, Google's origin alone (C-9)

`createWorkerStore(env)` in `apps/worker/src/production/store.ts` is
the production worker's one way to its store. It makes one
`createGoogleCloudStorageViews` call, at `GOOGLE_CLOUD_STORAGE_ORIGIN`,
under the views' default base, and returns those views with the
bucket they were built for.

Before anything is built it refuses with `CONFIGURATION_ERROR`, a
constant message naming no value, unless:

- both `NODE_ENV` values say production: the configured one through
  the worker's schema, the ambient one read as `process.env.NODE_ENV`
  inside the factory and never passed in (ADR-0237 Decision 4);
- no endpoint is set; and
- a bucket is set.

There is no emulator, folder or memory branch, and no setting chooses
one. A shared folder in the environment changes nothing: the worker's
schema does not name it and the factory does not read it.

The construction guard in `google-cloud-storage.test.ts` names
`store.ts` in its three lists: the files that call a
`createGoogleCloudStorage` factory, those naming Google's origin, and
those loading the adapter's folder.

## Decision 2 — A random signing secret (S4)

The views sign with a secret the factory makes from 32 random bytes
when it builds them. It is never configured, logged or stored, and is
kept only inside the views. `STORAGE_SIGNING_SECRET` is not a worker
setting (ADR-0237 Decision 1). A link these views sign is refused by
the web app's verifier, so a compromised worker cannot mint a usable
link. Whether submission needs the web app's secret is PT-25's to
decide.

## Decision 3 — Tests build and inspect, never ask (S17)

Building the views asks nothing: the token is asked at a view's first
request. The tests build the store, read the factory's choice through
a spy on `createGoogleCloudStorageViews`, and never call a view that
would send a request. Signing a link is local. No test-wide network
trap is added, since no test makes a request to trap.

## Considered and not done

- **`NonProductionAdapterError` for an endpoint** where either value
  says production, as the web app's emulator branch does. The worker
  builds no emulator, so every refusal is `CONFIGURATION_ERROR`
  (`TODO.md`, "Open in PT-14b1").
- **The web app's secret.** It would let the worker sign links the
  web app honours (S4).
- **An ambient value passed in.** A caller could vouch for it (F4).
- **The development pipeline's store choice.** It is refused in
  production and builds an emulator or a folder (ADR-0162).

## Consequences

- Nothing runs differently: no file calls `createWorkerStore` until
  the production assembly (PT-14a3), and the start check already
  refuses every production start (ADR-0237 Decision 3).
- The store's refusals repeat the start check's storage rule, so a
  caller that skipped the check still builds nothing but Google's
  store under both values.
- The `TODO.md` item "Give the worker the same construction rules" is
  done.

## Tests

`apps/worker/src/production/store.test.ts`, run in `verify`: one call
at Google's origin with the bucket and a secret alone where both
values say production; a 32-byte secret of its own on each build,
never the web app's; a link signed by the views refused by
`verifyStorageToken` under the web app's secret, while the same key
signed under that secret is taken; no view property read when the
views are built; a refusal before any view is built where only one
value says production, where neither does, with an endpoint and
without a bucket; a shared folder, given or ambient, changing nothing;
and a static test of the file's imports, its one factory call and its
one read of `process.env`. The construction guard's three lists name
the file.
