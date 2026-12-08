# API Changes — PT-11b5

The database server's CA gets its read-only secret volume and mount on
the web service and both jobs. Production readiness, part 2. **No HTTP
API change**: no route, request, response, stored value, audit entry,
application permission or migration changes, and no application code
changes. The infrastructure code and its policy engine change; nothing
is applied. The repository keeps no OpenAPI file; this summary is the
change record (ADR-0228, which names this milestone; no new ADR).

## Infrastructure code

- `infra/tofu/web.tf`: the web service's template gains one volume,
  `database-server-ca`: a secret volume of the container
  `database-server-ca`, one item `server-ca.pem` at
  `var.secret_versions["database-server-ca"]`, never `latest`,
  `default_mode` and the item's `mode` both `292` (octal 0444). The
  web container mounts it at `/database-server-ca`, with no
  `sub_path`. The ClamAV sidecar mounts nothing.
- `infra/tofu/jobs.tf`: the same volume on the migrate and ops jobs'
  templates, and the same mount on each job's one container.

A production address's `sslcert` can then name
`/database-server-ca/server-ca.pem`, an absolute path (PT-11b3's
rule). Writing the addresses that way is G1's step 5 (PT-11b8).

## The engine (`infra/policy/check-plan.ts`)

- **P3:** before, any volume on a Cloud Run resource was refused.
  Now the web service and the two jobs must each have exactly the
  CA's one volume as above, written and planned, and their one listed
  container exactly its one mount. New refusals at the resource's
  address: `volumes, not the database server's CA alone, read-only by
  a version's number` and `volume_mounts, not the CA's one mount at
  /database-server-ca`. Any other Cloud Run resource keeps the old
  refusal, `a volume, which could mount a secret or the bucket`. The
  sidecar's mounts stay P9's. The rule text names the one volume.
- No other rule changes: P12 already requires the version's key, and
  P6 already makes each of the three accounts read the container.

## Tests

- `tests/infra/fixtures/plan-good.json`: the volume and mount on the
  three resources, written and planned, by hand as `tofu show -json`
  writes the other blocks.
- `tests/infra/policy.test.ts`: a new block. Each of F18's cases is
  refused by P3 alone, written and planned: a wider `default_mode` or
  `items.mode`, the item's mode left unset, a second item, the version
  unset or `latest`, another secret, a second volume, the bucket
  mounted beside it or in its place, no volume, a `sub_path`, another
  directory, a second mount, no mount. The block also shows that the
  schema has no field to make a mount writable, reads no values of a
  reader being destroyed, and holds the three blocks in `web.tf` and
  `jobs.tf` word for word. The PT-10a12 case of another secret on the
  ops job now gets the new message.
- No negative fragment is added: see `TODO.md`, "Open in PT-11b5".

## CI

No workflow change. The `infrastructure` job plans the new blocks and
runs `tofu fmt`, `validate` and the engine on them; CI's run is the
first offline plan of them. Still 13 checks.

No `CHANGELOG.md` entry, as for the other PT milestones. Not here:
the CA mode (PT-11b6) and the G1 documents (PT-11b8).
