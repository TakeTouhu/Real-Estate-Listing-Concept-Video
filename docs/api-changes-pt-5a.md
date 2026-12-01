# API Changes — PT-5a

The Units page shows the organization's storage usage of its plan's
cap to an `OWNER`, `ADMIN` or `BILLING` member, by role (ADR-0204). No
migration, no new route, no permission change. The repository keeps
no OpenAPI file; this summary is the API change record.

## What a member sees

- **`/organizations/{organizationId}/units`.** For an `OWNER`, `ADMIN`
  or `BILLING` member of an organization with a plan, a card after the
  plan's cards reads, for example, "Storage: 41.2 GB of 50 GB used
  (82%)". GB is 10^9 bytes (Q14); usage is cut to one decimal and the
  percentage floored, so neither reaches the cap's number or 100%
  before usage reaches the cap. A plan that has not started yet
  shows its figure too (Q1).
- A `MANAGER`, `CREATOR` or `VIEWER` sees no figure, even one granted
  `billing.view` (CTO call C15). An organization with no plan shows
  none. A non-member is refused the page as before.
- Viewing writes nothing and audits nothing (Q13).

## Domain

- `StorageStandingService` is new, in the storage-quota module, with
  `StorageStandingDeps { identity, subscriptions, usage }`.
- `standing(actorUserId, organizationId)` answers
  `StorageStandingView`:
  - `{ kind: "HIDDEN" }` for a member whose role does not see the
    figure, reading nothing more;
  - `{ kind: "NO_PLAN" }` with no subscription row, reading no usage;
  - `{ kind: "STANDING", standing, usedBytes, capBytes }` otherwise.

  It throws `FORBIDDEN` for a user who is not a member.
- `maySeeStorageFigure(role)` is true for `OWNER`, `ADMIN` and
  `BILLING`.

## Web

- `getStorageStandingService()` in `apps/web/src/lib/units.ts` builds
  the service with `createSubscriptionRepository(prisma)` and
  `createStorageUsageReader(prisma)`, outside any transaction.
- `formatStorageFigure(usedBytes, capBytes)` in
  `apps/web/src/lib/units-view.ts` writes the figure.
- The Units page asks for the figure after the overview, in the same
  refusal handling: a `FORBIDDEN` from either shows the page's
  refusal, and any other failure is not passed off as one.
- For a member who sees the figure, each render reads the membership,
  its grants, its groups' permissions and the subscription twice, once
  per service, and the usage statement once.

## Audit

None. Showing the figure is not audited (Q13).

## Tests

- `packages/domain/src/storage-quota/standing-service.test.ts`: each
  role; `billing.view` or `unit.view` granted to another role gives no
  figure and reads no usage; a non-member, and a member of another
  organization, are refused; `NO_PLAN` reads no usage; a plan not yet
  started; each plan's cap; the levels at 99.99%, 100% and past it;
  nothing audited.
- `apps/web/src/lib/units-view.test.ts`: the text at the boundaries of
  0.1 GB, 1%, 80%, 100% and past the cap, and each plan's cap.
- `.../units/units-page.test.tsx`: the card for each of the three
  roles, none for a `MANAGER`, a `CREATOR` (granted `billing.view` or
  not), a `VIEWER` granted `unit.view`, a refused member or the
  `OWNER` of another organization, a plan not yet started, no plan,
  usage past the cap, and a failed usage read surfacing as a failure.
- `tests/e2e/sign-up-and-upload.spec.ts`: no figure before the plan,
  then "Storage: 0.0 GB of 200 GB used (0%)" once the Premium plan is
  given. The plan's "non-zero figure after the upload" is not
  asserted: the spec's three photos come to well under 0.1 GB, so the
  figure still reads 0.0 GB and 0%. Seeding usage in the browser test
  is PT-5c's helper.
- No database test runs `StorageStandingService` with the Prisma
  subscription repository and usage reader together; each is tested
  on its own (the usage reader in `storage-usage.db.test.ts`), and the
  e2e spec covers the wiring at zero usage. A non-zero figure through
  the real reader is left to PT-5c's seeding helper.
