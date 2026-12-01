# API Changes — PT-5c

The dashboard and the Property page show the organization's storage
notices, and the upload panel is blocked with no plan or at 100%
(ADR-0204 Decision 5; ADR-0053 Decision 4). PT-5c takes no ADR of its
own. No migration, no new route, no permission change. The repository
keeps no OpenAPI file; this summary is the API change record.

## What a member sees

- **Where.** On each organization's card on the dashboard, under its
  name, and on the Property page above the upload panel (CTO call
  C10). Computed on each render (Q9): no timer, no email, no figure.
- **80%:** "This organization has used 80% of its storage." To an
  `OWNER` or `ADMIN`, by role, as `mayChangeMfaRequirement` decides
  (ADR-0053 Decision 4; CTO call C16).
- **90%:** "This organization has used 90% of its storage. New uploads
  and new videos stop at 100%." To an `OWNER`, an `ADMIN` and every
  member holding `asset.upload` (Q10).
- **Full:** "This organization's storage is full. New uploads and new
  videos are refused until space is freed." To the 90% audience (CTO
  call C14).
- A `VIEWER` or `BILLING` member, who holds no `asset.upload` and is
  not an `OWNER` or `ADMIN`, sees no notice. A `VIEWER` granted
  `asset.upload` sees the 90% and Full notices, never the 80% one.
- Levels are `storageStanding` over the figure the uploads, the video
  start and the Units page use; "at 80%" means at or above (C4).

## How `asset.upload` is read

- **Dashboard.** The member's effective permissions in the
  organization (role template, individual grants, groups), as
  `authorizeOrganization` reads them. The notice names no Property, so
  Property-rooted scope is neither used nor widened.
- **Property page.** The same read, made only after the page has
  reached the Property (`properties.get`, Property-rooted). Together
  they are the upload link's own check: `asset.upload` by
  `authorizeOrganization`, then the Property's reach.

## The upload panel

- `UploadPanel` takes `blocked: "NO_PLAN" | "STORAGE_FULL" | null`.
  Blocked, "Choose files" is disabled, chosen or dropped files are
  ignored, and the panel shows the server's own refusal word for word:
  ADR-0194's "This organization has no plan yet, …" or ADR-0200's
  "This photo would take the organization past its storage limit, so
  it was not uploaded." A test holds the copies equal to
  `NO_PLAN_UPLOAD_MESSAGE` and `STORAGE_FULL_UPLOAD_MESSAGE`.
- `NO_PLAN` for a member holding `asset.upload` in an organization with
  no subscription row; `STORAGE_FULL` for one at or above the cap,
  where the server admits no file (Q3). Anyone else: `null`.
- The server refuses on its own: the link, the retry and the
  completion are unchanged (PT-1, PT-3b1, PT-3b2), and the browser
  test asks the route directly.

## Domain

- `StorageStandingService.notice(actorUserId, organizationId)` answers
  `StorageNoticeView { notice, uploadBlocked }`. It throws `FORBIDDEN`
  for a non-member. A member no notice reaches and who holds no
  `asset.upload` reads nothing more; with no plan, usage is not read.
- `storageNoticeFor(standing, role, permissions)` is the audience rule.
  `StorageNotice`, `StorageNoticeView` and `UploadBlocked` are exported.

## Audit

None. Showing a notice is not audited (Q13).

## Tests

- `standing-service.test.ts`: each role at 79.99%, 80%, 90% and 100%;
  a `VIEWER` granted `asset.upload`; no plan; a non-member and another
  organization's member refused; no usage read where none is due;
  nothing audited.
- `upload-panel.test.tsx`: blocked each way, disabled, nothing sent;
  the copies equal the server's.
- `units-page.test.tsx` (the dashboard, real service): each role at
  each level; no plan. `property-page.test.tsx`: the notice above the
  panel and `blocked` handed to it. Five page tests that render the
  dashboard now stub the notice.
- `tests/e2e/storage-notices.spec.ts` with
  `tests/e2e/support/storage.ts`, which writes `READY` rows with their
  byte facts to the e2e database: at 85% the Units page reads
  "Storage: 170.0 GB of 200 GB used (85%)", the `OWNER` sees the 80%
  notice and a `CREATOR` none; at 100% the Property page says full,
  "Choose files" is disabled and the route answers 422 `STORAGE_FULL`.
  This also runs PT-5a's figure through the real usage read.
- `sign-up-and-upload.spec.ts`: before the plan, the panel is blocked
  with the `NO_PLAN` refusal and the route answers 422 `NO_PLAN`,
  where the spec used to upload and read the refusal.

## Left open

`TODO.md`: the storage item's PT-5c amendment and "Open in PT-5c".
