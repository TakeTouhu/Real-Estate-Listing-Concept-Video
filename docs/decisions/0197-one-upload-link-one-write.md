# ADR-0197 — One upload link, one write

Status: Accepted (PT-2c2, 2026-12-01). A milestone of production
readiness, part 2, approved by the product owner on 2026-11-26
(`docs/production-readiness-part2-gap-analysis.md`). PT-2c of the
launch-gate milestones PT-1 to PT-5, built in two PRs: PT-2c1 (the
storage port's create-only write, #245, no ADR) and PT-2c2 (the route,
this ADR). No migration.

## Context

The CTO's review of the PT-1 to PT-5 plan confirmed that one upload
link could be `PUT` many times (critique T1, K1, R10; `TODO.md`, "Open
in RD-8"). `PUT /api/storage/upload` checked the token, an empty body
and a 32 MiB cap, then called `putObject`. It read no row. So within
the link's 600 s:

- a second `PUT` could replace the bytes a completion had read;
- a `PUT` after a refusal could store the original that PT-2b had just
  deleted (ADR-0196, "Not decided here");
- a photo declared at 1 byte could store 32 MiB and never be completed,
  counted by its declared size for as long as it waits.

The CTO's decision 1 ("One link, one write") sets rules (a) to (e).
This ADR records how they are built, and CTO call C6.

## Decision 1 — Only a waiting photo takes bytes (rule (a))

`AssetService.receiveUpload(key, body)` writes only when all hold:

- the organization in the key has a `media_assets` row whose
  `storageKey` is the key (the key is unique; the new
  `MediaAssetRepository.findByStorageKey` looks it up within that
  organization);
- its status is `PENDING_UPLOAD` and `deletionRequestedAt` is NULL;
- its Property is not `DELETED`. This is read from the Property itself,
  so a deletion loop that stopped before marking the photo still
  refuses.

Any other case is answered exactly as an expired link: `401`, the same
body. The route keeps its order: the token, then the body, empty
(`422`) or over 32 MiB (`413`), then the row. The first two answers
are the same for every valid token, so no refusal tells a row's state
(`200`, `409` and a declared-size `413` do tell that the photo waits).
Reading "any other case" as coming after these two checks is the
CTO's reading of decision 1(a), confirmed when this ADR was merged.

A failure to read the row or to store the bytes answers the error
envelope's `500`, "Unexpected error", with a request id, logged by the
route as the retry route logs it (ADR-0177). Before, it was the
framework's own `500`.

The verified token stays the only authority, as the `PUT` carries no
session. The refusal is not audited: CTO call C5 names the refusals
that are, and the link and the completion are audited as before.

## Decision 2 — No more than declared (rule (b)); CTO call C6

A body larger than the row's `declaredSizeBytes` (ADR-0195) gets the
existing `413`, `{ "error": { "code": "VALIDATION_FAILED" } }`, and
nothing is stored. A body of exactly that size is stored. A row with
no declared size, from a build before PT-2a, keeps the 32 MiB cap.

C6, "a file larger than declared", is refused at the `PUT` here. Its
backstop, rejecting such a file at completion, is PT-3b's (plan,
section 5).

## Decision 3 — Create-only (rule (c))

The write is PT-2c1's `putObjectIfAbsent`. An object already stored at
the key is kept unchanged, and the `PUT` answers `409`,
`{ "error": { "code": "VALIDATION_FAILED" } }`. Of two `PUT`s racing on
one link, exactly one stores (on Cloud Storage by Google's documents,
checked at PT-11). So the bytes a completion reads are the bytes that
stay.

A Cloud Storage `412` for another cause (ADR-0160) is also read as an
object already there: the `PUT` answers `409` and stores nothing, and
the completion then finds no original. That fails closed (`TODO.md`,
"Open in PT-2c1").

## Decision 4 — A retried link can write (rule (d))

`retryUpload` deletes any stored `original.bin` after its CAS and
before it signs the new link, for a `PENDING_UPLOAD` and a `FAILED`
photo alike. A retry that loses its CAS deletes nothing. A deleted key
with nothing stored is not an error on any store.

- **A delete that fails fails the retry**, and no link is signed. The
  row is already `PENDING_UPLOAD`, so a later retry is allowed. The
  error reaches the route as any storage error does, logged by the
  route: on Cloud Storage `500`, "Unexpected error"; the development
  shared-folder store answers `500` with its own internal-error
  message. A new message would be new copy, and the panel already
  offers Retry (decided here; the plan is silent).
- **A completion that wins the race with the delete** counts an
  original that is gone. That is an over-count, the safe side (the
  CTO's decision 1(d)).
- **The same race can also leave a different original** under a
  `READY` row (inferred). The completion reads one original; the retry
  then wins its CAS, deletes it and signs; the new link stores another
  while the row still waits; the completion's CAS then wins. The row
  is processed from the first original and counts its size, while
  `original.bin` holds the second, no larger than the declared size.
  It needs the customer's own retry and completion at once. It goes to
  the same reconciliation as Decision 6 (`TODO.md`, "Open in PT-2c2").
- **The link signed before the retry** stays valid until it expires,
  for the same key. Whichever write lands first after the retry's
  delete is kept; the other answers `409` while the photo still waits,
  and `401`, as an expired link, once it no longer does. So the earlier
  link can write again after a retry, even if it wrote before it. Every
  write is still no larger than the declared size (inferred from
  Decisions 1 to 3).

## Decision 5 — What the customer sees

The upload panel's copy is unchanged. It sends each link once. A `PUT`
answered `409`, `401` or `413` shows "Upload failed with status N" and
offers Retry, which asks for a new link for the same photo
(`upload-panel.tsx`; a panel test covers `409`). For a photo that no
longer waits, that retry is refused with the existing messages ("Only
pending or failed uploads can be retried", or not found).

## Decision 6 — The residue (rule (e))

The checks read the row, then write; they are not a lock. One case is
left:

- A `PUT` that passed Decision 1 while the row waited can land after a
  completion refused the photo and PT-2b deleted its original. That
  re-creates one object, no larger than the declared size, under a
  `REJECTED` or `QUARANTINED` row that counts nothing.
- It needs the `PUT`'s gap between check and write to span a whole
  completion (inferred).
- The row names the object (`storageKey`), so it can be found. A TODO
  item gives it to the data-lifecycle reconciliation, beside PT-2b's
  leftover.

The same gap can also store an original under a photo whose deletion
was requested meanwhile (inferred). Deleted content keeps its files
today, so that original goes with the photo's other files when
physical deletion is built (the same TODO item).

## Not decided here

- **Owner calls 1 and 2.** Nothing here depends on either answer.
- **C6's completion backstop** (Decision 2), PT-3b's.
- **A time limit on the retry's delete.** The adapter gives a delete
  none (ADR-0156 Decision 3); a deadline goes to the owner (`TODO.md`,
  "Decide how long a put, a delete...").

## Risks

- **Rolling the app back past PT-2c2** reopens every case in Context.
  PT-10's release procedure and G2's rollout must name it as "do not
  roll back past" (`TODO.md`, "Name the releases production must not
  roll back past"). PT-2c1 alone changes no behaviour.
- **The create-only write depends on Cloud Storage honouring
  `ifGenerationMatch=0` on a media upload.** The emulator may not check
  it. PT-11 checks that the real bucket refuses a second `PUT` with
  `412` (inferred).
- **The web identity deletes on each retry** as well as on each
  refusal (ADR-0196). PT-10's least-privilege accounts must grant
  `storage.objects.delete`; without it every retry fails.

## Consequences

- `PUT /api/storage/upload` calls `AssetService.receiveUpload` and no
  longer `ObjectStorage.putObject`; its unexpected failures answer the
  error envelope's `500` with a request id.
- `MediaAssetRepository` gains `findByStorageKey(organizationId, key)`,
  in Prisma and in memory.
- Tests: `tests/api/storage-routes.test.ts` (each refusal leaves the
  stored object as it was), `property.test.ts` (the retry's delete,
  deletion intent alone, a row with no declared size),
  the panel test, and a database test of the lookup.
