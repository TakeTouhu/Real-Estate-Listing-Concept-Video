import { basename } from "node:path";
import { expect, test } from "./support/csp-guard";
import { hydrated } from "./support/hydration";
import { invitationLink } from "./support/outbox";
import { newEmail, provisionPremiumPlan, signUpOwner } from "./support/owner";
import { makePhotos } from "./support/photos";
import { askUploadLink } from "./support/storage";

/**
 * The first browser test (GS-13a, ADR-0121): a new customer reaches a
 * Property holding their photos, through the web app's own pages, in a real
 * browser, and has them analyzed from the review page (GS-13b, ADR-0122). The
 * rest of the way to a delivered video follows in GS-13c and GS-13d. On the
 * way, the owner finds themselves on the members page (AT-5, ADR-0134), and
 * invites a colleague and cancels the invitation (AT-6b, ADR-0136). Before
 * the plan, a Property can be made but its photos cannot be uploaded (PT-1,
 * ADR-0194; the panel blocked since PT-5c). With it, the Units page shows the storage figure (PT-5a,
 * ADR-0204).
 */
test("an owner signs up, sets up MFA, is given a plan, uploads a Property's photos and has them analyzed", async ({
  page,
}, testInfo) => {
  const owner = await signUpOwner(page, "Browser Test Realty");

  // PT-1 (ADR-0194): a Property needs no plan (Q3a), but with none its photos are refused at the upload link.
  await page.goto("/");
  await page.getByText("Add a property").click();
  await page.getByLabel("Property name").fill("Shibuya Harbour View");
  await page.getByLabel("I own or have licensed the photos I will upload for this property.").check();
  await page.getByRole("button", { name: "Create property" }).click();
  await expect(page.getByRole("heading", { name: "Shibuya Harbour View" })).toBeVisible();
  const propertyPage = page.url();
  const photos = await makePhotos(testInfo.outputPath());
  // Since PT-5c the panel is blocked with the server's own refusal, and the server still refuses on its own.
  const noPlan =
    "This organization has no plan yet, so photos cannot be uploaded. VTaVision sets it up when your contract starts.";
  await expect(page.getByRole("button", { name: "Choose files" })).toBeDisabled();
  await expect(page.locator("#upload-blocked")).toHaveText(noPlan);
  expect(await askUploadLink(page, owner.organizationId)).toEqual({ status: 422, reason: "NO_PLAN" });
  await expect(page.getByRole("heading", { name: "Photos (0/20)" })).toBeVisible();

  await page.goto("/");
  await page.getByRole("link", { name: "Units and plan" }).click();
  await expect(page.getByText("This organization has no plan yet.")).toBeVisible();
  await expect(page.getByText(/^Storage: /)).toHaveCount(0);
  await provisionPremiumPlan(owner.organizationId);
  await page.reload();
  await expect(page.getByText("Premium plan")).toBeVisible();
  await expect(page.getByText("40 of 40 left.")).toBeVisible();
  // PT-5a (ADR-0204): the owner sees the organization's storage usage of the plan's cap.
  await expect(page.getByText("Storage: 0.0 GB of 200 GB used (0%)")).toBeVisible();

  // AT-5 (ADR-0134): the owner is the one member, taking one of the Premium plan's 10 seats.
  await page.goto("/");
  await page.getByRole("link", { name: "Members" }).click();
  await expect(page.getByText("1 of 10 taken.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: `(you) · ${owner.email} · Owner · joined` })).toBeVisible();
  await expect(page.getByText("No pending invitations.")).toBeVisible();

  // AT-6b (ADR-0136): the owner invites a colleague, whose invitation takes a seat and is mailed,
  // then cancels it, freeing the seat.
  const colleague = newEmail("colleague");
  await page.getByLabel("Email address").fill(colleague);
  await page.getByLabel("Role").selectOption({ label: "Creator" });
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("status")).toHaveText("The invitation was sent. Its link works for 7 days.");
  await expect(page.getByText("2 of 10 taken.")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: `${colleague} · Creator · invited` })).toBeVisible();
  expect(new URL(await invitationLink(colleague)).searchParams.get("token")).toMatch(/\S/);
  expect(new URL(page.url()).search).toBe("?notice=invited");
  await page.getByRole("button", { name: `Cancel the invitation of ${colleague}` }).click();
  await expect(page.getByRole("status")).toHaveText(
    "The invitation was cancelled. Its link no longer works, and its seat is free.",
  );
  await expect(page.getByText("1 of 10 taken.")).toBeVisible();
  await expect(page.getByText("No pending invitations.")).toBeVisible();

  await page.goto(propertyPage);
  await expect(page.getByRole("heading", { name: "Shibuya Harbour View" })).toBeVisible();

  // Each photo goes from the browser straight to its signed upload link, then is processed.
  // Only each answer's status is kept: a signed link is never printed.
  const signedUploads: number[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (response.request().method() !== "PUT" || url.pathname !== "/api/storage/upload") return;
    if (url.searchParams.has("token")) signedUploads.push(response.status());
  });
  await (await hydrated(page.locator('input[type="file"]'))).setInputFiles(photos);
  const uploads = page.locator(".upload-list li");
  await expect(uploads).toHaveCount(photos.length);
  for (const photo of photos) {
    await expect(uploads.filter({ hasText: basename(photo) })).toContainText("ready");
  }
  expect(signedUploads).toEqual(photos.map(() => 200));

  await page.reload();
  await expect(page.getByRole("heading", { name: "Photos (3/20)" })).toBeVisible();
  for (const photo of photos) {
    const listed = page.getByRole("listitem").filter({ hasText: `${basename(photo)} — READY · 1280×720` });
    await expect(listed).toBeVisible();
  }

  // GS-13b (ADR-0122): the review page starts each photo's analysis, so each awaits a person's decision.
  await page.getByRole("link", { name: "Review photo analyses →" }).click();
  await expect(page.getByRole("heading", { name: "Not reviewable yet (3)" })).toBeVisible();
  await (await hydrated(page.getByRole("button", { name: "Analyze 3 photos not analyzed yet" }))).click();
  // Three requests in turn, then the page read again: longer than one step on a cold dev server.
  await expect(page.getByRole("heading", { name: "Awaiting decision (3)" })).toBeVisible({ timeout: 120_000 });
  await expect(page.getByRole("heading", { name: "Not reviewable yet (0)" })).toBeVisible();
  await expect(page.locator('.status-bad[role="alert"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /not analyzed yet/ })).toHaveCount(0);
  for (const photo of photos) {
    await expect(page.locator(".review-name", { hasText: basename(photo) })).toContainText("revision 1");
  }
});
