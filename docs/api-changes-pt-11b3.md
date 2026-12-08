# API Changes — PT-11b3

A production start refuses a database address that does not verify
the server. Production readiness, part 2. **No HTTP API change**: no
route, request, response, stored value, audit entry, application
permission or migration changes. **A production start's behaviour
changes**, and two package exports and one operator script are added.
The repository keeps no OpenAPI file; this summary is the change
record.

## What a production start now refuses (C-10, ADR-0226)

With `NODE_ENV=production` and `DATABASE_URL` set, the address must
hold `sslmode=require`, `sslaccept=strict` and `sslcert` naming an
absolute path, each of the five TLS keys (`sslmode`, `sslaccept`,
`sslcert`, `sslidentity`, `sslpassword`) at most once and spelt in
lower case, unencoded. A value is read decoded, so `sslcert` may be
spelt with `%2F` (F6). Each failed condition is one line naming the
key and why, or, for a value that is not an address at all, the one
line `DATABASE_URL must be an address`; no line holds the address or
any part of it.

- **Web app:** the environment schema adds the lines under
  `DATABASE_URL`; the start check prints them and exits 1, as for
  `NODE_DEBUG`. `startup.ts` is not edited.
- **Worker:** the same schema refuses its start.
- **Ops command** (`provision-subscription`): each line is a `Not
  started:` line and the command exits 4 before any database client
  exists (ADR-0205 Decision 4).
- **Not production:** nothing changes. An unset address is refused as
  before, by the web app's start check and the ops command alone.

## Added

- `@app/shared`: `databaseTlsProblems(address)` and
  `DATABASE_TLS_KEYS`.
- `apps/ops`: the script `check-database-address`, the offline form
  check (S7). It reads one address on standard input, applies the
  same rule and prints `ok` (exit 0) or `refused` (exit 1) alone; any
  argument exits 2 with a fixed line and checks nothing. It opens no
  connection and is not in the ops image. The script echoes no
  argument, but `pnpm run` repeats one in its banner and its failure
  line, so the address goes on standard input alone.

## CI

- `web-image`, "Serve with stand-in settings": the stand-in address
  gains the three parameters, `sslcert` naming the image's own CA
  bundle, which exists, so Prisma still dials port 1 and logs P1001.
- `ops-image`, "Run the command offline": the stand-in address gains
  the same; a new run with an address lacking them exits 4 with the
  rule's `sslmode` line and prints no part of the address.
- `production-mode`'s addresses already held the parameters since
  PT-11b2; nothing there changes. Still 13 checks.

No `CHANGELOG.md` entry, as for the other PT milestones. Not here:
the CA's secret and mount on Cloud Run (PT-11b4, PT-11b5), the CA
mode (PT-11b6) and the G1 documents (PT-11b8).
