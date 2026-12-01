# API Changes — PT-4

A video start is refused while the organization's storage is at or
above its plan's cap (ADR-0203). No migration, no new route, no
permission change. The repository keeps no OpenAPI file; this summary
is the API change record.

## What a member sees

- **The start page.** Where the offer would otherwise be made, an
  organization whose usage is at or above its cap sees "This
  organization's storage is full. Videos can be started once space is
  freed." A missing or not-yet-started plan still shows its own text
  first.
- **`POST /api/video-projects/{projectId}/generations`.** A start
  refused for space answers as every other refusal does: `303` to the
  start page with `error` "This organization's storage is full.
  Nothing was started." No usage or cap figure is shown.
- A replay of a start that already committed still lands on the project
  page, and a video in progress or delivered is still shown: admitted
  videos continue (Q16).

The start is still built only with the test provider's route kit
(ADR-0111); outside it the route answers as if it did not exist.

## Domain

- `GenerationStartServiceDeps.usage: StorageUsageReader` is new. The web
  app hands it `createStorageUsageReader(prisma)`, run outside any
  transaction.
- `StartOffer` and `StartGenerationOutcome` gain
  `{ kind: "STORAGE_FULL" }`.
- `start` reads the subscription, answers `NO_PLAN` when there is none
  or it has not started, then reads usage and answers `STORAGE_FULL`
  when `storageStanding` is `FULL` (`usage >= cap`), all before the
  Unit period is opened. `offer` judges the same after `NO_PLAN` and
  before the Units.
- `planStorageCapBytes(planKey)` is exported from the storage-quota
  module: the catalog's cap, which `AssetService` and the start share.
  `AssetService`'s private `capBytes` now calls it; its behaviour is
  unchanged.
- `GENERATION_START_AUDIT_ACTION.StartRefused` is
  `"generation.start_refused"`.

## Audit

`generation.start_refused`, on `video_project` and the project's id,
with `{ reason: "STORAGE_FULL", videoProjectId }`: once per refused
start, never for the offer. No usage or cap bytes.

## Tests

- `packages/domain/src/orchestration/start-service.test.ts`: offer and
  start at 99.99% and at 100%; a refusal opens no period, writes no
  commit and one audit entry; the offer audits nothing; Premium's cap;
  `NO_PLAN` first without a usage read; a replay at 100%.
- `packages/domain/src/storage-quota/quota.test.ts`: each plan's cap.
- `tests/api/generation-start-routes.test.ts`: the refusal's landing
  and text.
- `.../start/start-view.test.tsx`: the offer's text.
- `tests/integration/generation-start-route.db.test.ts`, on PostgreSQL
  through the web app's composition: a Standard organization filled to
  50.4 GB is offered nothing and refused, with no job, reservation or
  period, and one audit entry.
