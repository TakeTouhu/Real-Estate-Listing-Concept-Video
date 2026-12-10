# ADR-0249 — The content check's port and fake

Status: Accepted (PT-20a, 2026-12-10). The CTO's decisions for PT-20
and PT-21 of 2026-12-10, calls C-1 to C-4 and C-11 to C-13 with
findings F5, F18, F19 and S4 to S7, which win over the plan's
sections 3.2 and 3.6. A milestone of production readiness, part 2,
approved by the product owner on 2026-11-26. No migration, setting,
dependency or customer-visible text; CI still runs 13 checks.

Builds on: ADR-0052 Decision 15 (content moderation), ADR-0014 (the
integrity check, which stays apart), ADR-0090 (the test provider's
guard) and ADR-0111 (the web app's start). The owner's questions Q1
to Q3 are open; nothing here depends on them.

## Context

ADR-0052 Decision 15 blocks generation for eleven categories, before
a paid provider call wherever reasonably possible, with no Unit
consumed, and keeps that check apart from the integrity rules: never
"one check or one error vocabulary". Nothing checks a prompt or a
photo for any of them (`TODO.md`, "Check generation against ADR-0052
Decision 15's prohibited-content categories"). The names
`PromptModerator`, `ModerationCode` and `ModerationVerdict` are
ADR-0014's integrity check. PT-20 adds the check at the start in
three PRs; this one is the port, its rules, a test check and the one
place that chooses between them. Nothing calls them yet.

## Decision 1 — The port (C-1 to C-3, F5)

`packages/domain/src/content-moderation/`, exported from
`@app/domain`, apart from `storyboard/moderation.ts`:

- `CONTENT_CATEGORIES`: Decision 15's eleven, in its order, one closed
  code each, from `SEXUAL` to `PROVIDER_POLICY`. No word list.
- Items: `NOTES` and `AVOID_NOTES` (the customer's own text, each
  once), and `PHOTO` with the scene's position, counted from 1.
- `ContentCheckRequest`: the organization id, the texts with their
  items, and the photos, each its item, its asset id and a `read()`
  that the start binds to the organization and the asset through a
  `ModerationPhotoSource` (C-2). A read returns the normalized JPEG's
  bytes once their stored digest is checked. The port carries no
  storage key, link or vendor text.
- `ContentVerdict`: `ALLOWED` with the items it `checked`, `BLOCKED`
  with findings, each an item and a category alone (C-3), or
  `UNAVAILABLE`. `ContentModerator.check` answers one call per start.

## Decision 2 — The verdict rules (C-4, S5, S6)

`acceptVerdict(request, raw)` reads a moderator's answer as untrusted
and returns `ALLOWED`, `BLOCKED` with rebuilt findings, or
`UNAVAILABLE` with a cause, `UNAVAILABLE` or `MALFORMED`. PT-26's
adapters are tested against these rules:

1. `ALLOWED` only when it names every item of the request, and no
   other; otherwise `MALFORMED`.
2. A vendor block that maps to no category is the adapter's
   `UNAVAILABLE`; no category is added for it.
3. `BLOCKED` with no findings, a finding on an item not in the
   request, or a category outside the eleven is `MALFORMED`.
4. Anything that is not one of the three answers, or that throws
   while it is read, is `MALFORMED`.
5. A request with no item, an item that is not an item, or one item
   twice is a defect: every answer to it is `MALFORMED`.

Each finding comes back as its item and category alone, so a score,
reason or link a moderator adds is never passed on. Both causes
refuse the start; the cause is for the log line PT-20b1 writes (C-5).

## Decision 3 — Where no check can run (C-2, C-13)

`UNAVAILABLE_CONTENT_MODERATOR` answers every request `UNAVAILABLE`
and reads nothing. `NO_PHOTO_SOURCE` binds a read that always rejects
with `CONFIGURATION_ERROR`; the start gets it until PT-26 builds the
real source with its adapter, so an adapter wired without one fails
closed.

## Decision 4 — The test check (C-11, C-12, S4)

`createFakeContentModerator` in
`packages/ai-providers/src/content-moderation/fake.ts`. A text holding
`[fake-content:block:<CATEGORY>]` is blocked for that category; a
marker naming anything else, in any case or nothing, is a block that
maps to none, so the answer is `UNAVAILABLE` (Decision 2, rule 2). A
text holding `[fake-content:unavailable]` makes the answer
`UNAVAILABLE`, whatever else is blocked. A photo whose asset id the
factory was given is blocked for the category given with it.
Everything else is `ALLOWED`, naming every item. It never calls a
photo's read and reaches no network.

Its guard is the test provider's route's rule (ADR-0090): refused
with `CONFIGURATION_ERROR` when the given or the ambient `NODE_ENV`
is `production`, with no override, and unless `VIDEO_PROVIDER` is
`fake`. So it never stands in front of a paid route.

## Decision 5 — One selector, not yet called (C-13, F19, S7)

`contentModeratorFor(env)` in `apps/web/src/lib/generation-start.ts`
returns the test check where its guard accepts and
`UNAVAILABLE_CONTENT_MODERATOR` wherever the guard refuses; any other
failure is thrown, as `testProviderRoute` does. It is the test
check's one builder outside its package. The start does not call it
yet: PT-20b1 makes `moderator` and `photos` required dependencies of
the start, after Q1. Whoever wires a production start (G5) inherits a
refusal per request unless this function changes, and that change
shows in review.

Where the plan and the calls are silent, this ADR records the
builder's choices: `ALLOWED` naming exactly the request's items, rule
5, rule 4's throw, the marker handling, a blocked photo's category per
asset id, positions from 1 and the selector's rethrow. The CTO
confirmed them on 2026-12-10, in `TODO.md`, "The port's choices where
the plan is silent".

## Considered and not done

- **An answer of `ALLOWED` with no list of items.** A split call that
  missed an item could not be told from a full one (S6).
- **A fixed category for a blocked photo.** C-11 names none; the test
  gives one per asset id instead.
- **Photos as bytes in the request.** F5's other option; it reads
  every photo before a check that may not need them.
- **Anything in `startup.ts`, `adapter-choice.ts` or
  `auth-service.ts`.** The check stays outside `WebAdapterChoice`
  (C-14), so the web app still starts and uploads still work.

## Consequences

- The exports `docs/api-changes-pt-20a.md` lists.
- No start, route, page or log changes. Production still has no
  start, and the worker still refuses every production start.

## Tests

`packages/domain/src/content-moderation/verdict.test.ts`: each rule
of Decision 2, the eleven codes in order, rebuilt findings, each
defective request, the unavailable moderator reading nothing and the
photo source's refusal.
`packages/ai-providers/src/content-moderation/fake.test.ts`:
each trigger, no read called, the guard given and ambient and without
`VIDEO_PROVIDER=fake`, and its one builder outside its package.
`apps/web/src/lib/generation-start.test.ts`: the selector in
development with the test provider, in production given and ambient,
with another provider, a failure thrown, and the start built without
it.
