# API Changes — PT-10a4

The network, the private bucket and the image registry; rule P5; the
owner's bucket and registry values (ADR-0215). Production readiness,
part 2. **No API change**: no route, request, response, stored value,
setting, permission or migration changes, and no application code.
What changes is the infrastructure code, the policy engine, its lists
and the preflight. CI's job is unchanged. Nothing is applied,
deployed or pushed. The repository keeps no OpenAPI file; this summary
is the change record.

## The code

- `infra/tofu/network.tf`: the VPC `vtv-network`, the subnet
  `vtv-run-egress` (`10.8.0.0/24`, in `var.region`), the reserved
  range `vtv-private-services` (`/16`) and its service networking
  connection. No firewall rule, router or NAT.
- `infra/tofu/storage.tf`: the bucket `<project_id>-content`, in
  `var.region`, uniform access, public access prevention `enforced`,
  `force_destroy = false`, `deletion_policy = "PREVENT"`, soft delete
  604800 seconds, versioning off.
- `infra/tofu/registry.tf`: the Docker repository `vtv-images`, in
  `var.region`, immutable tags, no cleanup policy.

## The owner's list

`infra/approved-values.json` holds the owner's answers to PT-10 Q2,
each citing its line of ADR-0215 Decision 5: V23 soft delete
604800, V24 versioning `false`, and V25 (lifecycle rules), V26
(retention policy, object retention) and V27 (registry cleanup)
`absent`.

## The engine

`node infra/policy/check-plan.ts <plan.json> <schema.json>` now also
refuses, as **P5**: a number of buckets other than one; a bucket
without uniform access, public access prevention `enforced`,
`force_destroy = false` or the deletion policy `PREVENT`; a location
not planned as the region; a destroy or replacement of it; CORS, a
website or a custom placement, written or planned; a locked or
not-known retention lock; and `allUsers` or `allAuthenticatedUsers`
in any string of any resource. It prints `Policies passed: P1, P5, P7,
P12, P13.` The six types are on `resource-types.json`, their fields in
the regenerated `schema-fields.json` and classified in
`time-fields.json` and `not-time.json`.

## The preflight

A `dynamic` block in any root file is refused as "a dynamic block":
the plan's configuration leaves it out, so P7 could not see what it
writes.

## Tests

- `tests/infra/policy.test.ts`: the fixtures hold the six resources
  and their schemas; each P5 case is refused; the list holds the
  owner's Q2 values; with neither file readable the engine names the
  plan.
- `tests/infra/preflight.test.ts`: three dynamic blocks, nested or
  not, are refused; an argument named `dynamic` is not.
