# API Changes — PT-10a5

The secret containers, the workload accounts and the bucket role; the
default accounts deprivileged; rules P2 and P6; the owner's secret
values (ADR-0215, "Built in PT-10a5"). Production readiness, part 2.
**No API change**: no route, request, response, stored value,
setting, permission or migration changes, and no application code.
What changes is the infrastructure code, the policy engine and its
lists. CI's job is unchanged. Nothing is applied, deployed or pushed,
and no secret value exists anywhere. The repository keeps no OpenAPI
file; this summary is the change record.

## The code

- `infra/tofu/secrets.tf`: nine secret containers, each with one
  replica in `var.region`, no version, value, rotation or topic.
- `infra/tofu/iam.tf`: the accounts `vtv-web-run`, `vtv-migrate-job`
  and `vtv-ops-job`, with no key and no project-level role; the custom
  role `vtvWebObjects` (`storage.objects.create`, `delete`, `get`,
  `list`) bound to the web account on the bucket alone; secret
  accessor on each of the web service's seven secrets and on each
  job's one; and `google_project_default_service_accounts` with
  `DEPRIVILEGE`, restoring nothing, after the APIs.

## The owner's list

`infra/approved-values.json` holds the owner's answer to the rest of
PT-10 Q2, citing ADR-0215 Decision 10: V28, `ttl`, `expire_time` and
`version_destroy_ttl` of the containers, each `absent`.

## The engine

`node infra/policy/check-plan.ts <plan.json> <schema.json>` now also
refuses, as **P2**, a secret version, an account key or a database
user; a root password or a secret's data; an input marked `sensitive`;
a container not one of the nine, named for a provider, not known or in
another project, one planned twice, and one of the nine not planned;
a provider's setting
in a container's environment, a secret name given as a plain value, a
plain value with a banned name, and a name from a secret not listed;
and a PEM block, a URL with a password, a PostgreSQL URL, an `AIza`
key, a `ya29.` token or a `"private_key"` field in the plan or in a
file under `infra` or `tests/infra`, the negative fragments and a
local `infra/tofu/.terraform` skipped, and a link there refused
unread.
As **P6**, it refuses an account, custom role or binding not on
`infra/policy/iam.json`, and one listed but not planned; an account
planned twice or taken over when it already exists; an account,
role or secret binding in another project, or with a `project`
written in the code and known only at apply; a permission on buckets,
policies or accounts; an owner, editor, viewer, admin, account user or
token creator role; a binding with a condition, to any member but a
listed account of the project, or on no planned bucket or secret; an
account key, a project-level binding or any other IAM type; default
accounts not deprivileged once with nothing restored; and a Cloud Run
service or job with no account. It prints
`Policies passed: P1, P2, P5, P6, P7, P12, P13.` The six types are on
`resource-types.json`, their fields in the regenerated
`schema-fields.json` and classified.

`node infra/policy/preflight.ts` now also refuses, in the root files,
a call of a function that reads the operator's machine (any name
starting `file`, `templatefile`, `pathexpand`, `abspath`), renders a
template (`templatestring`) or is new at each apply (`uuid`,
`timestamp`, `bcrypt`).

## Shared lists

`infra/policy/secrets.json` holds the nine containers, the seven
secret names, the provider words and settings, and the banned
environment names the image guard held; `tests/container-images.test.ts`
now builds its `BANNED_ENV` from it, unchanged.
`infra/policy/iam.json` holds the accounts, the role and the
bindings.

## Tests

- `tests/infra/policy.test.ts`: the fixtures hold the 24 new
  resources and the six schemas; each P2 and P6 case is refused, and
  a public member on a secret fails P5 and P6; the list holds V28;
  `iam.json` is pinned as plan section 6.6's set.
- `tests/container-images.test.ts`: the whole banned-name list of
  `secrets.json` is pinned, so it shrinks only with the guard.
- `tests/infra/preflight.test.ts`: each refused call, including one
  after a `-`, and the same names in a string or a comment passing.
- `tests/infra/negative/database-url.tf.fragment`: a PostgreSQL URL in
  a network's description, refused by P2 alone in CI.
