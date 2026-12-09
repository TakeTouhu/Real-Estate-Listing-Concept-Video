import { NextResponse } from "next/server";
import { AppError } from "@app/shared";
import { getCurrentUser } from "@/lib/auth";
import { appErrorToResponse } from "@/lib/http";
import { getIdentityServices } from "@/lib/identity";
import { getRateLimiter, limitJsonRequest } from "@/lib/rate-limit";
import { isSameOriginPost } from "@/lib/same-origin";
import { getStoryboardService, toStoryboardReadDto } from "@/lib/storyboard";
import { readJsonBody, requireOrganizationIdFromQuery, requiredPositiveInteger } from "@/lib/request";

export const dynamic = "force-dynamic";

/**
 * Read a project's storyboard: the project, its scenes, and whether the
 * storyboard still matches the approved photos it was composed from.
 *
 * A member holding `video.view` may read. A project that has never been composed
 * returns no scenes and `fresh: false` — existing semantics, with no status
 * invented for the case.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  const current = await getCurrentUser();
  if (!current) return appErrorToResponse(new AppError("UNAUTHENTICATED", "Sign in required"));
  const { projectId } = await context.params;

  try {
    const organizationId = requireOrganizationIdFromQuery(request);
    const view = await getStoryboardService().getStoryboard(
      current.user.id,
      organizationId,
      projectId,
    );
    return NextResponse.json(toStoryboardReadDto(view));
  } catch (error) {
    return appErrorToResponse(error, "GET /api/video-projects/[projectId]/storyboard");
  }
}

/**
 * Compose the storyboard from the property's approved analyses.
 *
 * Thin adapter. The route checks only that the bounds are positive whole
 * numbers; whether the requested total is achievable within them, which photos
 * are eligible, how scenes are ordered, and whether the prompt passes moderation
 * are all decided by StoryboardService and the Phase 3C primitives behind it.
 *
 * The bounds are temporary orchestration inputs, **not** provider capabilities:
 * Phase 4 must validate against the configured provider before any provider
 * call (`docs/decisions/TODO.md`).
 *
 * Each request is counted per signed-in account after the origin, the sign-in
 * and the body are checked, before the service is called (ADR-0233).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
): Promise<NextResponse> {
  if (!isSameOriginPost(request, "POST /api/video-projects/[projectId]/storyboard")) {
    return appErrorToResponse(new AppError("FORBIDDEN", "A storyboard must be composed from this site"));
  }
  const current = await getCurrentUser();
  if (!current) return appErrorToResponse(new AppError("UNAUTHENTICATED", "Sign in required"));
  const { projectId } = await context.params;

  try {
    const { organizationId, body } = await readJsonBody(request);
    const bounds = {
      minSeconds: requiredPositiveInteger(body, "minSceneSeconds"),
      maxSeconds: requiredPositiveInteger(body, "maxSceneSeconds"),
    };
    // Counted before the project is looked up or its permission checked, failures included, and never given back,
    // on a policy of its own (ADR-0233 Decisions 2 and 3).
    const now = getIdentityServices().deps.clock.now();
    await limitJsonRequest(getRateLimiter, "STORYBOARD_COMPOSE", current.user.id, now);
    const composed = await getStoryboardService().compose(current.user.id, organizationId, projectId, bounds);
    return NextResponse.json(toStoryboardReadDto({ ...composed, fresh: true }));
  } catch (error) {
    return appErrorToResponse(error, "POST /api/video-projects/[projectId]/storyboard");
  }
}
