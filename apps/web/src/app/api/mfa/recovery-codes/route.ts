import { NextResponse } from "next/server";
import { getIdentityServices } from "@/lib/identity";
import { mfaRoute } from "@/lib/mfa";
import { getRateLimiter, limitJsonRequest } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/**
 * Replace the recovery codes. The new ones are shown only in this response. Each request is counted per signed-in
 * account after the origin and the sign-in are checked, before the codes are replaced (ADR-0233).
 */
export async function POST(request: Request): Promise<NextResponse> {
  return mfaRoute(request, "POST /api/mfa/recovery-codes", async ({ user, session }, mfa) => {
    await limitJsonRequest(getRateLimiter, "MFA_RECOVERY_CODES", user.id, getIdentityServices().deps.clock.now());
    return NextResponse.json({ recoveryCodes: await mfa.regenerateRecoveryCodes(session) });
  });
}
