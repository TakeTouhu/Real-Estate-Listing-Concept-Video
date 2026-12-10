# API Changes — PT-20a

The content check's port and fake (ADR-0249). Production readiness,
part 2. No migration, dependency, setting or customer-visible text.
No route changes.

## HTTP

No route or answer changes. The start does not call the check yet
(PT-20b1).

## Database

No schema change. A verdict is not stored.

## Internal API

- `@app/domain`: `CONTENT_CATEGORIES`, `acceptVerdict`,
  `UNAVAILABLE_CONTENT_MODERATOR`, `NO_PHOTO_SOURCE`, and the types
  `ContentCategory`, `ContentItem`, `ContentTextItem`,
  `ContentPhotoItem`, `ContentCheckText`, `ContentCheckPhoto`,
  `ContentCheckRequest`, `ContentFinding`, `ContentVerdict`,
  `ContentModerator`, `ModerationPhotoSource` and
  `AcceptedContentVerdict`.
- `@app/ai-providers`: `createFakeContentModerator(env, options)` and
  `FakeContentModeratorOptions`, refused with `CONFIGURATION_ERROR`
  in production, given or ambient, and unless `VIDEO_PROVIDER` is
  `fake`.
- `apps/web/src/lib/generation-start.ts`: `contentModeratorFor(env)`,
  the test check or `UNAVAILABLE_CONTENT_MODERATOR`; nothing calls it
  yet.

## Logs and exit codes

None.

## Tests and CI

`packages/domain/src/content-moderation/verdict.test.ts`,
`packages/ai-providers/src/content-moderation/fake.test.ts` and new
cases in `apps/web/src/lib/generation-start.test.ts`. No new CI
check: the `verify` job runs them.

Not applicable: the architecture and sequence diagrams (no new
component runs: a port, a test check and a selector, none called),
the ER diagram (no schema change), OpenAPI (no route changes),
`CHANGELOG.md` (no entry for this plan's PRs).
