import type { MediaAsset, Property } from "@app/domain";

/**
 * The closed forms that delete one photo, in any status, or the Property
 * (PT-3c, ADR-0202, CTO call C18): opening one is the confirm step, and its
 * button posts. Shown only to a member who holds `asset.delete` or
 * `property.delete`; the route still decides.
 */
export function DeletePhoto({
  organizationId,
  propertyId,
  asset,
}: {
  organizationId: string;
  propertyId: string;
  asset: MediaAsset;
}) {
  const effects = `delete-${asset.id}-effects`;
  return (
    <details>
      <summary aria-label={`Delete ${asset.originalFilename}…`}>Delete…</summary>
      <form method="post" action={`/api/assets/${encodeURIComponent(asset.id)}/delete`}>
        <input type="hidden" name="organizationId" value={organizationId} />
        <input type="hidden" name="propertyId" value={propertyId} />
        <p className="muted" id={effects}>
          {asset.originalFilename} will be deleted for everyone in the organization and will no longer count toward
          its storage. It cannot be restored.
        </p>
        <button type="submit" aria-label={`Delete photo ${asset.originalFilename}`} aria-describedby={effects}>
          Delete photo
        </button>
      </form>
    </details>
  );
}

export function DeleteProperty({ organizationId, property }: { organizationId: string; property: Property }) {
  return (
    <div className="card">
      <h2>Delete this Property</h2>
      <details>
        <summary>Delete Property…</summary>
        <form method="post" action={`/api/properties/${encodeURIComponent(property.id)}/delete`}>
          <input type="hidden" name="organizationId" value={organizationId} />
          <p className="muted" id="delete-property-effects">
            {property.name} will be deleted with its photos, for everyone in the organization. Neither it nor its
            videos will count toward the organization&apos;s storage. Videos not finished yet are stopped and their
            Units returned. It cannot be restored.
          </p>
          <button type="submit" aria-describedby="delete-property-effects">
            Delete {property.name}
          </button>
        </form>
      </details>
    </div>
  );
}
