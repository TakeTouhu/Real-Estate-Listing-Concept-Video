import { writeFileSync } from "node:fs";
import { SharpImageProcessor } from "@app/storage";
import { expect, test } from "../e2e/support/csp-guard";
import { hydrated } from "../e2e/support/hydration";
import { contractStart, newEmail, newPassword, pressVerify, signUpOwner } from "../e2e/support/owner";
import { totp } from "../e2e/support/totp";
import { EICAR, plainPng, storedZip } from "../scanner/clamav";
import { emulatorObjectNames } from "../storage/emulator";
import { onlyMailedLink, openMailedLink } from "./support/mail";
import { provisionThroughImage } from "./support/ops";
import { APP_BASE_URL, emulatorBytes, listValue, productionRun } from "./support/run";

/** Read as the file loads, so a run without the job's runner settings fails before the browser starts. */
const run = productionRun();

/**
 * The page policy a production build sends (ADR-0174 Decision 10): `next dev`'s but `'unsafe-eval'` and `ws: wss:`,
 * plus `upgrade-insecure-requests` (ADR-0190).
 */
const productionPagePolicy = (nonce: string): string =>
  `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; ` +
  "img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; " +
  "base-uri 'none'; form-action 'self'; frame-src 'none'; frame-ancestors 'none'; report-uri /api/csp-report; " +
  "report-to csp; upgrade-insecure-requests";

/**
 * The production image as built, through the TLS front, against the job's
 * stand-ins (RD-11b, ADR-0178): a customer signs up and verifies from Mailpit,
 * sets up MFA, is given a plan by the ops image, stores photos in the emulator through the
 * production adapter, has a disguised test file quarantined by ClamAV and its original deleted,
 * downloads a photo whole and in ranges, invites a colleague who joins, and
 * signs in again; every page under the guard of the page policy. Its
 * signed-in state is kept for the ClamAV outage's two runs (PT-11b7).
 */
test("a customer signs up, stores photos, has a file quarantined, invites a colleague and signs in again", async ({
  page,
  browser,
}) => {
  // 1. Sign-up: exactly one mail, read from Mailpit; the session cookie is Secure.
  const organizationName = `RD-11 Realty ${Date.now()}`;
  const owner = await signUpOwner(page, organizationName, async (person, to) => {
    const link = await onlyMailedLink(run, to, "/verify-email");
    await openMailedLink(person, link, async () => {
      await expect(person.getByText("Press the button to verify")).toBeVisible();
      await pressVerify(person);
    });
  });
  const cookie = (await page.context().cookies()).find((each) => each.name === "rev_session");
  for (const value of [owner.password, owner.mfaKey, cookie?.value]) listValue(run, value);
  expect(cookie?.secure, "The session cookie is Secure").toBe(true);

  // 2. The plan, by the ops image as the job's CI-only role, which holds the grants file's privileges alone (PT-9c1):
  // written once, then the same arguments write nothing, then another contract is refused. A missing grant fails here.
  await page.getByRole("link", { name: "Units and plan" }).click();
  await expect(page.getByText("This organization has no plan yet.")).toBeVisible();
  const organization = owner.organizationId;
  const starts = contractStart();
  const contract = `E2E-${organization}`;
  const facts = `Premium, invoice-paid, from ${new Date(starts).toISOString()}, contract ${contract}`;
  expect(await provisionThroughImage(run, organization, starts, contract)).toEqual({
    code: 0,
    out: `Provisioned organization ${organization}: ${facts}. Audited with operator Browser test.\n`,
    err: "",
  });
  await page.reload();
  await expect(page.getByText("Premium plan")).toBeVisible();
  expect(await provisionThroughImage(run, organization, starts, contract)).toEqual({
    code: 0,
    out: `Organization ${organization} already has exactly this plan (${facts}). Nothing was written.\n`,
    err: "",
  });
  const held = facts.replace(" contract ", " reference ");
  const refused = `Refused: organization ${organization} already has ${held}. This command does not change a plan.`;
  expect(await provisionThroughImage(run, organization, starts, `${contract}-2`)).toEqual({
    code: 1,
    out: "",
    err: `${refused} Nothing was written.\n`,
  });

  // Additional Units are not sold in production until generation is activated (PT-9e, ADR-0210): no link, a buy page
  // with no form, and an approval posted anyway refused back to it.
  const closed = "Additional Units are not sold yet.";
  await expect(page.getByText(closed)).toBeVisible();
  await expect(page.getByRole("link", { name: "Buy additional Units" })).toHaveCount(0);
  await page.goto(`/organizations/${organization}/units/buy?package=NORMAL`);
  await expect(page.getByText(closed)).toBeVisible();
  await expect(page.locator('form[action$="/unit-purchases"]')).toHaveCount(0);
  const posted = await page.request.post(`/api/organizations/${organization}/unit-purchases`, {
    headers: { origin: APP_BASE_URL },
    form: {
      quality: "NORMAL",
      units: "10",
      priceYenExTax: "35900",
      periodEndsAt: new Date().toISOString(),
      idempotencyKey: `PT-9e-${organization}`,
    },
    maxRedirects: 0,
  });
  const back = new URL(posted.headers().location ?? "", APP_BASE_URL);
  expect([posted.status(), back.pathname, back.searchParams.get("error")]).toEqual([
    303,
    `/organizations/${organization}/units/buy`,
    `${closed} Nothing was bought.`,
  ]);

  // 3 and 4. Three photos to READY, then a JPEG with the EICAR file in a ZIP behind it, quarantined.
  await page.goto("/");
  await page.getByText("Add a property").click();
  await page.getByLabel("Property name").fill("Production Harbour View");
  await page.getByLabel("I own or have licensed the photos I will upload for this property.").check();
  await page.getByRole("button", { name: "Create property" }).click();
  await expect(page.getByRole("heading", { name: "Production Harbour View" })).toBeVisible();
  const signedUploads: number[] = [];
  const completed: string[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    const asset = /^\/api\/assets\/([\w-]+)\/complete$/.exec(url.pathname)?.[1];
    if (asset !== undefined) completed.push(asset);
    if (response.request().method() === "PUT" && url.pathname === "/api/storage/upload") {
      listValue(run, url.searchParams.get("token"));
      signedUploads.push(response.status());
    }
  });
  const jpeg = Buffer.from((await new SharpImageProcessor().process(plainPng([200, 80, 40]))).normalized);
  const photos = [
    { name: "room-1.png", mimeType: "image/png", buffer: plainPng([40, 120, 200]) },
    { name: "room-2.png", mimeType: "image/png", buffer: plainPng([90, 160, 60]) },
    { name: "room-3.jpg", mimeType: "image/jpeg", buffer: jpeg },
  ];
  const input = await hydrated(page.locator('input[type="file"]'));
  const uploads = page.locator(".upload-list li");
  await input.setInputFiles(photos);
  for (const photo of photos) await expect(uploads.filter({ hasText: photo.name })).toContainText("ready");
  const disguised = Buffer.concat([jpeg, storedZip("eicar.com", EICAR)]);
  await input.setInputFiles([{ name: "flagged.jpg", mimeType: "image/jpeg", buffer: disguised }]);
  await expect(uploads.filter({ hasText: "flagged.jpg" })).toContainText("Malware scan flagged this file");
  expect(signedUploads).toEqual([200, 200, 200, 200]);
  await page.reload();
  for (const photo of photos) {
    await expect(page.getByRole("listitem").filter({ hasText: `${photo.name} — READY · 640×480` })).toBeVisible();
  }
  const flagged = page.getByRole("listitem").filter({ hasText: "flagged.jpg — QUARANTINED" });
  await expect(flagged).toContainText("Malware scan flagged this file");

  // The bucket, read from the emulator: each photo's derivatives, none of the flagged file's.
  const names = await emulatorObjectNames(run.storageEndpoint, run.bucket);
  const filesOf = (asset: string): string[] =>
    names.filter((name) => name.includes(`/assets/${asset}/`)).map((name) => name.slice(name.lastIndexOf("/") + 1));
  expect(completed).toHaveLength(4);
  const ready = completed.slice(0, 3);
  for (const asset of ready) {
    expect(filesOf(asset).filter((file) => /^(?:normalized|thumbnail)\./.test(file))).toHaveLength(2);
  }
  // Each READY photo keeps its original (Q4); the flagged file keeps nothing, its original deleted (Q17, ADR-0196).
  for (const asset of ready) expect(filesOf(asset)).toContain("original.bin");
  expect(filesOf(completed[3] ?? "")).toEqual([]);

  // 5. One normalized photo through its signed link, read by the page itself, so no step is titled with the link.
  const normalized = names.find((name) => name.includes(`/assets/${ready[0]}/normalized.`)) ?? "";
  const stored = await emulatorBytes(run, normalized);
  const given = await page.request.get(`/api/assets/${ready[0]}/download-url?organizationId=${owner.organizationId}`);
  expect(given.status()).toBe(200);
  const { url } = (await given.json()) as { readonly url: string };
  listValue(run, new URL(url, APP_BASE_URL).searchParams.get("token"));
  const read = (method: string, range?: string) =>
    page.evaluate(
      async (ask) => {
        const answer = await fetch(ask.url, { method: ask.method, headers: ask.range ? { Range: ask.range } : {} });
        const bytes = Array.from(new Uint8Array(await answer.arrayBuffer()));
        const header = (name: string) => answer.headers.get(name);
        return { status: answer.status, length: header("content-length"), range: header("content-range"), bytes };
      },
      { url, method, range },
    );
  const size = stored.length;
  const whole = await read("GET");
  expect([whole.status, whole.length]).toEqual([200, String(size)]);
  expect(Buffer.from(whole.bytes).equals(stored)).toBe(true);
  const first = await read("GET", "bytes=0-1023");
  expect([first.status, first.range]).toEqual([206, `bytes 0-1023/${size}`]);
  expect(Buffer.from(first.bytes).equals(stored.subarray(0, 1024))).toBe(true);
  const head = await read("HEAD");
  expect([head.status, head.length, head.bytes.length]).toEqual([200, String(size), 0]);
  const past = await read("GET", `bytes=${size}-`);
  expect([past.status, past.range]).toEqual([416, `bytes */${size}`]);

  // 6. A colleague invited as a Creator opens the one mail in their own browser, signs up, verifies and joins.
  await page.goto(`/organizations/${owner.organizationId}/members`);
  const colleague = newEmail("colleague");
  await page.getByLabel("Email address").fill(colleague);
  await page.getByLabel("Role").selectOption("CREATOR");
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expect(page.getByRole("status")).toContainText("The invitation was sent.");
  const invitation = await onlyMailedLink(run, colleague, "/accept-invitation");
  // The second person's browser: a page of its own does not take the configuration's `use`.
  const invitee = await browser.newPage({ baseURL: APP_BASE_URL, ignoreHTTPSErrors: true });
  await openMailedLink(invitee, invitation, async () => {
    await expect(invitee.getByRole("heading", { name: `Join ${organizationName}` })).toBeVisible();
    await invitee.getByRole("button", { name: "Continue" }).click();
    await expect(invitee.getByRole("heading", { name: "Create account" })).toBeVisible();
  });
  const register = invitee.locator("form", { has: invitee.getByRole("heading", { name: "Create account" }) });
  await register.getByLabel("Name").fill("New Colleague");
  await register.getByLabel("Email").fill(colleague);
  const colleaguePassword = newPassword();
  listValue(run, colleaguePassword);
  await register.getByLabel("Password (min 10 characters)").fill(colleaguePassword);
  await register.getByRole("button", { name: "Create account" }).click();
  await expect(invitee.getByRole("heading", { name: "Verify your email address" })).toBeVisible();
  const verification = await onlyMailedLink(run, colleague, "/verify-email", 2);
  await openMailedLink(invitee, verification, () => pressVerify(invitee));
  await invitee.getByRole("link", { name: "Continue" }).click();
  await invitee.getByRole("button", { name: "Accept invitation" }).click();
  await expect(invitee.getByRole("status")).toHaveText(`You joined ${organizationName} as CREATOR.`);
  await invitee.close();

  // 7. Signed out to /login by a relative redirect, then in again with the password and the next code.
  await page.goto("/");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(`${APP_BASE_URL}/login`);
  const signIn = page.locator("form", { has: page.getByRole("heading", { name: "Sign in" }) });
  await signIn.getByLabel("Email").fill(owner.email);
  await signIn.getByLabel("Password").fill(owner.password);
  await signIn.getByRole("button", { name: "Sign in" }).click();
  // A code of the next step is taken at once: a later step than the last used, inside the drift window.
  await page.getByLabel("Code").fill(totp(owner.mfaKey, new Date(Date.now() + 30_000)));
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: `${organizationName} (OWNER)` })).toBeVisible();

  // 8. The production page policy on the sign-in page and on a 404, with the answer's nonce on every script: a 404
  // renders per request (ADR-0188). Then the browser opens both, under the guard, and Next.js's scripts run.
  for (const [address, status] of [["/login", 200], ["/no-such-page", 404]] as const) {
    const asked = await page.request.get(address);
    const policy = asked.headers()["content-security-policy"] ?? "";
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? "";
    expect([asked.status(), policy]).toEqual([status, productionPagePolicy(nonce)]);
    expect(asked.headers()["reporting-endpoints"]).toBe('csp="/api/csp-report"');
    const scripts = (await asked.text()).match(/<script\b[^>]*>/g) ?? [];
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(script).toContain(` nonce="${nonce}"`);
    expect((await page.goto(address))?.status()).toBe(status);
    // The client router started: Next.js's inline scripts ran and loaded its chunks, which `/_next/static` sends with
    // the API policy (ADR-0188 Decision 4). That a browser applies no policy to a script it loads is inference; this
    // poll proves the chunks ran under that header.
    await expect
      .poll(() => page.evaluate(() => typeof (globalThis as { next?: { version?: unknown } }).next?.version))
      .toBe("string");
  }

  // 9. The signed-in state, for the ClamAV outage's two runs, which sign in no more: the sign-in limit's step counts
  // on this spec's sign-ins alone (PT-11b7). A file of the job's own folder, only this user's and outside the report;
  // its session is listed, and the job deletes the file after the second run.
  const state = await page.context().storageState();
  listValue(run, state.cookies.find((each) => each.name === "rev_session")?.value);
  writeFileSync(run.signedInFile, JSON.stringify(state), { mode: 0o600, flag: "wx" });
});
