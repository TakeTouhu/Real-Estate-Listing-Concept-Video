# API Changes — PT-15b2

The worker image runs its bundle (ADR-0247). Production readiness,
part 2. No migration, setting, number or customer-visible text; no
npm package or lockfile change, while the worker image gains Debian's
`ca-certificates`. No route changes.

## HTTP

No route or answer changes.

## Database

No schema change; nothing new is read or written.

## Internal API

None changes. The image runs the start file of ADR-0237 as it is.

## Build and CI

| Where | Change |
|---|---|
| `apps/worker/Dockerfile` | The runtime stage installs `ca-certificates`, sets `NODE_ENV`, `SSL_CERT_FILE` and `SSL_CERT_DIR` as the ops image does, copies the bundle stage's `/out` to `/app`, and runs `node /app/worker.mjs` as its entrypoint with no `CMD` or `WORKDIR`; the refusing `CMD` goes |
| `apps/worker/image/check.sh` | A comment: CI runs it by `--entrypoint` |
| `.github/workflows/ci.yml` | `worker-image`: every step bounded; the shared stage's count of the image's own layers; the exact entrypoint, command, working directory and names; `/app` listed exactly; the programs, the engine and the certificates; the check by `--entrypoint`; three refusals offline; `/tmp` by `stat` and one write. Still 13 checks |

## Logs and exit codes

The start file's lines and codes do not change; the image's default
does. It is now the start file's: with no argument, the line
`worker arguments refused` and exit code 2, where the image's own
sentence and exit code 2 were; `pass` writes
`worker start refused` and exits 4 on every start. The image no
longer prints "The worker has no production runtime until part 2
(ADR-0151 Decision 4)." Anything that ran a command in the image by
naming it after the image now reaches the bundle as an argument and
is refused; such a command needs `--entrypoint`.

## Tests

`tests/container-images.test.ts` and
`apps/worker/src/production/start-check.test.ts` (ADR-0247, "Tests").
No new CI check.

Not applicable: OpenAPI (no route changes), the ER diagram (no schema
change), the sequence diagram (no request or step changes; the pass's
is ADR-0245's), `CHANGELOG.md` (no entry for this plan's PRs). The
architecture document's worker image row gets an italic amendment; its
diagram's worker node does not name the image and is unchanged.
