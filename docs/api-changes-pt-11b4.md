# API Changes — PT-11b4

The database server's CA gets its secret container and its three
readers. Production readiness, part 2. **No HTTP API change**: no
route, request, response, stored value, audit entry, application
permission or migration changes, and no application code changes.
The infrastructure code and its policy engine change; nothing is
applied. The repository keeps no OpenAPI file; this summary is the
change record (ADR-0228).

## Infrastructure code

- `infra/tofu/secrets.tf`: a tenth container, `database-server-ca`,
  with no version and no value.
- `infra/tofu/iam.tf`:
  `google_secret_manager_secret_iam_member.database_server_ca`, the
  web, migrate and ops accounts each reading that container by
  `roles/secretmanager.secretAccessor`, with no condition.
- `infra/tofu/ci-fixture.tfvars`: `secret_versions` gains
  `database-server-ca = "1"`.

## Policy lists

- `infra/policy/secrets.json`: `containers` gains
  `database-server-ca`.
- `infra/policy/iam.json`: each account's secret accessor list gains
  the CA's container.
- `infra/policy/inputs.json`: `secret_versions` gains
  `"database-server-ca": "1"`.

## The engine (`infra/policy/check-plan.ts`)

- **P2:** ten containers listed, not nine; the check is unchanged.
- **P6:** the CA's container must be read by each account of
  `iam.json`, by the secret accessor role alone. New refusals:
  `<account>, not reading database-server-ca` at the container's
  address, and `<role> on database-server-ca, not the accessor role` at
  the binding's.
- **P8:** the ops account may read its own secret and the CA, by the
  accessor role as the one member. Its refusal now reads `the ops
  account bound beyond reading database-url-ops and
  database-server-ca`.
- **P12:** no code change; `secret_versions`' new key is required in
  CI's mode, and in real-plan mode a map without it is refused.

## Tests

- `tests/infra/policy.test.ts`: a new block for the CA, the fixture's
  plan holding the container and its readers, and the lists' new
  entries.
- `tests/infra/negative/ca-fourth-reader.tf.fragment`: a fourth
  account reading the CA, which CI's offline plan must have refused
  by P6 alone.

## CI

No workflow change. The `infrastructure` job plans the new resources
and the fragment; CI's run is the first offline plan of them. Still
13 checks.

No `CHANGELOG.md` entry, as for the other PT milestones. Not here:
the volume and mount (PT-11b5), the CA mode (PT-11b6) and the G1
documents (PT-11b8).
