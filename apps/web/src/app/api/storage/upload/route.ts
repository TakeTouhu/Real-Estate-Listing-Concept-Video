import { NextResponse } from "next/server";
import type { UploadReceipt } from "@app/domain";
import { verifyStorageToken } from "@app/storage";
import { getServerEnv } from "@/lib/env";
import { appErrorToResponse } from "@/lib/http";
import { getPropertyServices } from "@/lib/property";

export const dynamic = "force-dynamic";

/** Hard cap on a single request body, independent of domain limits; a row with no declared size keeps it. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** An expired or forged link's answer, given too where no photo waits, so that refusal reveals nothing. */
const expired = (): NextResponse =>
  NextResponse.json(
    { error: { code: "UNAUTHENTICATED", message: "Invalid or expired upload token" } },
    { status: 401 },
  );

/**
 * Signed upload endpoint. Authorization comes solely from the short-lived,
 * single-purpose token, which binds the request to one storage key. No session
 * is required, and no key can be supplied by the caller directly. One link, one
 * write (ADR-0197): only a photo waiting for its bytes takes them, never more
 * than its declared size, and never over an object already stored.
 */
export async function PUT(request: Request): Promise<NextResponse> {
  const token = new URL(request.url).searchParams.get("token");
  if (!token) {
    return NextResponse.json({ error: { code: "UNAUTHENTICATED" } }, { status: 401 });
  }
  const verified = verifyStorageToken(token, getServerEnv().STORAGE_SIGNING_SECRET, "upload");
  if (!verified) return expired();

  const body = new Uint8Array(await request.arrayBuffer());
  if (body.byteLength === 0) {
    return NextResponse.json({ error: { code: "VALIDATION_FAILED" } }, { status: 422 });
  }
  if (body.byteLength > MAX_BODY_BYTES) {
    return NextResponse.json({ error: { code: "VALIDATION_FAILED" } }, { status: 413 });
  }

  let receipt: UploadReceipt;
  try {
    receipt = await getPropertyServices().assets.receiveUpload(verified.key, body);
  } catch (error) {
    // A database or storage failure is logged with a request id, as the other upload routes do (ADR-0177).
    return appErrorToResponse(error, "PUT /api/storage/upload");
  }
  switch (receipt.kind) {
    case "NOT_WAITING":
      return expired();
    case "LARGER_THAN_DECLARED":
      return NextResponse.json({ error: { code: "VALIDATION_FAILED" } }, { status: 413 });
    case "ALREADY_STORED":
      return NextResponse.json({ error: { code: "VALIDATION_FAILED" } }, { status: 409 });
    case "STORED":
      return NextResponse.json({ ok: true, bytes: body.byteLength });
  }
}
