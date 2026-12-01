import { redirect } from "next/navigation";
import { DEFAULT_UPLOAD_LIMITS, type MediaAsset } from "@app/domain";
import { getCurrentUser } from "@/lib/auth";
import { logRequestFailure } from "@/lib/failure-log";
import { getIdentityServices } from "@/lib/identity";
import { getPropertyServices } from "@/lib/property";
import { ASSIGNMENT_ERRORS, ASSIGNMENT_NOTICES, assignmentError, assignmentNotice } from "@/lib/property-assignment";
import { DELETION_ERRORS, DELETION_NOTICES, deletionError, deletionNotice } from "@/lib/property-deletion";
import { getStorageStandingService } from "@/lib/units";
import { StorageNotice } from "../../storage-notice";
import { AssignmentSection } from "./assignment-section";
import { DeletePhoto, DeleteProperty } from "./delete-forms";
import { UploadPanel } from "./upload-panel";

export const dynamic = "force-dynamic";

function statusClass(status: MediaAsset["status"]): string {
  if (status === "READY") return "status-ok";
  if (status === "QUARANTINED" || status === "REJECTED" || status === "FAILED") return "status-bad";
  return "muted";
}

type Query = { notice?: string | string[]; error?: string | string[] };

/**
 * A Property's photos and links to its reviews and videos. An `OWNER` or
 * `ADMIN` also sees its responsible user and group and changes them (AT-10a,
 * ADR-0144); the route answers with a code this page turns into a fixed
 * sentence. A member who may delete photos, or the Property, sees a delete
 * control for each photo in any status, or for the Property (PT-3c, ADR-0202).
 * Above the upload panel, the organization's storage notice; the panel is
 * blocked with no plan or at 100% (PT-5c, ADR-0204 Decision 5).
 */
export default async function PropertyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ propertyId: string }>;
  searchParams?: Promise<Query>;
}) {
  const current = await getCurrentUser();
  if (!current) redirect("/login");
  const { propertyId } = await params;
  const query = (await searchParams) ?? {};
  const assignmentShown = assignmentNotice(query.notice);
  const deletionShown = deletionNotice(query.notice);
  const notice = assignmentShown
    ? ASSIGNMENT_NOTICES[assignmentShown]
    : deletionShown
      ? DELETION_NOTICES[deletionShown]
      : null;
  const assignmentFailure = assignmentError(query.error);
  const deletionFailure = deletionError(query.error);
  const failure = assignmentFailure
    ? ASSIGNMENT_ERRORS[assignmentFailure]
    : deletionFailure
      ? DELETION_ERRORS[deletionFailure]
      : null;

  // Resolve the property within one of the user's organizations.
  const organizations = await getIdentityServices().organizations.listForUser(current.user.id);
  const services = getPropertyServices();

  for (const { organization, permissions } of organizations) {
    let property;
    try {
      property = await services.properties.get(current.user.id, organization.id, propertyId);
    } catch (error) {
      logRequestFailure(error, "GET /properties/[propertyId]");
      continue;
    }
    // A photo asked to be deleted is gone for the member (PT-3c), and counts toward nothing (ADR-0198).
    const assets = (await services.assets.list(current.user.id, organization.id, propertyId)).filter(
      ({ status }) => status !== "DELETION_PENDING" && status !== "DELETED",
    );
    const deletesPhotos = permissions.includes("asset.delete");
    const used = assets.filter((a) => services.assets.countsTowardLimit(a)).length;
    const remaining = Math.max(DEFAULT_UPLOAD_LIMITS.maxAssetsPerProperty - used, 0);
    const choices = await services.properties.assignmentChoices(current.user.id, organization.id, propertyId);
    // Asked once the Property is reached, so `asset.upload` here is the upload's own check (PT-5c).
    const storage = await getStorageStandingService().notice(current.user.id, organization.id);

    return (
      <section>
        <p className="muted">
          <a href="/">← Organizations</a>
        </p>
        <h1>{property.name}</h1>
        <p className="muted">
          {organization.name} · {property.propertyType}
          {property.addressMasked ? ` · ${property.addressMasked}` : ""}
        </p>
        {notice ? (
          <p className="status-ok" role="status">
            {notice}
          </p>
        ) : null}
        {failure ? (
          <p className="status-bad" role="alert">
            {failure}
          </p>
        ) : null}
        {property.description ? <p>{property.description}</p> : null}
        <p>
          <a href={`/properties/${property.id}/review`}>Review photo analyses →</a>
        </p>
        <p>
          <a href={`/properties/${property.id}/video-projects`}>Videos →</a>
        </p>

        {choices ? (
          <AssignmentSection organizationId={organization.id} propertyId={property.id} choices={choices} />
        ) : null}

        <StorageNotice notice={storage.notice} />
        <UploadPanel
          organizationId={organization.id}
          propertyId={property.id}
          remainingSlots={remaining}
          blocked={storage.uploadBlocked}
        />

        <div className="card">
          <h2>
            Photos <span className="muted">({used}/{DEFAULT_UPLOAD_LIMITS.maxAssetsPerProperty})</span>
          </h2>
          {assets.length === 0 ? (
            <p className="muted">No photos uploaded yet.</p>
          ) : (
            <ul>
              {assets.map((asset) => (
                <li key={asset.id}>
                  {asset.originalFilename} — <span className={statusClass(asset.status)}>{asset.status}</span>
                  {asset.width && asset.height ? (
                    <span className="muted">
                      {" "}
                      · {asset.width}×{asset.height}
                    </span>
                  ) : null}
                  {asset.failureReason ? (
                    <span className="status-bad"> · {asset.failureReason}</span>
                  ) : null}
                  {deletesPhotos ? (
                    <DeletePhoto organizationId={organization.id} propertyId={property.id} asset={asset} />
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className="muted">
            Previews and downloads use short-lived signed links; photos are private and are never
            served from a public URL.
          </p>
        </div>

        {permissions.includes("property.delete") ? (
          <DeleteProperty organizationId={organization.id} property={property} />
        ) : null}
      </section>
    );
  }

  // Not found in any organization the user belongs to.
  redirect("/?error=Property%20not%20found");
}
