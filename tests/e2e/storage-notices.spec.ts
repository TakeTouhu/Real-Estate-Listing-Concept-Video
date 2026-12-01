import type { Browser, Page } from "@playwright/test";
import { expect, test } from "./support/csp-guard";
import { E2E_BASE_URL } from "./support/environment";
import { invitationLink, verificationLink } from "./support/outbox";
import { newEmail, newPassword, provisionPremiumPlan, signUpOwner } from "./support/owner";
import { askUploadLink, seedReadyPhotos } from "./support/storage";

/**
 * The storage notices and the blocked upload control (PT-5c, ADR-0204
 * Decision 5), in a real browser: an organization seeded to 85% of its
 * Premium plan's 200 GB shows its `OWNER` the 80% notice and its `CREATOR`
 * none (CTO call C16). Seeded to 100%, the Property page says the storage is
 * full, its upload control is disabled, and the server refuses a link on its
 * own. Each page reads usage when it is opened (Q9); nothing waits on a timer.
 * The Units page's figure is read from the seeded rows too (PT-5a).
 */

/** Creates a Property from the home page; its id. */
async function createProperty(page: Page, name: string): Promise<string> {
  await page.goto("/");
  await page.getByText("Add a property").click();
  await page.getByLabel("Property name").fill(name);
  await page.getByLabel("I own or have licensed the photos I will upload for this property.").check();
  await page.getByRole("button", { name: "Create property" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  return /\/properties\/([^/?#]+)/.exec(page.url())?.[1] ?? "";
}

/** The owner invites a Creator, who joins from the emailed link with a new, verified account (ADR-0138). */
async function joinAsCreator(page: Page, browser: Browser, organizationId: string, heading: string): Promise<Page> {
  const email = newEmail("creator");
  await page.goto(`/organizations/${organizationId}/members`);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Role").selectOption("CREATOR");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("status")).toContainText("The invitation was sent.");
  const creator = await browser.newPage({ baseURL: E2E_BASE_URL });
  await creator.goto(await invitationLink(email));
  await creator.getByRole("button", { name: "Continue" }).click();
  const register = creator.locator("form", { has: creator.getByRole("heading", { name: "Create account" }) });
  await register.getByLabel("Name").fill("Sora Creator");
  await register.getByLabel("Email").fill(email);
  await register.getByLabel("Password (min 10 characters)").fill(newPassword());
  await register.getByRole("button", { name: "Create account" }).click();
  await expect(creator.getByRole("heading", { name: "Verify your email address" })).toBeVisible();
  await creator.goto(await verificationLink(email));
  await creator.getByRole("button", { name: "Verify email address" }).click();
  await creator.getByRole("link", { name: "Continue" }).click();
  await creator.getByRole("button", { name: "Accept invitation" }).click();
  await expect(creator.getByRole("heading", { name: heading })).toBeVisible();
  return creator;
}

test("the storage notices reach each member by role, and at 100% uploads stop", async ({ page, browser }) => {
  const name = `Meguro Estates ${Date.now()}`;
  const owner = await signUpOwner(page, name);
  await provisionPremiumPlan(owner.organizationId);
  const seeded = await createProperty(page, "Meguro Storage");
  await createProperty(page, "Meguro Flat");
  const flatPage = page.url();
  const creator = await joinAsCreator(page, browser, owner.organizationId, `${name} (CREATOR)`);

  await seedReadyPhotos(owner.organizationId, seeded, 170_000_000_000);
  // The figure through the real usage read, which PT-5a left to this seed (ADR-0204).
  await page.goto(`/organizations/${owner.organizationId}/units`);
  await expect(page.getByText("Storage: 170.0 GB of 200 GB used (85%)")).toBeVisible();
  await page.goto("/");
  const ownerCard = page.locator(".card", { has: page.getByRole("heading", { name: `${name} (OWNER)` }) });
  await expect(ownerCard.locator("[data-storage-notice]")).toHaveText(
    "This organization has used 80% of its storage.",
  );
  await creator.goto("/");
  const creatorCard = creator.locator(".card", { has: creator.getByRole("heading", { name: `${name} (CREATOR)` }) });
  await expect(creatorCard.getByRole("link", { name: "Units and plan" })).toBeVisible();
  await expect(creatorCard.locator("[data-storage-notice]")).toHaveCount(0);

  await seedReadyPhotos(owner.organizationId, seeded, 30_000_000_000);
  await page.goto(flatPage);
  await expect(page.locator("[data-storage-notice]")).toHaveText(
    "This organization's storage is full. New uploads and new videos are refused until space is freed.",
  );
  await expect(page.getByRole("button", { name: "Choose files" })).toBeDisabled();
  await expect(page.locator("#upload-blocked")).toHaveText(
    "This photo would take the organization past its storage limit, so it was not uploaded.",
  );
  expect(await askUploadLink(page, owner.organizationId)).toEqual({ status: 422, reason: "STORAGE_FULL" });
  await creator.close();
});
