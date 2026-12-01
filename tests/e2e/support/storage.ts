import { randomBytes } from "node:crypto";
import type { Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { e2eDatabaseUrl } from "./environment";

/** The most one byte-fact column holds: an `Int` (migration 36). */
const MOST_PER_COLUMN = 2_147_483_647;

/**
 * Adds `bytes` to an organization's storage usage as `READY` photos of
 * `propertyId`, written to the browser test's database as the operator
 * command `provisionPremiumPlan` runs writes there (PT-5c). Usage counts a
 * `READY` photo's original, normalized and thumbnail sizes (ADR-0198), so a
 * row carries up to three columns' worth, about 6.4 GB. No object stands
 * behind a row: the test reads only what pages and routes compute from the
 * sizes. Reaching a Premium plan's 200 GB takes more rows than a Property's
 * 20 photos, so the Property seeded is not the one the test uploads to.
 */
export async function seedReadyPhotos(organizationId: string, propertyId: string, bytes: number): Promise<void> {
  const sizes: number[] = [];
  for (let left = bytes; left > 0; left -= sizes.at(-1) ?? 0) sizes.push(Math.min(left, MOST_PER_COLUMN));
  const prisma = new PrismaClient({ datasources: { db: { url: e2eDatabaseUrl() } } });
  try {
    const rows = [];
    for (let at = 0; at < sizes.length; at += 3) {
      const id = `ast_seed_${randomBytes(8).toString("hex")}`;
      const [original, normalized, thumbnail] = sizes.slice(at, at + 3);
      rows.push({
        id,
        organizationId,
        propertyId,
        storageKey: `org/${organizationId}/properties/${propertyId}/assets/${id}/original.bin`,
        originalFilename: `${id}.jpg`,
        status: "READY" as const,
        originalSizeBytes: original,
        sizeBytes: normalized ?? null,
        thumbnailSizeBytes: thumbnail ?? null,
        createdBy: "e2e-seed",
      });
    }
    await prisma.mediaAsset.createMany({ data: rows });
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * Asks for an upload link for a 1 KB photo from the Property page `page` is on,
 * as the panel would, straight to the route: the server refuses on its own,
 * whatever the panel shows (PT-5c). Only the status and the refusal's reason
 * come back, never a link.
 */
export async function askUploadLink(page: Page, organizationId: string): Promise<{ status: number; reason?: string }> {
  const propertyId = /\/properties\/([^/?#]+)/.exec(page.url())?.[1];
  if (propertyId === undefined) throw new Error("The page is not a Property's");
  return page.evaluate(
    async ([property, organization]) => {
      const answer = await fetch(`/api/properties/${property}/assets/upload-url`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId: organization, filename: "room.jpg", sizeBytes: 1_000 }),
      });
      const body = (await answer.json()) as { error?: { details?: { reason?: string } } };
      return { status: answer.status, reason: body.error?.details?.reason };
    },
    [propertyId, organizationId] as const,
  );
}
