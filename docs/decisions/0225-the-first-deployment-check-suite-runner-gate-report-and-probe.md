# ADR-0225 — The first-deployment check suite: runner, gate, report and probe

Status: Accepted (PT-11a1, 2026-12-03). The CTO's decisions for PT-11
of 2026-12-03, row PT-11a1, and its calls C-2, C-3 (in part) and C-4,
with the plan's calls B-1 and B-4 to B-8 as those calls amend them. A
milestone of production readiness, part 2, approved by the product
owner on 2026-11-26. It needs none of the owner's PT-11 questions Q1
to Q3, which are unanswered, and writes no owner value. No migration,
no route, no stored value, no CI workflow change; still 12 checks.
ADR-0158 and ADR-0205 are not edited.

Builds on: ADR-0054 Decision 7 (no scheduler, timer or paid call),
ADR-0156 to ADR-0161 (the Cloud Storage adapter, its token, its
worker view and its resumable upload), ADR-0205 Decision 4 (the
trust-widening settings an ops start refuses).

## Context

Seven `TODO.md` items leave a storage answer to the first deployment:
least privilege, the token on Cloud Run, a second create-only write,
the resumable precondition, the rest of a resumable upload, the
worker's first-wins write and streamed reads. PT-11 is to make each a
check that runs on the emulator in CI and once against the staging
bucket at G1, as the web service's own identity, on the owner's yes
for that run (Q1).

PT-11a1 builds the frame those checks run in. **It holds no check.**
The checks are PT-11a2 to PT-11a4's; the image, its entry and its CI
job PT-11a5's; the job PT-11a7's. Nothing in this PR is run by a
script, an image or CI, except its unit tests.

## Decision 1 — Where it lives

`apps/ops/src/first-deployment/`: `gate.ts` (the gate), `report.ts`
(the report's shapes) and `runner.ts` (the run and its handler).
`apps/ops` gains the workspace dependency `@app/storage`. No bin entry,
no `package.json` script and no Dockerfile line names the folder.

## Decision 2 — The gate (C-2)

`gateOf(env, argv)` reads the environment and the arguments alone.
`FIRST_DEPLOYMENT_CHECK_TARGET` absent or empty is `off`. Any other
value but `emulator` or `google` is `target`. Both targets are then
refused by any argument after the script (`argument`), any problem
`trustWideningProblems` reports (`trust-widening`), and a
`GOOGLE_CLOUD_STORAGE_BUCKET` that is not a Cloud Storage bucket name
(`bucket`).

- **`emulator`:** `GOOGLE_CLOUD_STORAGE_TEST_ENDPOINT` must be an
  `http` URL on `127.0.0.1`, `localhost` or `[::1]`, the rule of
  `tests/storage/emulator.ts`; its origin is the endpoint
  (`emulator-endpoint`). It may run in CI.
- **`google`:** `NODE_ENV` is `production` (`not-production`); no
  `GOOGLE_CLOUD_STORAGE_ENDPOINT` (`endpoint-set`); neither `CI` nor
  `GITHUB_ACTIONS` (`ci`); `CLOUD_RUN_JOB` is `vtv-checks-job`
  (`not-check-job`); `CLOUD_RUN_EXECUTION` is not empty
  (`no-execution`). A name that must be unset is refused when present
  at all, even empty. The endpoint is `GOOGLE_CLOUD_STORAGE_ORIGIN`.

A refused start prints one line on standard output,
`{"refused":[...]}`, every reason in the order above (`off` alone),
and exits 2. The gate runs before the views, the probe or any check
is built, so a refusal sends no request. `runtime` is `cloud-run-job`
when `CLOUD_RUN_JOB` is `vtv-checks-job` and `CLOUD_RUN_EXECUTION` is
not empty, else `other`.

`trustWideningProblems` reports only where `NODE_ENV` is `production`,
as for the ops command: an emulator run outside production is not
refused for `NODE_OPTIONS`.

**What the gate stops.** Off Google Cloud, two layers stop a run of
`google`: the gate itself (layer 1) refuses it in CI, outside
production and outside the check job, and even past the gate it gets
no token (layer 2): the token's only source is the metadata server's
constant name (ADR-0158 Decision 1). On a Google-hosted machine, the
job-name check stops it; the infrastructure layer (the job planned only with
an input on, in staging alone) is PT-11a7's and PT-11a8's, and the
people layer (one execution on the owner's yes) is G1's. None of
these stops a person who sets the names by hand on a Google-hosted
machine; deployers' grants (G1-07) are the control there.

## Decision 3 — The report (C-4)

One JSON line per check on standard output, as it ends:
`{"check","target","runtime","outcome","facts"}`, then one summary
line, `{"summary":{...}}`, the count of each outcome. Outcomes are
`pass`, `fail`, `observed`, `not-measurable`, `not-run` and `error`.
Exit 0 when no check is `fail` or `error`, 1 otherwise, 2 when
refused.

A check declares its id (two capitals, one or two digits, an optional
small letter) and its facts: each key, and for it `number`, `boolean`
or a list of its own words. A printed value is a finite number, a
boolean or one of that key's words. A result with an undeclared key,
a value outside its rule, an outcome not listed, or a result that is
not an object is printed as `error` with `{"code":"FACTS_REFUSED"}`,
none of its facts. A declared key may be left out: the report holds
what a result carries, not that it carries every key. A result whose
outcome is `error` may carry only `code`, one of `report.ts`'s
`ERROR_CODES`; any other fact, the check's own included, prints
`FACTS_REFUSED`. A check that throws, or whose result throws when
read, is printed as `error` with `{"code":...}`: the error's own
`code` when it is one of `ERROR_CODES`, else `other`; never its
message, stack, cause or request; the run goes on to the next check.
A check list with a repeated id, an id or schema not of those shapes,
is refused before the gate, as a crash.

The plan's summary line also carries `"gate":{"RP1":...}`. PT-11a1
holds no check, so its summary has no `gate` field; whether PT-11a3,
which adds RP1, adds it is open (`TODO.md`, "Open in PT-11a1").

## Decision 4 — One handler for a crash (C-4)

Any failure of the run itself, outside a check, prints exactly one
line on standard error, `{"error":"<code>"}`, the code read as in
Decision 3, and exits 1. Nothing else of a failure the run awaits
reaches standard error. An uncaught exception or a rejection nothing
awaits is not yet handled: process-wide handlers are not installed,
as there is no entry yet (`TODO.md`, "Open in PT-11a1").

## Decision 5 — Keys and the views a check is given

Each run picks a run id, 16 random hexadecimal characters. A check's
`n`th key is `g1-checks/<run>/<check>/<n>`; no application key begins
`g1-checks/`. The run builds the adapter's views with a signing secret
of 32 random bytes of its own, never printed, and gives a check the
store without either signed-link method, the worker's object client
and the probe. Each of those refuses a key outside `g1-checks/<run>/`
before anything is sent (`isFirstDeploymentKey`, one rule for both).

## Decision 6 — The probe, `reasonOf412` alone (C-3, in part)

`createGoogleCloudStorageProbe({ bucket, endpoint, run })` is exported
from one new subpath, `@app/storage/google-cloud-storage/probe`; the
folder's `index.ts` and `@app/storage` do not export it. It has one
function: `reasonOf412(key, data)`, a create-only write as the
adapter's `putObjectIfAbsent` sends it, answered with its status and,
for a `412`, the first error's reason as `conditionNotMet`,
`orgPolicyConstraintFailed` or `other`; for any other status, `null`.
It takes no URL, path or method. Its `ask` is its own, from
`googleCloudStorageClient()` and `metadataAccessToken`: a token for
Google's origin alone, a transport's error kept as its code. The
adapter module exports `transportCode`, `escape` and `originOf` for
it. The other probe functions and the shared session rule are PT-11a3
and PT-11a4's.

## Decision 7 — Guards

The construction guard (`google-cloud-storage.test.ts`) lists the run
and the probe among the files that build the adapter, name Google's
origin, ask for a token or load the folder, and holds the probe's
subpath to the run and the probe's own two files. The stored-bytes
guard (`clean-master-shape.test.ts`) admits the run's three reads by
their text and requires the run's key check in the same file. The ops
guard (`units-overview-shape.test.ts`) lists the three files, holds
them to the other ops files' banned names, and holds them to no name
of a network module. The repository-wide timer guard already reads
`apps/ops/src` and is unchanged.

## What the tests show

On a stand-in store on this machine, and Google's origin answered by
the test itself:

- each of the eleven refusal words, caused alone, and five named at
  once in their order; `bucket` on both targets;
- six refused starts (`off`; `argument` and `emulator-endpoint` on
  `emulator`; `ci`, `not-check-job` and `trust-widening` on `google`)
  that print their line, exit 2, never call `connect`, never run the
  check and leave the stand-in store with no request;
- an open run's lines, summary, keys and exit codes;
- a call of each of the thirteen methods that take a key (six on the
  store, six on the object client, one on the probe) naming a key
  outside the run's prefix, and `key(-1)`, each printed as
  `INTERNAL_ERROR`, with no request to the store;
- ten results with a fact outside the check's schema (a bucket name,
  a project-like word and the stand-in token's shape among them) and
  one with an outcome not listed, each printed as `FACTS_REFUSED`;
- a returned `error` printed with a listed code, and as
  `FACTS_REFUSED` with an unlisted code, a bucket name or the check's
  own fact;
- three results that are not objects, printed as `FACTS_REFUSED`, and
  one whose fact throws when read, printed with the thrown code, each
  followed by the next check's line;
- an error carrying a token and a session address, printed as `other`
  on a check's line and as a crash, the token and the address on
  neither stream;
- a check list with a repeated id, a malformed id, a malformed word
  or a malformed key, refused as a crash;
- the probe's reason words, its key refusals with nothing sent, and on
  Google's origin the metadata server's token sent to Google alone and
  a transport's error kept as its code.

No test opens the `google` target on the adapter's own connection.

## Documents, and what does not apply

- **API change summary:** `docs/api-changes-pt-11a1.md` records the
  new package subpath and exports; no route, request or response
  changes.
- **Migration:** none; `docs/migration-notes.md` says so.
- **`CHANGELOG.md`:** no entry, as for the other PT milestones.
- **Size:** about 1,500 changed lines, the lock file aside: about 620
  of code, 550 of tests and 330 of documents. It passes the 800 at
  which the design splits a PR, and the named seam (the probe and the
  guard lists) would leave about 1,160. The CTO waived the split for
  this PR: the report's tests run through the runner
  (`runner.test.ts`), so a PR of the gate and the report alone would
  leave the report untested.

## Consequences

- The checks of PT-11a2 to PT-11a4 plug into `runFirstDeploymentChecks`
  with a declared schema each; their lines can carry no value of the
  run that a check did not list as a word.
- `apps/ops` now depends on `@app/storage`. The ops image bundles
  `provision-subscription.ts` alone, which imports none of it.

## Risks

- A word a check declares is printed as is: a reviewer, not the code,
  keeps a run's value out of a word list.
- The gate stops accidents, not intent (Decision 2).
