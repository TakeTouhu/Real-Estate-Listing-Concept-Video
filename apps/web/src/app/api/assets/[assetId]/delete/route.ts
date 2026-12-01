import { NextResponse } from "next/server";
import { AppError } from "@app/shared";
import { getCurrentUser } from "@/lib/auth";
import { appErrorToResponse, formOf, formString } from "@/lib/http";
import { deletePhoto, deletionLanding } from "@/lib/property-deletion";
import { seeOther } from "@/lib/redirect";
import { isSameOriginPost } from "@/lib/same-origin";

export const dynamic = "force-dynamic";

/**
 * Delete a photo, in any status, from the Property page (PT-3c, ADR-0202).
 * Fields: `organizationId`, and `propertyId`, the page to land on. The asset
 * service decides (`asset.delete`, then the photo's Property's reach) and
 * audits it as `asset.deletion_requested`; asking again answers the same. No
 * rate limit, as for a group's deletion (CTO call C19). The answer is the
 * Property page with a fixed notice or error.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ assetId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginPost(request, "POST /api/assets/[assetId]/delete")) {
    return appErrorToResponse(new AppError("FORBIDDEN", "A photo must be deleted from this site"));
  }
  const current = await getCurrentUser();
  if (!current) return seeOther("/login");
  const { assetId } = await context.params;
  const form = await formOf(request);
  const outcome = await deletePhoto(current.user.id, formString(form, "organizationId"), assetId);
  return seeOther(deletionLanding(formString(form, "propertyId"), outcome));
}
