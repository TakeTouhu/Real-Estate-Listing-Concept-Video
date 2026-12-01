import { NextResponse } from "next/server";
import { AppError } from "@app/shared";
import { getCurrentUser } from "@/lib/auth";
import { appErrorToResponse, formOf, formString } from "@/lib/http";
import { deleteProperty, deletionLanding } from "@/lib/property-deletion";
import { seeOther } from "@/lib/redirect";
import { isSameOriginPost } from "@/lib/same-origin";

export const dynamic = "force-dynamic";

/**
 * Delete a Property, with its photos, from the Property page (PT-3c,
 * ADR-0202). Field: `organizationId`. The Property service decides
 * (`property.delete`, then reach) and audits it once as `property.deleted`;
 * its waiting videos end and return their Units as ADR-0099 to ADR-0103 say.
 * No rate limit, as for a group's deletion (CTO call C19). The answer is the
 * dashboard once it is deleted or gone, else the Property page with an error.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ propertyId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginPost(request, "POST /api/properties/[propertyId]/delete")) {
    return appErrorToResponse(new AppError("FORBIDDEN", "A Property must be deleted from this site"));
  }
  const current = await getCurrentUser();
  if (!current) return seeOther("/login");
  const { propertyId } = await context.params;
  const form = await formOf(request);
  const outcome = await deleteProperty(current.user.id, formString(form, "organizationId"), propertyId);
  return seeOther(deletionLanding(propertyId, outcome));
}
