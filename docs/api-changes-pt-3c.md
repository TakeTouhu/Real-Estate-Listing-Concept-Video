# API Changes — PT-3c

A member deletes a photo or a Property from the Property page
(ADR-0202). Production readiness, part 2, a launch-gate milestone. No
migration, no setting, no domain change. The repository keeps no
OpenAPI file; this summary is the API change record.

## New routes

Both are form posts from the Property page, as a group's deletion is.

| | Photo | Property |
| --- | --- | --- |
| Route | `POST /api/assets/{assetId}/delete` | `POST /api/properties/{propertyId}/delete` |
| Fields | `organizationId`, `propertyId` | `organizationId` |
| Service | `AssetService.requestDeletion` | `PropertyService.remove` |
| Permission | `asset.delete` | `property.delete` |
| Audit | `asset.deletion_requested` | `property.deleted` |

- **Origin.** The origin check runs first (ADR-0174); a post from no
  origin or another site answers `403` `FORBIDDEN` and reads nothing.
- **Session.** A signed-out visitor is sent (`303`) to `/login`.
- **Rate limit.** None, as for a group's deletion (CTO call C19).
- **Reach.** Property-rooted (ADR-0052 Decision 10): `OWNER` and
  `ADMIN` the organization, a `MANAGER` its groups' Properties, a
  `CREATOR` those it is responsible for. `VIEWER` and `BILLING` hold
  neither permission by template; a grant can give them one.
- **Ids.** An id over 64 characters is answered as gone before any
  service is asked.

## Answers (all `303`, a path on this site)

Photo, landing on `/properties/{propertyId}` (`propertyId` from the
form; when it is missing or too long, `/` for a deletion and
`/?error=Property+not+found` for an error):

- `?notice=photo-deleted`: the photo is `DELETION_PENDING`, in any
  status it was in (CTO call C18). Asking again answers the same and is
  audited again.
- `?error=photo-gone`: missing, out of reach or another
  organization's. Nothing is written.
- `?error=may-not-delete-photo`: no `asset.delete`, or no membership
  in the named organization.
- `?error=delete-photo-failed`: anything else, logged by its error
  code alone.

Property:

- `/?deleted=property`: the Property is `DELETED`, its photos
  `DELETION_PENDING`, audited once. Its waiting videos end and return
  their Units through ADR-0099 to ADR-0103.
- `/?error=Property+not+found`: already deleted, missing, out of reach
  or another organization's, as the Property page answers it; no audit
  entry. A second submission of the same form lands here too.
- `/properties/{propertyId}?error=may-not-delete-property`: no
  `property.delete`, or no membership in the named organization.
- `/properties/{propertyId}?error=delete-property-failed`: anything
  else, logged by its error code alone.

## Pages

- **Property page.** A closed "Delete…" form per photo and a "Delete
  Property…" form, each shown only with its permission; a photo asked
  to be deleted is no longer listed. It says what each code above
  names.
- **Dashboard.** `?deleted=property` shows "The Property was deleted."

## Unchanged

The usage read, which already leaves deleted content out (ADR-0198);
every other route; the upload panel; the `STORAGE_FULL` message.
`POST /api/video-projects/{id}/download` still signs a link to a
deleted Property's delivered video, as before (ADR-0202, Departure 2).

## Tests

- `tests/api/property-deletion-routes.test.ts`: each role and scope,
  every status, a second deletion, tenant isolation, the origin, a
  signed-out visitor, the failure log and the usage drop.
- `apps/web/src/app/properties/[propertyId]/property-page.test.tsx`:
  the controls by permission and the codes' sentences.
- `tests/integration/job-launch.db.test.ts`, on PostgreSQL: a waiting
  video's Unit returned exactly once after the Property's deletion.
- `tests/e2e/delete-a-photo-and-a-property.spec.ts`: a photo deleted
  after its confirm step, the count drops, then the Property.
- The three route-coverage tripwires count two more route files (the
  origin check's 46 to 48 handlers).
