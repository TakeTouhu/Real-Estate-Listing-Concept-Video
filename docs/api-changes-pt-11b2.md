# API Changes — PT-11b2

`production-mode` talks to its database over TLS. Production
readiness, part 2. **No HTTP API change**: no route, request,
response, stored value, audit entry, application permission or
migration changes. No package interface changes. The repository keeps
no OpenAPI file; this summary is the change record.

CI, the `production-mode` job:

- **Make this run's authority, leaves and settings**: the job's
  authority signs a fourth leaf, `db`, naming `db.rd11.test`; a second,
  unrelated authority signs one leaf, `other-db`, naming it too, and
  its key and certificate are deleted once it has. Each database key is
  mode `0600` and owned by the server's user, 999 (C-11). Each server's
  file is the image's `local all all trust` line and `hostssl all all
  all scram-sha-256`. The web app's and the migrations' addresses gain
  `sslmode=require&sslaccept=strict&sslcert=/run/rd11/ca.pem`.
- **Start the stand-ins**: the database runs with `ssl=on`, its leaf,
  that file and `log_connections=on`. A second server, `other-db`,
  runs the same way with the unrelated leaf on a new internal network,
  `rd11-other`, aliased `db.rd11.test`, from the same settings file,
  and waits as the database does, 30 tries a second apart.
- The migration image's three runs and the ops image's runs from
  the spec now mount this run's authority read-only at
  `/run/rd11/ca.pem`, as the web app already did; the web app's
  address now names that file as `sslcert`.
- **Make the provisioning role**: the ops role's address gains the
  three parameters; the runner's `psql` sets `PGSSLMODE=verify-ca` and
  this run's authority.
- **Read each role's connections over TLS** (new, after the sign-in
  limit, the migrations' 5 minutes): a plain connection over TCP is
  refused; `pg_stat_ssl` shows every backend of the web app's
  encrypted; the migration image runs
  `tests/production/own-connection-tls.sql` through `prisma db
  execute`, which raises unless its own row is encrypted; the server's
  log holds three or more connections of the ops role, each `SSL
  enabled`.
- **Refuse a server of an unrelated authority** (new, the migrations'
  5 minutes; S7): against `other-db` the migration image exits 1 with
  P1011 and OpenSSL's `unable to get local issuer certificate`, the
  ops command exits 3 with its `Not completed (P1011)` line, and a
  second web app's readiness answers 503 and logs the database probe's
  P1011.
- **Stop the database, then start it again**: after readiness
  recovers, `pg_stat_ssl` shows the web app's backends encrypted.
- "Stop the stand-ins" removes `other-db`, `other-web`, `ops` and
  `rd11-other` too.

New file: `tests/production/own-connection-tls.sql`.
`tests/production/support/ops.ts` gives the ops image the authority.
`tests/container-images.test.ts` holds every new command word for
word, the address lines as booleans so they are never printed; the
new comments are not pinned.
Not here: the production refusal of an address without the three
parameters, the stand-in addresses of `web-image` and `ops-image`, and
the offline form check (PT-11b3); the secret and mount on Cloud Run
(PT-11b4, PT-11b5); the server's CA mode (PT-11b6). No `CHANGELOG.md`
entry, as for the other PT milestones. CI still runs 13 checks.
