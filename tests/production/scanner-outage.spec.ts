import { readFileSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "../e2e/support/csp-guard";
import { hydrated } from "../e2e/support/hydration";
import { plainPng } from "../scanner/clamav";
import { emulatorObjectNames } from "../storage/emulator";
import { APP_BASE_URL, emulatorBytes, listValue, productionRun } from "./support/run";

/** Read as the file loads, so a run without the job's runner settings fails before the browser starts. */
const run = productionRun();

/**
 * A ClamAV outage beside the web image as built (PT-11b7): two runs of the
 * production-mode job, one with our clamd stopped and one after it is started
 * again, each by its own tag, which the default run excludes. Neither signs
 * in: both load the state the browser spec saved, so the sign-in limit's step
 * counts that spec's sign-ins alone. The photo passes between them in a file
 * of the job's own folder.
 */
test.use({ storageState: run.signedInFile });

/** The Property the browser spec made. */
const PROPERTY = "Production Harbour View";
const PHOTO = "scanner-outage.png";
/** `SCAN_NOT_COMPLETED_REASON`: the photo fails and its original is kept (ADR-0211 Decision 1). */
const NOT_SCANNED = "Malware scan could not be completed";
const COMPLETE = /^\/api\/assets\/([\w-]+)\/complete$/;

interface OutagePhoto {
  readonly organizationId: string;
  readonly propertyId: string;
  readonly assetId: string;
}

/** The Property page's count of the photos that hold a place, the first number of `Photos (used/limit)`. */
async function placesUsed(page: Page): Promise<number> {
  const heading = page.getByRole("heading", { name: /^Photos \(\d+\/\d+\)$/ });
  await expect(heading).toBeVisible();
  return Number(/\((\d+)\//.exec((await heading.textContent()) ?? "")?.[1] ?? "NaN");
}

/** The objects the emulator's bucket holds for one photo, by their last part. */
async function filesOf(assetId: string): Promise<string[]> {
  const names = await emulatorObjectNames(run.storageEndpoint, run.bucket);
  const own = names.filter((name) => name.includes(`/assets/${assetId}/`));
  return own.map((name) => name.slice(name.lastIndexOf("/") + 1));
}

/** The address a page asks for a signed link to one variant of the photo. */
const linkAddress = (photo: OutagePhoto, variant: string): string =>
  `/api/assets/${photo.assetId}/download-url?organizationId=${photo.organizationId}&variant=${variant}`;

test("a photo sent while our clamd is stopped fails, is kept, holds no place, and no link is given for it", {
  tag: "@scanner-down",
}, async ({ page }) => {
  await page.goto("/");
  const units = await page.getByRole("link", { name: "Units and plan" }).getAttribute("href");
  const organizationId = /^\/organizations\/([\w-]+)\/units$/.exec(units ?? "")?.[1] ?? "";
  await page.getByRole("link", { name: PROPERTY }).click();
  await expect(page.getByRole("heading", { name: PROPERTY })).toBeVisible();
  const propertyId = /^\/properties\/([\w-]+)$/.exec(new URL(page.url()).pathname)?.[1] ?? "";
  const before = await placesUsed(page);

  // The panel sends the file through its signed link, then asks the completion route, which scans the stored bytes.
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (response.request().method() === "PUT" && url.pathname === "/api/storage/upload") {
      listValue(run, url.searchParams.get("token"));
    }
  });
  const completing = page.waitForResponse((response) => COMPLETE.test(new URL(response.url()).pathname));
  const sent = plainPng([150, 30, 110]);
  const input = await hydrated(page.locator('input[type="file"]'));
  await input.setInputFiles([{ name: PHOTO, mimeType: "image/png", buffer: sent }]);
  const completed = await completing;
  const assetId = COMPLETE.exec(new URL(completed.url()).pathname)?.[1] ?? "";
  const photo: OutagePhoto = { organizationId, propertyId, assetId };
  // Failed by the scan, and to be checked again from its kept bytes rather than sent again (ADR-0211 Decision 4).
  expect([completed.status(), await completed.json()]).toEqual([
    200,
    { assetId, status: "FAILED", failureReason: NOT_SCANNED, sendAgain: false, width: null, height: null },
  ]);
  const row = page.locator(".upload-list li").filter({ hasText: PHOTO });
  await expect(row).toContainText("FAILED");
  await expect(row).toContainText(NOT_SCANNED);
  await expect(row.getByRole("button", { name: "Retry upload" })).toBeVisible();
  await expect(row).not.toContainText("ready");

  // Never shown ready, and holding no place on the Property page (ADR-0165: a FAILED photo holds no place).
  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: `${PHOTO} — FAILED · ${NOT_SCANNED}` })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: `${PHOTO} — READY` })).toHaveCount(0);
  expect(await placesUsed(page)).toBe(before);

  // Kept: its original alone, byte for byte as sent, and nothing derived from it.
  expect(await filesOf(assetId)).toEqual(["original.bin"]);
  const names = await emulatorObjectNames(run.storageEndpoint, run.bucket);
  const original = names.find((name) => name.endsWith(`/assets/${assetId}/original.bin`)) ?? "";
  expect((await emulatorBytes(run, original)).equals(sent)).toBe(true);

  // Nothing unscanned is served: no link to either variant is signed for it. The link's type alone is compared, so a
  // failure never prints a signed link.
  for (const variant of ["normalized", "thumbnail"]) {
    const asked = await page.request.get(linkAddress(photo, variant));
    const body = (await asked.json()) as { readonly url?: unknown; readonly error?: { readonly message?: unknown } };
    expect([variant, asked.status(), typeof body.url, body.error?.message]).toEqual([
      variant,
      422,
      "undefined",
      "Asset is not available for download",
    ]);
  }
  writeFileSync(run.outagePhotoFile, JSON.stringify(photo), { mode: 0o600, flag: "wx" });
});

test("the same photo, checked again as the panel does once our clamd is back, is ready and holds a place", {
  tag: "@scanner-back",
}, async ({ page }) => {
  const photo = JSON.parse(readFileSync(run.outagePhotoFile, "utf8")) as OutagePhoto;
  await page.goto(`/properties/${photo.propertyId}`);
  await expect(page.getByRole("listitem").filter({ hasText: `${PHOTO} — FAILED · ${NOT_SCANNED}` })).toBeVisible();
  const before = await placesUsed(page);

  // The panel's re-check of a photo a scanner outage failed (ADR-0211 Decision 4): the completion route on the kept
  // bytes, from the page as the panel sends it, with no file and no new link. The retry route, which deletes the
  // original, is never asked.
  const checked = await page.evaluate(async (ask) => {
    const answer = await fetch(`/api/assets/${ask.assetId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId: ask.organizationId }),
    });
    return { status: answer.status, body: (await answer.json()) as unknown };
  }, photo);
  expect(checked).toEqual({
    status: 200,
    body: { assetId: photo.assetId, status: "READY", failureReason: null, sendAgain: false, width: 640, height: 480 },
  });

  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: `${PHOTO} — READY · 640×480` })).toBeVisible();
  expect(await placesUsed(page)).toBe(before + 1);
  const files = await filesOf(photo.assetId);
  expect(files).toContain("original.bin");
  expect(files.filter((file) => /^(?:normalized|thumbnail)\./.test(file))).toHaveLength(2);

  // Scanned and ready, it is served: its thumbnail's link is signed now.
  const asked = await page.request.get(linkAddress(photo, "thumbnail"));
  expect(asked.status()).toBe(200);
  const { url } = (await asked.json()) as { readonly url: string };
  listValue(run, new URL(url, APP_BASE_URL).searchParams.get("token"));
});
