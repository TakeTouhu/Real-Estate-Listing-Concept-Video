import { NextResponse } from "next/server";
import type { UnitPurchaseOutcome } from "@app/domain";
import { AppError } from "@app/shared";
import { getCurrentUser } from "@/lib/auth";
import { logRequestFailure } from "@/lib/failure-log";
import { appErrorToResponse, redirectWithError } from "@/lib/http";
import { pathWithQuery, seeOther } from "@/lib/redirect";
import { isSameOriginPost } from "@/lib/same-origin";
import {
  CANCELLED_SINCE,
  NOT_USABLE,
  failureMessage,
  readUnitPurchaseForm,
  refusalMessage,
} from "@/lib/unit-purchase-form";
import { countUnitPurchase, getUnitPurchaseLogger, getUnitPurchaseService } from "@/lib/unit-purchases";

export const dynamic = "force-dynamic";

/**
 * Approve one additional Unit package, from the confirmation step (ADR-0068).
 * Fields: `quality`, `units`, `priceYenExTax`, `periodEndsAt` and
 * `idempotencyKey`, as the step showed them. Only a holder of `billing.manage`
 * may; the purchase service decides, and audits every refusal of a member.
 * Where this build sells no additional Units, as in production until generation
 * is activated, it refuses every approval of such a holder (ADR-0210).
 * Each approval is counted per account first, so refused ones are bounded too.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ organizationId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginPost(request)) {
    return appErrorToResponse(new AppError("FORBIDDEN", "A purchase must be approved from this site"));
  }
  const current = await getCurrentUser();
  if (!current) return seeOther("/login");
  const { organizationId } = await context.params;
  const unitsPage = `/organizations/${encodeURIComponent(organizationId)}/units`;
  const buyPage = `${unitsPage}/buy`;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    // A body that is not a form is answered as unusable, and not counted.
    return redirectWithError(buyPage, NOT_USABLE);
  }
  const input = readUnitPurchaseForm(organizationId, form);
  if (input === null) return redirectWithError(buyPage, NOT_USABLE);

  // Counted once the session and the form are checked, before the purchase service checks the permission, audits a
  // refusal or buys anything, and never given back (ADR-0173 Decisions 3, 4 and 9).
  const refused = await countUnitPurchase(current.user.id, getUnitPurchaseLogger());
  if (refused !== null) return redirectWithError(buyPage, refused);

  let outcome: UnitPurchaseOutcome;
  try {
    outcome = await getUnitPurchaseService().approve(current.user.id, input);
  } catch (error) {
    logRequestFailure(error, "POST /api/organizations/[organizationId]/unit-purchases");
    if (!(error instanceof AppError)) throw error;
    return redirectWithError(buyPage, failureMessage(error));
  }
  if (outcome.kind === "REFUSED") return redirectWithError(buyPage, refusalMessage(outcome.reason));
  if (outcome.kind === "ALREADY_APPROVED" && outcome.purchase.cancelledAt !== null) {
    return redirectWithError(buyPage, CANCELLED_SINCE);
  }

  // A replay of the same approval lands where the approval did: it bought once.
  return seeOther(pathWithQuery(unitsPage, { purchased: "1" }));
}
