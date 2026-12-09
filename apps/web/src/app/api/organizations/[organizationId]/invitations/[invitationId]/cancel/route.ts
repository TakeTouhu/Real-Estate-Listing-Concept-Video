import { NextResponse } from "next/server";
import { AppError } from "@app/shared";
import { getCurrentUser } from "@/lib/auth";
import { appErrorToResponse } from "@/lib/http";
import { cancelMemberInvitation, countInvitationCancel, membersPage } from "@/lib/members";
import { seeOther } from "@/lib/redirect";
import { isSameOriginPost } from "@/lib/same-origin";

export const dynamic = "force-dynamic";

/**
 * Cancel a pending invitation, from the members page (ADR-0136). The
 * membership service decides (`member.manage`, the ceiling of the invited
 * role, an invitation of this organization still pending) and audits it
 * (ADR-0135). The answer is the members page with a fixed notice or error.
 * Each cancellation is counted per cancelling account (ADR-0233); a refused
 * one answers `cancel-limited` with its wait, and a limiter that cannot
 * answer, `cancel-failed`.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ organizationId: string; invitationId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginPost(request)) {
    return appErrorToResponse(new AppError("FORBIDDEN", "An invitation must be cancelled from this site"));
  }
  const current = await getCurrentUser();
  if (!current) return seeOther("/login");
  const { organizationId, invitationId } = await context.params;
  // Counted by the account once the session is checked, before the membership service, failures included, and never
  // given back, on a policy of its own: cancelling spends no sending (ADR-0233 Decisions 2, 3 and 6).
  const outcome =
    (await countInvitationCancel(current.user.id)) ??
    (await cancelMemberInvitation(current.user.id, organizationId, invitationId));
  return seeOther(membersPage(organizationId, outcome));
}
