# API Design

Version: 1.0
Status: Draft

## Conventions

- REST + JSON under `/api/v1`
- OpenAPI is the contract source of truth
- Authentication and organization scope required
- Schema validation for all requests
- Audit logging for writes
- `Idempotency-Key` required for generation and billing-sensitive commands
- Stable internal error codes; never expose provider payloads or secrets

## Endpoints

### Authentication and organization

- `POST /auth/login`
- `POST /auth/logout`
- `POST /organizations/{organizationId}/invitations`
- `POST /invitations/{token}/accept`

### Properties

- `GET /properties`
- `POST /properties`
- `GET /properties/{propertyId}`
- `PATCH /properties/{propertyId}`
- `DELETE /properties/{propertyId}`

### Assets

- `POST /properties/{propertyId}/assets/upload-url`
- `POST /properties/{propertyId}/assets/complete`
- `GET /properties/{propertyId}/assets`
- `PATCH /assets/{assetId}`
- `DELETE /assets/{assetId}`
- `POST /assets/{assetId}/reanalyze`

### Video projects

- `POST /video-projects`
- `GET /video-projects`
- `GET /video-projects/{projectId}`
- `PATCH /video-projects/{projectId}`
- `POST /video-projects/{projectId}/storyboard/generate`
- `PATCH /video-projects/{projectId}/storyboard`

### Generation

- `POST /video-projects/{projectId}/estimate`
- `POST /video-projects/{projectId}/generations`
- `GET /generations/{jobId}`
- `POST /generations/{jobId}/cancel`
- `POST /generations/{jobId}/retry`

Example request:

```json
{
  "durationSeconds": 30,
  "aspectRatio": "16:9",
  "resolution": "1080p",
  "stylePreset": "natural",
  "cameraMotion": "slow-walkthrough",
  "prompt": "明るく自然で誤認を招かない室内紹介動画",
  "negativePrompt": "存在しない家具、設備、窓、扉、眺望を追加しない",
  "includeMusic": true,
  "includeCaptions": true
}
```

Example response:

```json
{
  "jobId": "job_public_123",
  "status": "QUEUED",
  "reservedCredits": 12,
  "estimatedCompletionSeconds": 420
}
```

### Outputs

- `GET /video-projects/{projectId}/outputs`
- `GET /outputs/{outputId}/download-url`
- `POST /outputs/{outputId}/approve`
- `POST /outputs/{outputId}/reject`
- `DELETE /outputs/{outputId}`

### Billing

- `GET /billing/plan`
- `GET /billing/usage`
- `GET /billing/credits`
- `POST /billing/checkout-session`
- `POST /billing/webhooks/stripe`

### Internal provider webhooks

- `POST /internal/webhooks/wavespeed`

This endpoint must verify the current WaveSpeedAI-supported signature or authentication mechanism, deduplicate events, and resolve jobs using internal provider references.

### Browser reports

- `POST /api/csp-report` — built in PT-7c2 (ADR-0189). Browsers' page
  policy violation reports, `application/csp-report` or
  `application/reports+json`. Unauthenticated by nature, so outside
  the organization scope, the audit log and the origin check; it reads
  no cookie. Answers `204` with no body, `400`, `413` (over 16 KiB) or
  `415`, and logs only categories of reports from `APP_BASE_URL`'s own
  pages (`docs/api-changes-pt-7c2.md`). Nothing reports to it until
  PT-7c3. Since PT-7c3 both page policies report to it, and every page
  answer names it in `Reporting-Endpoints` (`docs/api-changes-pt-7c3.md`).

## Error envelope

```json
{
  "error": {
    "code": "INSUFFICIENT_CREDITS",
    "message": "動画生成に必要なクレジットが不足しています",
    "requestId": "req_123",
    "details": {}
  }
}
```

*A rate limit's refusal (`RATE_LIMITED`) answers 429 with `Retry-After` in
seconds and `details.retryAfterSeconds` (ADR-0173).*

## Events

- `generation.queued`
- `generation.started`
- `generation.progressed`
- `generation.completed`
- `generation.failed`
- `output.approved`
- `credit.reserved`
- `credit.settled`
- `subscription.updated`

Events and webhooks require replay protection and idempotent consumers.

## Additional Unit purchases in production

*Added in PT-9e (ADR-0210).* `POST
/api/organizations/{organizationId}/unit-purchases`, the form post of
the purchase confirmation step (`docs/api-changes-up-3.md`), refuses
every approval in production until generation is activated (ADR-0207,
Q7). A holder of `billing.manage` is sent back, `303`, to the buy page
with "Additional Units are not sold yet. Nothing was bought.", audited
as `unit_purchase.refused` with reason `SALES_CLOSED`; anyone else
gets the existing refusal. Nothing is bought; see
`docs/api-changes-pt-9e.md`.
