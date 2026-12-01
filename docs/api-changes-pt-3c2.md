# API Changes — PT-3c2

A Property's deletion writes its status, its photos' deletion requests
and its `property.deleted` audit entry in one transaction (ADR-0202
Decision 5). An integrity fix, not a product change: no route, field,
answer, permission or audit entry changes. No migration. The
repository keeps no OpenAPI file; this summary is the API change
record.

## What a member sees

The same as in PT-3c (`docs/api-changes-pt-3c.md`):
`POST /api/properties/{propertyId}/delete` answers `/?deleted=property`
once, and a second deletion `/?error=Property+not+found` with no second
audit entry. A failure in any of the three writes now writes none of
them, so the member's retry finishes the deletion; before, a failure
after the status left the rest undone and a retry answered not found.

The Property's confirm copy now says its videos will not count toward
"the organization's storage", instead of "its storage", naming the
organization's storage as the photo's notice means it.

## Domain and data access

- `PropertyRepository.markDeleted` is replaced by
  `markDeletedWithPhotos(organizationId, id, requestedAt, audit)`.
  PostgreSQL runs one READ COMMITTED transaction:
  1. one conditional `UPDATE` of the Property's photos not yet asked
     to be deleted (`deletionRequestedAt` null, status neither
     `DELETED` nor `DELETION_PENDING`) to `DELETION_PENDING` at
     `requestedAt`, writing only those two columns (and `updatedAt`);
  2. the Property's status to `DELETED` (and its `updatedAt`), only
     while it is in the organization and not deleted; when nothing
     matches, the transaction is rolled back and the method answers
     `false`;
  3. the audit row.
- `PropertyService.remove` makes that one call and no longer needs the
  photo repository, so `PropertyServiceDeps.assets` is removed.
- The in-memory twin takes the photo repository as a third
  constructor argument and, when the audit entry cannot be appended,
  puts back the Property and only the photo rows it changed.

## Locks

- **Order.** Photos, then the Property, as the paid-submission gate
  locks an asset and then its Property (ADR-0096).
- **No organization row lock.** The audit row's foreign key takes
  `FOR KEY SHARE`, which the storage admission's `FOR NO KEY UPDATE`
  (ADR-0200, ADR-0201) does not block.
- **A completion meanwhile.** A photo a completion holds is waited for,
  then marked only if still not asked; a completion waiting on a marked
  photo loses its race, as before.
- **ADR-0096's premise.** ADR-0096's lock order reasons that "the
  Property deletion is one statement". Since PT-3c2 it is one
  transaction that locks photos, then the Property, then inserts its
  audit row. That premise no longer holds, but its rule does: the
  deletion waits for no cost-admission lock, reservation or attempt,
  and it locks a photo before the Property, as the gate's statement
  does, so it holds only photo rows while it waits for the Property
  and no cycle forms.

## Tests

- `packages/domain/src/property/property.test.ts`: every status, one
  audit entry, a second deletion; a failed audit entry writes nothing
  and a retry succeeds; its rollback keeps another Property's photo
  asked to be deleted meanwhile.
- `tests/integration/property-writes.db.test.ts`, on PostgreSQL: the
  one-transaction write, a rollback on an audit row PostgreSQL refuses,
  the photos' write taken back for a deleted Property, and a deletion
  that waits for the gate's locks or a completion's, then completes.
- `apps/web/src/app/properties/[propertyId]/property-page.test.tsx`:
  the confirm copy.
- `tests/api/storage-routes.test.ts`: a `PUT` to a deleted Property's
  unmarked photo is still refused, the photo now left unmarked as one
  linked while the deletion saved.
