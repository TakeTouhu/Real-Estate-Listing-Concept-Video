# API Changes — PT-10b1

Two upload log lines for alerting: `MALWARE_FOUND` in the quarantine
branch and `IMAGE_NOT_PROCESSED` in the image catch. Production
readiness, part 2. **No API change**: no route, request, response,
stored value, audit entry, application permission, migration or
OpenTofu code changes. The repository keeps no OpenAPI file; this
summary is the change record.

## The application

- `packages/domain/src/property/asset-service.ts`: `AssetServiceLog`
  gains `warn`; the codes `MALWARE_FOUND` and `IMAGE_NOT_PROCESSED`
  are exported. `completeUpload` writes one `WARNING` line with
  `code` and `assetId` alone when the scan answers `INFECTED`, and one
  when the image library throws; a logger that throws changes nothing
  it answers or stores (ADR-0222).
- `packages/domain/src/testing/in-memory-property.ts`:
  `noLeftoverOriginal` drops a warning.
- The web app's wiring is unchanged: its `assets` logger already has
  `warn`.

## The tests

- `packages/domain/src/property/property.test.ts`: "the two upload
  lines an alert counts (ADR-0222)".
- `tests/integration/failed-photo-original.db.test.ts`: the line in
  PostgreSQL's flow.

## The production-mode job's log report

- `tests/production/log-report.mjs`: requires exactly one
  `MALWARE_FOUND` warning of the component `assets`, the line of the
  browser test's quarantined file, and still fails on any other
  unlisted warning (ADR-0222 Decision 6). The workflow is unchanged.
- `tests/production/log-report.test.ts`: the line accepted once; none,
  two, an `IMAGE_NOT_PROCESSED` line or the code from another
  component refused.

## The documents

- `docs/decisions/0222-two-upload-lines-an-alert-can-count.md` (new).
- `docs/SaaSOperations.md`: a new end section names the two lines.
- `docs/decisions/TODO.md`: a new section, "Open in PT-10b1".
- `docs/Roadmap.md`, the part 2 gap analysis and
  `docs/migration-notes.md`: one note each.

Still 12 checks.
