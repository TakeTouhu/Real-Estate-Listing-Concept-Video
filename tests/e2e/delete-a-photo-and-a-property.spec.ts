import { basename } from "node:path";
import { expect, test } from "./support/csp-guard";
import { hydrated } from "./support/hydration";
import { provisionPremiumPlan, signUpOwner } from "./support/owner";
import { makePhotos } from "./support/photos";

/**
 * Deletion in a real browser (PT-3c, ADR-0202): an owner deletes one of a
 * Property's photos from the Property page, which then counts one photo
 * fewer and no longer lists it, and then deletes the Property itself, each
 * after opening its confirm step, landing on the dashboard without it.
 */
test("an owner deletes a photo, then the Property, each after a confirm step", async ({ page }, testInfo) => {
  const owner = await signUpOwner(page, `Nakano Homes ${Date.now()}`);
  await provisionPremiumPlan(owner.organizationId);
  await page.goto("/");
  await page.getByText("Add a property").click();
  await page.getByLabel("Property name").fill("Nakano Corner Flat");
  await page.getByLabel("I own or have licensed the photos I will upload for this property.").check();
  await page.getByRole("button", { name: "Create property" }).click();
  await expect(page.getByRole("heading", { name: "Nakano Corner Flat" })).toBeVisible();
  const propertyPage = page.url();

  const photos = await makePhotos(testInfo.outputPath());
  const kept = photos[0]!;
  const deleted = photos[1]!;
  await (await hydrated(page.locator('input[type="file"]'))).setInputFiles([kept, deleted]);
  const uploads = page.locator(".upload-list li");
  for (const photo of [kept, deleted]) {
    await expect(uploads.filter({ hasText: basename(photo) })).toContainText("ready");
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Photos (2/20)" })).toBeVisible();

  // Opening the closed form is the confirm step; nothing is deleted before its button.
  const name = basename(deleted);
  await page.locator(`summary[aria-label="Delete ${name}…"]`).click();
  await page.getByRole("button", { name: `Delete photo ${name}` }).click();
  await expect(
    page.getByText("The photo was deleted. It no longer counts toward the organization's storage."),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Photos (1/20)" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: `${name} — ` })).toHaveCount(0);
  await expect(page.getByRole("listitem").filter({ hasText: `${basename(kept)} — READY` })).toBeVisible();

  await page.getByText("Delete Property…").click();
  await page.getByRole("button", { name: "Delete Nakano Corner Flat" }).click();
  await expect(page).toHaveURL(/\/\?deleted=property$/);
  await expect(page.getByText("The Property was deleted.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Nakano Corner Flat" })).toHaveCount(0);

  // The Property's page now finds nothing to show.
  await page.goto(propertyPage);
  await expect(page.getByText("Property not found")).toBeVisible();
});
