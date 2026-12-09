# API Changes — PT-12a3

Database and route tests for ending uploads left unfinished.
Production readiness, part 2. **No API change**: no route, request,
response, stored value, audit entry, application permission or
setting changes, and no migration. Tests and docs only.

## What the tests hold

- `tests/integration/abandoned-uploads.db.test.ts` runs ADR-0232's
  `abandonStale` against PostgreSQL, and POST Complete on a stale
  `SCANNING` photo through the web app's own composition.
- The Property page's test shows that rendering the page and its
  storage notice ends no photo left unfinished.

What they leave open is in `docs/decisions/TODO.md`, "Open in
PT-12a3".
