# API Changes — PT-1

No plan, no upload (ADR-0194). Production readiness, part 2, the first
launch-gate milestone. **No migration, setting or stored value
changes.** One audit action is new.

## What changes

- **`POST /api/properties/{propertyId}/assets/upload-url`**,
  **`POST /api/assets/{assetId}/retry`** and
  **`POST /api/assets/{assetId}/complete`** refuse when the
  organization has no plan, that is, no `organization_subscriptions`
  row. A plan whose start is ahead is accepted (Q1). The answer, with
  HTTP 422 as any validation refusal:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "This organization has no plan yet, so photos cannot be uploaded. VTaVision sets it up when your contract starts.",
    "details": { "reason": "NO_PLAN" },
    "requestId": "…"
  }
}
```

- **Order of checks.** The session, the same-origin check, the body and
  the per-account `UPLOAD` limit come first, unchanged; each refused
  request still counts against the limit as before. In the service the
  permission and the Property's reach come before the plan, so an id
  out of reach still answers 404 exactly as one that does not exist,
  with or without a plan. Retry and completion check the photo's
  status before the plan. A link checks the plan before the size and
  the Property's 20 places.
- **What a refusal leaves.** A refused link makes no row and signs
  nothing. A refused retry leaves the row as it was and signs nothing.
  A refused completion reads no bytes and leaves the row, a `FAILED`
  one included, as it was; once a plan exists the same photo completes.
- **Audit.** Each refusal writes `asset.upload_refused`: resource
  `property` and the Property's id for a link, `media_asset` and the
  photo's id for a retry or completion; metadata
  `{ reason: "NO_PLAN", propertyId, operation }`, with `operation` one
  of `request`, `retry` and `complete`.
- **The upload panel** shows the message. A completion refused for
  `NO_PLAN` did not read the stored bytes, so Retry checks them again
  without a new link, as after a rate limit.
- **Unchanged:** creating a Property (Q3a), listing and downloading;
  the storage `PUT` (token only; PT-2c is to make it row-aware).

## Tests

- `packages/domain/src/property/property.test.ts`, "no plan, no
  upload": each of the three methods refuses with the reason and audits
  once. A link makes no row and signs nothing, and its plan is checked
  before the size and the 20 places. A retry and a completion are
  each tried on a `PENDING_UPLOAD` and a `FAILED` photo: a retry
  leaves the row and signs nothing; a completion leaves the row, reads
  no bytes and scans nothing, and the photo completes once the plan is
  back. A plan not yet started is accepted; a Property of another
  organization is still not found.
- `tests/api/property-reach-routes.test.ts`: the three routes answer
  the reason and sign nothing; out of reach they answer as a missing id
  and audit nothing.
- `upload-panel.test.tsx`: Retry after a `NO_PLAN` completion asks no
  new link; a refused link offers no Retry.
- `tests/e2e/sign-up-and-upload.spec.ts`: the owner creates the
  Property, tries an upload before the plan and sees the refusal, then
  uploads once the plan is provisioned.
- The six `AssetService` build sites in tests are given a plan
  (`everyOrganizationHasAPlan()`, a reader holding `subscriptionFor(…)`,
  or a reader whose plan a test can take away), and the wiring guard in
  `subscription-shape.test.ts` names `apps/web/src/lib/property.ts`.
