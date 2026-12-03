# ADR-0226 — Prisma's TLS behaviour, measured in the database job

Status: Accepted (PT-11b1, 2026-12-03). The CTO's decisions for PT-11
of 2026-12-03, row PT-11b1, its calls C-11 and C-12 and the three
cases S8 adds, with the plan's section 8.2 as they amend it. The
decisions expected ADR-0228; numbers are given at merge, 0224 is held
for PT-10b6, and this is the next free one. A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26. It
needs none of the owner's PT-11 questions Q1 to Q3, which are
unanswered, and writes no owner value. No migration, route or stored
value changes; the `database` job gains two steps; still 12 checks.

Builds on: ADR-0054 Decision 7 (no scheduler, timer or paid call),
ADR-0179 (one pinned PostgreSQL), ADR-0216 (Cloud SQL takes encrypted
connections alone and leaves the client side to PT-11b).

## Context

Prisma's PostgreSQL page names three parameters: `sslmode` (`prefer`,
`disable`, `require`), `sslcert` (the CA to trust) and `sslaccept`
(`accept_invalid_certs` by default, or `strict`). It has no
`verify-full`, and does not say whether `strict` checks the server's
name. That fact decides the server CA mode (PT-11b6) and whether the
owner's Q2 applies. PT-11b1 measures it, with what S8 asks: which of a
repeated key Prisma reads, and whether `require` ever falls back to
plain text.

## Decision 1 — Two servers of the job's own image

`tests/database/dbtls-certificates.sh` makes, in a folder of the
runner's temp folder, two CAs (only the test CA signs) and two server
certificates from the test CA: `named`, whose SAN is
`DNS:localhost, IP:127.0.0.1`, and `nameless`, with no SAN and a
common name that is not a host. The CAs' keys are deleted once both
are signed. No real host name and no key of a real system appear.

The step "Start two PostgreSQL servers that take TLS alone" runs the
image of the job's `postgres` service, read from its container, twice:
`named` on `127.0.0.1:5433`, `nameless` on `127.0.0.1:5434`, each with
`ssl=on`, its own certificate and key, and the folder mounted
read-only. The image's user, 999, owns each key, mode 0600 (C-11).
Their `hba_file` keeps the image's `local` line for its own start and
admits TCP with TLS alone (`hostssl`), as Cloud SQL's encrypted-only
mode refuses plain text. The job's own server, with TLS off, is the
third.

## Decision 2 — No password on the TLS servers

The `hostssl` and `local` lines use `trust`: the role `dbtls` has no
password. The servers listen on the runner's loopback alone, live for
the job and hold nothing but F8's migrations. The measurement is about
TLS, not authentication, and no secret then exists to keep out of a
log. The plan was silent here; this is the builder's call.

## Decision 3 — The wait (C-12)

Each server is asked `pg_isready` over TCP inside its container,
every 5 s for 20 tries, the `postgres` service's own interval and
tries; one that never answers prints its last 50 lines, which hold no
value of the run. No step limit is added. `vitest.dbtls.config.ts` takes the
database suite's settings whole, its limits and the engine's two names
included, so no number is new. A test holds the loop to the service's
two values.

## Decision 4 — The cases, pinned

The step "Measure what Prisma verifies over TLS" runs `pnpm run
test:dbtls` (`tests/database/tls.dbtls.test.ts`). Each case opens a
client with its own address, connects, and reads `ssl` from
`pg_stat_ssl` for its own backend. A refusal keeps Prisma's code and
the text after the last `: ` of its message's last line, when there
is one and it is letters, spaces and brackets alone; never an address
or path. The first test's read and F8's count go through the same
filter, so a server that cannot be reached shows a code alone.
"Strict" below is `sslmode=require`, `sslcert` the CA's absolute path
and `sslaccept=strict`.

| Id | Address and server | Measured |
| --- | --- | --- |
| F1 | `require`, `sslcert` the unrelated CA, no `sslaccept`; each server | encrypted |
| F2 | strict, the unrelated CA; `named` by `localhost` | P1011, unable to get local issuer certificate |
| F3 | strict, the CA; `named` by `localhost` | encrypted |
| F4 | strict, the CA; `nameless` by `127.0.0.1` | P1011, IP address mismatch |
| F4b | strict, the CA; `nameless` by `localhost` | P1011, hostname mismatch |
| F5 | strict, the CA; `named` by `127.0.0.1` | encrypted |
| F6 | F3, `sslcert` spelt with `%2F` | encrypted |
| F7 | `sslmode=disable`; `named` | P1010, refused by the server |
| F8 | `prisma migrate deploy`, strict | unrelated CA: exit 1, P1011; the CA: applies every migration |
| F9a, F9b | `sslaccept` twice, unrelated CA | the last is read |
| F9c, F9d | `sslmode` twice | the last is read |
| F9e, F9i | `sslcert` twice, strict, in each order | the last is read |
| F9f, F9g | `SSLMODE=disable`; `SSLACCEPT=strict` | neither is read |
| F9h | `sslaccept=STRICT`, the unrelated CA | read: P1011, as F2 |
| F10 | strict; the job's server, TLS off | P1011, server does not support TLS |
| F10b | `sslmode=require` alone; the same | P1011, server does not support TLS |
| F10c | F1's address; the same | P1011, server does not support TLS |
| F11 | `sslmode=prefer`; the job's server, TLS off | plain |

A first test finds the job's server with `ssl` off and its address
with no key beginning `ssl` in any case, which F10 and F11 need. A
Prisma upgrade, a new image or a new OpenSSL on the runner that
changes any answer fails the job.

**Measured on** this machine: Prisma 5.22.0 (query and schema engines
`debian-openssl-3.0.x`, both linked to the system's `libssl.so.3`),
PostgreSQL 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1), OpenSSL 3.0.13 (Ubuntu
3.0.13-0ubuntu3.16), Node.js 22.23.4, as local servers with the same
certificates and `hba_file`. CI runs the same file against the job's
`postgres:16.16-trixie` image, on Ubuntu 24.04's OpenSSL.

## What the measurement says

- **With `strict`, Prisma checks the dialled name or address against
  the certificate.** A certificate from the trusted CA that names no
  host is refused when dialled by its address (F4) and by the name
  `localhost` (F4b); one naming the dialled name or address passes
  (F3, F5).
  Research reads Google's per-instance CA certificate as naming no host
  for a private IP (not measured here); if so, a strict address to that
  IP is refused, and the owner's Q2 applies. PT-11b6 is not built.
- **Without `strict` nothing is verified** (F1), even with a CA named.
  `pg_stat_ssl` shows `ssl` true for such a client: it proves
  encryption, not verification (C-11).
- **`require` did not fall back to plain text** in the three forms
  measured, alone, with a CA and with `strict` (F10b, F10c, F10);
  `prefer` does (F11).
- **Of `sslaccept`, `sslmode` and `sslcert` given twice, Prisma reads
  the last** (F9a to F9e, F9i). **It does not read the key names
  `SSLMODE` and `SSLACCEPT`** (F9f, F9g), **but reads the value
  `STRICT`** (F9h). `sslidentity`, `sslpassword` and other capitalised
  names are not measured. `URLSearchParams.get` reads the first, so a
  rule reading that way would check a value Prisma does not use:
  PT-11b3's rule is to refuse a repeated or case-variant key (C-10).
- **The schema engine checks the chain** (F8). F8 does not dial the
  `nameless` server or repeat F9.

## What the tests show

- The 24 tests of `tls.dbtls.test.ts` pass on this machine: the first
  test, nine connection cases (F1 twice, F2 to F4, F4b, F5 to F7),
  thirteen key cases (F9a to F9i, F10, F10b, F10c, F11) and F8.
- `tests/container-images.test.ts` holds the two steps' lines but
  comments word for word, after the client's generation and before the
  migrations; every Docker command of the `database` job word for
  word and the line count naming Docker; and the wait loop to the
  service's interval and tries. The guard that bans Docker outside the
  listed jobs now lists `database`. Thirteen changes to `ci.yml`, each
  applied alone, each failed it: `sleep 5` made `sleep 1`; the
  service's `--health-retries 20` made 21; a `docker pull` line added;
  `-p` without `127.0.0.1`; `seq 1 20` made 30; `-c ssl=on` dropped;
  `continue-on-error: true` on either step (two); `|| true` after
  `pnpm run test:dbtls`; `true ||` before the certificate script; the
  measuring step deleted; its `DBTLS_DIR` deleted; and both steps
  moved after "Apply migrations to an empty database".

## Documents, and what does not apply

- **API change summary:** not applicable: no route, request,
  response, export or package subpath changes; the root script
  `test:dbtls` and its configuration are test tooling.
- **Migration:** none; `docs/migration-notes.md` says so.
- **`CHANGELOG.md`:** no entry, as for the other PT milestones.
- **Size:** about 640 changed lines.

## Consequences

- PT-11b2 to PT-11b5 build on these facts. PT-11b6 waits on Q2: F4 is
  refused.
- No code reads the migrate job's address: its image runs Prisma's CLI
  alone, so that the address holds `strict` is to be checked by a
  person (S7, C-10); PT-11b2 and PT-11b8 carry it.
- The `database` job pulls no new image; it starts two containers of
  the one it already has.

## Risks

- The servers trust any role over TLS: the measurement says nothing
  of authentication, which PT-11b2 meets with passwords.
- F2, F4, F4b, F9b, F9h and F9i are pinned by OpenSSL's words, F10
  to F10c by the engine's;
  an update that rewords them fails the job though the behaviour is
  unchanged.
