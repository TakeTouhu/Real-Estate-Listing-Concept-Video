import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AuthService,
  MfaService,
  OrganizationService,
  createMfaSecretCipher,
  systemMfaRandom,
  totpStep,
  type Role,
} from "@app/domain";
import {
  InMemoryRateLimitStore,
  InMemoryUnitsReader,
  createTestDeps,
  markEmailVerified,
  type TestDeps,
} from "@app/domain/testing";
import { AppError, hotp, RATE_LIMIT_DEFAULTS, type RateLimitSetting } from "@app/shared";
import { readDevelopmentEmailOutbox } from "@app/storage";
import { pathOf } from "./redirect-location";

/**
 * Route tests for inviting and cancelling from the members page (AT-6b,
 * ADR-0136): a same-origin form post, signed in, reaches the membership
 * service, which decides; the answer is the members page with a fixed code,
 * never the address or the token; the link is mailed on the configured base
 * address. Only the cookie store, the environment, the identity wiring, the
 * subscriptions and the limits' store are stubbed: the session gate, the
 * domain services, the development outbox and the invitation limit run for
 * real, the limit on an in-memory store made afresh for each test (ADR-0173),
 * and so does the cancel limit (ADR-0233).
 */
const PASSWORD = "password-123456";
const MFA_KEY = "77".repeat(32);
const BASE = "http://localhost:3210";
// The address the server was reached at; the browser's page is on BASE, the only origin accepted (ADR-0174).
const SITE = "https://app.vtavision.test";

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }));
const env = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const identity = vi.hoisted(() => ({ value: null as unknown }));
const subscriptions = vi.hoisted(() => ({ value: null as unknown }));
const limits = vi.hoisted(() => ({ value: null as unknown }));

// `next` is installed for the web app only, so its module is named by its resolved path.
const nextHeaders = await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  return createRequire(new URL("../../apps/web/package.json", import.meta.url)).resolve("next/headers");
});

vi.mock(nextHeaders, () => ({
  cookies: () => Promise.resolve({ get: () => (cookie.value ? { value: cookie.value } : undefined) }),
}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => env.value }));
vi.mock("@/lib/identity", () => ({ getIdentityServices: () => identity.value }));
vi.mock("@app/database", () => ({
  createSubscriptionRepository: () => subscriptions.value,
  getPrismaClient: () => ({}),
}));
vi.mock("@/lib/rate-limit", async (original) => ({
  ...(await original<typeof import("@/lib/rate-limit")>()),
  getRateLimiter: () => limits.value,
}));
const { WebRateLimits } = await import("@/lib/rate-limit");
const limitsOf = (settings: Partial<Record<RateLimitSetting, string>>, store = new InMemoryRateLimitStore()) =>
  new WebRateLimits(store, { ...RATE_LIMIT_DEFAULTS, ...settings, SESSION_SECRET: "x".repeat(32) }, { warn: vi.fn() });

const { POST: invite } = await import("@/app/api/organizations/[organizationId]/invitations/route");
const { POST: cancel } = await import(
  "@/app/api/organizations/[organizationId]/invitations/[invitationId]/cancel/route"
);
const { cancelMemberInvitation, countInvitation, countInvitationCancel, inviteMember } = await import("@/lib/members");

let deps: TestDeps;
let auth: AuthService;
let reader: InMemoryUnitsReader;
let outbox: string;
let orgId: string;

beforeEach(async () => {
  deps = createTestDeps();
  auth = new AuthService(deps, { sessionTtlSeconds: 3600 });
  identity.value = { deps, auth, organizations: new OrganizationService(deps) };
  limits.value = limitsOf({});
  reader = new InMemoryUnitsReader();
  subscriptions.value = reader;
  outbox = mkdtempSync(join(tmpdir(), "vtavision-outbox-invite-"));
  env.value = {
    NODE_ENV: "test",
    USER_SESSION_TTL_SECONDS: 3600,
    MFA_SECRET_KEY: MFA_KEY,
    EMAIL_OUTBOX_DIR: outbox,
    APP_BASE_URL: BASE,
  };
  const owner = await register("owner");
  ({ organization: { id: orgId } } = await new OrganizationService(deps).createOrganization(owner, {
    name: "Studio Kanda",
  }));
  subscribe();
  await signInAs("OWNER");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  rmSync(outbox, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function register(name: string): Promise<string> {
  const userId = (await auth.register({ email: `${name}@example.com`, name, password: PASSWORD })).id;
  markEmailVerified(deps, userId);
  return userId;
}

function subscribe(planKey: "standard" | "premium" = "standard"): void {
  reader.subscriptions.set(orgId, {
    id: `sub_${orgId}`,
    organizationId: orgId,
    planKey,
    channel: "SALES_ASSISTED",
    anchorAt: new Date("2026-10-15T00:00:00.000Z"),
    commercialReference: "VT-1",
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
  });
}

function decodeBase32(text: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...text].map((char) => alphabet.indexOf(char).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

/** Sign in as the owner, or as a new member holding `role`, with MFA set up. */
async function signInAs(role: Role): Promise<void> {
  const email = role === "OWNER" ? "owner@example.com" : `${role.toLowerCase()}@example.com`;
  if (role !== "OWNER") {
    const userId = await register(role.toLowerCase());
    await deps.repos.memberships.create({ organizationId: orgId, userId, role });
  }
  const { token, session } = await auth.login(email, PASSWORD);
  const mfa = new MfaService({ ...deps, cipher: createMfaSecretCipher(MFA_KEY), random: systemMfaRandom });
  const { secret } = await mfa.beginSetup(session);
  await mfa.confirmSetup(session, hotp(decodeBase32(secret), totpStep(deps.clock.now())));
  cookie.value = token;
}

function post(path: string, fields: Record<string, string>, headers: Record<string, string> = { origin: BASE }) {
  return new Request(`${SITE}${path}`, {
    method: "POST",
    headers: { host: "app.vtavision.test", "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

const inviting = (fields: Record<string, string>, headers?: Record<string, string>) =>
  invite(post(`/api/organizations/${orgId}/invitations`, fields, headers), {
    params: Promise.resolve({ organizationId: orgId }),
  });

const cancelling = (invitationId: string, organizationId = orgId, headers?: Record<string, string>) =>
  cancel(post(`/api/organizations/${organizationId}/invitations/${invitationId}/cancel`, {}, headers), {
    params: Promise.resolve({ organizationId, invitationId }),
  });

/** Where a 303 lands: the members page and the whole of its query, a code and, for a refusal, its wait. */
function landing(response: Response): string {
  expect(response.status).toBe(303);
  const url = pathOf(response);
  expect(url.pathname).toBe(`/organizations/${orgId}/members`);
  return [...url.searchParams.entries()].map(([key, value]) => `${key}=${value}`).join("&");
}

const pending = async () =>
  (await deps.repos.invitations.listByOrganization(orgId))
    .filter(({ status }) => status === "PENDING")
    .map(({ email, role }) => `${email} ${role}`);

describe("inviting", () => {
  it("keeps the invitation and mails its link on the configured address; the answer names neither", async () => {
    expect(landing(await inviting({ email: "New.Hire@Example.com", role: "CREATOR" }))).toBe("notice=invited");
    expect(await pending()).toEqual(["new.hire@example.com CREATOR"]);
    const mail = await readDevelopmentEmailOutbox(outbox);
    expect(mail.map(({ kind, to }) => `${kind} ${to}`)).toEqual(["INVITATION new.hire@example.com"]);
    const link = mail[0]?.text.split("\n").find((line) => line.startsWith(`${BASE}/accept-invitation?token=`));
    const token = new URL(link!).searchParams.get("token")!;
    const [stored] = await deps.repos.invitations.listByOrganization(orgId);
    expect(stored?.tokenHash).toBe(deps.tokens.hash(token));
  });

  it.each([
    [{ email: "a@example.com" }, "role"],
    [{ email: "a@example.com", role: "" }, "role"],
    [{ email: "a@example.com", role: "REVIEWER" }, "role"],
    [{ email: "a@example.com", role: "owner" }, "role"],
    [{ email: "not-an-address", role: "VIEWER" }, "email"],
    [{ role: "VIEWER" }, "email"],
    [{ email: "owner@example.com", role: "VIEWER" }, "already-member"],
  ])("refuses %o as %s, writing and mailing nothing", async (fields, code) => {
    expect(landing(await inviting(fields))).toBe(`error=${code}`);
    expect(await pending()).toEqual([]);
    expect(await readDevelopmentEmailOutbox(outbox)).toEqual([]);
  });

  it("refuses a second invitation of an address, and one past the seats", async () => {
    await inviting({ email: "one@example.com", role: "VIEWER" });
    expect(landing(await inviting({ email: "ONE@example.com", role: "CREATOR" }))).toBe("error=already-invited");
    await inviting({ email: "two@example.com", role: "VIEWER" });
    expect(landing(await inviting({ email: "three@example.com", role: "VIEWER" }))).toBe("error=no-seat");
    expect(await pending()).toEqual(["one@example.com VIEWER", "two@example.com VIEWER"]);
  });

  it("refuses an organization with no plan", async () => {
    reader.subscriptions.delete(orgId);
    expect(landing(await inviting({ email: "a@example.com", role: "VIEWER" }))).toBe("error=no-plan");
    expect(await pending()).toEqual([]);
  });

  it.each([
    ["ADMIN", "ADMIN"],
    ["ADMIN", "BILLING"],
    ["MANAGER", "VIEWER"],
  ] as const)("refuses a %s inviting a %s, and audits it", async (actor, role) => {
    subscribe("premium");
    await signInAs(actor);
    expect(landing(await inviting({ email: "a@example.com", role }))).toBe("error=may-not-invite");
    expect(await pending()).toEqual([]);
    const refused = deps.repos.auditLogs.all().filter(({ action }) => action === "member.role_change_refused");
    expect(refused.map(({ metadata }) => metadata["operation"])).toEqual(["invite"]);
  });

  it("writes nothing when invitations cannot be mailed here", async () => {
    env.value = { ...env.value, APP_BASE_URL: undefined };
    // Unset, outside production, the origin check compares the host the request reached.
    expect(landing(await inviting({ email: "a@example.com", role: "VIEWER" }, { origin: SITE }))).toBe(
      "error=unavailable",
    );
    env.value = { ...env.value, APP_BASE_URL: BASE, EMAIL_OUTBOX_DIR: undefined };
    expect(landing(await inviting({ email: "a@example.com", role: "VIEWER" }))).toBe("error=unavailable");
    expect(await pending()).toEqual([]);
  });

  it("says the email may not have gone when the outbox refuses it, and logs the code alone", async () => {
    const notAFolder = join(outbox, "file");
    writeFileSync(notAFolder, "");
    env.value = { ...env.value, EMAIL_OUTBOX_DIR: notAFolder };
    const logged: unknown[] = [];
    const outcome = await inviteMember(
      (await auth.login("owner@example.com", PASSWORD)).session.userId,
      orgId,
      { email: "a@example.com", role: "VIEWER" },
      { error: (message, fields) => logged.push({ message, fields }) },
    );
    expect(outcome).toEqual({ error: "invite-failed" });
    expect(logged).toEqual([
      { message: "An invitation was kept, but its email could not be sent", fields: { code: "CONFIGURATION_ERROR" } },
    ]);
    expect(await pending()).toEqual(["a@example.com VIEWER"]);
  });

  it("logs a failure before anything is kept by its code alone, inviting no one", async () => {
    subscriptions.value = {
      findByOrganization: () => Promise.reject(new Error("connection to a@example.com lost")),
    };
    const logged: unknown[] = [];
    const outcome = await inviteMember(
      (await auth.login("owner@example.com", PASSWORD)).session.userId,
      orgId,
      { email: "a@example.com", role: "VIEWER" },
      { error: (message, fields) => logged.push({ message, fields }) },
    );
    expect(outcome).toEqual({ error: "invite-failed" });
    expect(logged).toEqual([{ message: "An invitation could not be sent", fields: { code: "UNEXPECTED" } }]);
    expect(await pending()).toEqual([]);
  });

  it.each([
    ["no origin", {}],
    ["another site", { origin: "https://evil.example.net" }],
    ["another origin of the same site", { origin: "https://files.vtavision.test" }],
    ["the host it reached, not the configured origin", { origin: SITE }],
  ])("refuses a post from %s before reading anything", async (_what, headers) => {
    const response = await inviting({ email: "a@example.com", role: "VIEWER" }, headers);
    expect(response.status).toBe(403);
    expect(await pending()).toEqual([]);
  });

  it("sends a signed-out visitor to sign in, inviting no one", async () => {
    cookie.value = undefined;
    const response = await inviting({ email: "a@example.com", role: "VIEWER" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
    expect(await pending()).toEqual([]);
  });
});

describe("the invitation limit per account (ADR-0173)", () => {
  const mailed = () => readDevelopmentEmailOutbox(outbox);

  it("refuses an account's 51st invitation of the day, failed ones counted, keeping and mailing nothing", async () => {
    const warn = vi.fn();
    limits.value = new WebRateLimits(
      new InMemoryRateLimitStore(),
      { ...RATE_LIMIT_DEFAULTS, SESSION_SECRET: "x".repeat(32) },
      { warn },
    );
    expect(landing(await inviting({ email: "one@example.com", role: "VIEWER" }))).toBe("notice=invited");
    for (let i = 1; i < 50; i += 1) {
      expect(landing(await inviting({ email: "one@example.com", role: "VIEWER" }))).toBe("error=already-invited");
    }
    const refused = await inviting({ email: "two@example.com", role: "VIEWER" });
    expect(landing(refused)).toBe("error=limited&retry=1440");
    expect(await pending()).toEqual(["one@example.com VIEWER"]);
    expect((await mailed()).map(({ to }) => to)).toEqual(["one@example.com"]);
    expect(warn.mock.calls).toEqual([
      ["An attempt was refused by a rate limit", { code: "RATE_LIMITED", action: "INVITATION", dimension: "user" }],
    ]);
  });

  it("counts only after the session and the form's role are checked", async () => {
    limits.value = limitsOf({ RATE_LIMIT_INVITATION: "1/86400" });
    expect((await inviting({ email: "a@example.com", role: "VIEWER" }, {})).status).toBe(403);
    expect(landing(await inviting({ email: "a@example.com", role: "REVIEWER" }))).toBe("error=role");
    const token = cookie.value;
    cookie.value = undefined;
    const signedOut = await inviting({ email: "a@example.com", role: "VIEWER" });
    expect(signedOut.headers.get("location")).toBe("/login");
    cookie.value = token;
    // A typed address is checked after the count, so a typo counts.
    expect(landing(await inviting({ email: "not-an-address", role: "VIEWER" }))).toBe("error=email");
    expect(landing(await inviting({ email: "a@example.com", role: "VIEWER" }))).toBe("error=limited&retry=1440");
    expect(await pending()).toEqual([]);
    expect(await mailed()).toEqual([]);
  });

  it("counts each inviting account alone: another member of the organization keeps its own count", async () => {
    subscribe("premium");
    limits.value = limitsOf({ RATE_LIMIT_INVITATION: "1/3600" });
    expect(landing(await inviting({ email: "a@example.com", role: "VIEWER" }))).toBe("notice=invited");
    expect(landing(await inviting({ email: "b@example.com", role: "VIEWER" }))).toBe("error=limited&retry=60");
    // The wait is whole minutes, rounded up: 3570 seconds read as 60, 30 as 1.
    deps.clock.advanceSeconds(30);
    expect(landing(await inviting({ email: "b@example.com", role: "VIEWER" }))).toBe("error=limited&retry=60");
    deps.clock.advanceSeconds(3540);
    expect(landing(await inviting({ email: "b@example.com", role: "VIEWER" }))).toBe("error=limited&retry=1");
    await signInAs("ADMIN");
    expect(landing(await inviting({ email: "b@example.com", role: "VIEWER" }))).toBe("notice=invited");
    expect(await pending()).toEqual(["a@example.com VIEWER", "b@example.com VIEWER"]);
  });

  it("fails closed as unavailable, never the limiter's text, keeping and mailing nothing", async () => {
    const broken = new InMemoryRateLimitStore();
    broken.hit = () => Promise.reject(new AppError("INTERNAL_ERROR", "The rate-limit hit returned no row"));
    limits.value = limitsOf({}, broken);
    expect(landing(await inviting({ email: "a@example.com", role: "VIEWER" }))).toBe("error=unavailable");
    const logged: unknown[] = [];
    const log = { error: (message: string, fields?: unknown) => logged.push({ message, fields }) };
    expect(await countInvitation("user-1", log)).toEqual({ error: "unavailable" });
    limits.value = undefined;
    expect(landing(await inviting({ email: "a@example.com", role: "VIEWER" }))).toBe("error=unavailable");
    expect(await countInvitation("user-1", log)).toEqual({ error: "unavailable" });
    expect(logged).toEqual([
      { message: "An invitation could not be counted", fields: { code: "INTERNAL_ERROR" } },
      { message: "An invitation could not be counted", fields: { code: "UNEXPECTED" } },
    ]);
    expect(await pending()).toEqual([]);
    expect(await mailed()).toEqual([]);
  });
});

describe("cancelling", () => {
  async function invited(email: string, role: Role): Promise<string> {
    await inviting({ email, role });
    const invitation = (await deps.repos.invitations.listByOrganization(orgId)).find((i) => i.email === email);
    return invitation!.id;
  }

  it("revokes the invitation, audits it and frees its seat", async () => {
    const id = await invited("gone@example.com", "MANAGER");
    await invited("kept@example.com", "VIEWER");
    expect(landing(await cancelling(id))).toBe("notice=cancelled");
    expect(await pending()).toEqual(["kept@example.com VIEWER"]);
    expect(deps.repos.auditLogs.all().filter(({ action }) => action === "invitation.revoked")).toHaveLength(1);
    expect(landing(await inviting({ email: "next@example.com", role: "VIEWER" }))).toBe("notice=invited");
  });

  it("refuses an ADMIN cancelling an ADMIN's invitation", async () => {
    subscribe("premium");
    const id = await invited("boss@example.com", "ADMIN");
    await signInAs("ADMIN");
    expect(landing(await cancelling(id))).toBe("error=may-not-cancel");
    expect(await pending()).toEqual(["boss@example.com ADMIN"]);
  });

  it("finds no invitation that is gone, unknown, or another organization's", async () => {
    const id = await invited("a@example.com", "VIEWER");
    expect(landing(await cancelling(id))).toBe("notice=cancelled");
    expect(landing(await cancelling(id))).toBe("error=gone");
    expect(landing(await cancelling("inv_unknown"))).toBe("error=gone");
    const other = await invited("b@example.com", "VIEWER");
    const { organization } = await new OrganizationService(deps).createOrganization(
      (await auth.login("owner@example.com", PASSWORD)).session.userId,
      { name: "Elsewhere" },
    );
    const elsewhere = await cancelling(other, organization.id);
    expect(pathOf(elsewhere).searchParams.get("error")).toBe("gone");
    expect(await pending()).toEqual(["b@example.com VIEWER"]);
  });

  it("logs a failure by its code alone, and says to check the list", async () => {
    const id = await invited("a@example.com", "VIEWER");
    vi.spyOn(deps.repos.invitations, "revoke").mockRejectedValue(new Error(`lost a@example.com ${id}`));
    const logged: unknown[] = [];
    const outcome = await cancelMemberInvitation(
      (await auth.login("owner@example.com", PASSWORD)).session.userId,
      orgId,
      id,
      { error: (message, fields) => logged.push({ message, fields }) },
    );
    expect(outcome).toEqual({ error: "cancel-failed" });
    expect(logged).toEqual([{ message: "An invitation could not be cancelled", fields: { code: "UNEXPECTED" } }]);
    expect(await pending()).toEqual(["a@example.com VIEWER"]);
  });

  it.each([
    ["no origin", {}],
    ["another site", { origin: "https://evil.example.net" }],
  ])("refuses a post from %s before reading anything", async (_what, headers) => {
    const id = await invited("a@example.com", "VIEWER");
    expect((await cancelling(id, orgId, headers)).status).toBe(403);
    expect(await pending()).toEqual(["a@example.com VIEWER"]);
  });

  it("sends a signed-out visitor to sign in, cancelling nothing", async () => {
    const id = await invited("a@example.com", "VIEWER");
    cookie.value = undefined;
    const response = await cancelling(id);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
    expect(await pending()).toEqual(["a@example.com VIEWER"]);
  });
});

describe("the invitation cancel limit per account (ADR-0233)", () => {
  async function invited(email: string): Promise<string> {
    expect(landing(await inviting({ email, role: "VIEWER" }))).toBe("notice=invited");
    return (await deps.repos.invitations.listByOrganization(orgId)).find((i) => i.email === email)!.id;
  }
  const revoked = () => deps.repos.auditLogs.all().filter(({ action }) => action === "invitation.revoked").length;

  it("refuses an account's 51st cancellation of the day, failed ones counted, cancelling nothing", async () => {
    const warn = vi.fn();
    limits.value = new WebRateLimits(
      new InMemoryRateLimitStore(),
      { ...RATE_LIMIT_DEFAULTS, SESSION_SECRET: "x".repeat(32) },
      { warn },
    );
    const first = await invited("one@example.com");
    const kept = await invited("two@example.com");
    expect(landing(await cancelling(first))).toBe("notice=cancelled");
    for (let i = 1; i < 50; i += 1) expect(landing(await cancelling(first))).toBe("error=gone");
    expect(landing(await cancelling(kept))).toBe("error=cancel-limited&retry=1440");
    expect(await pending()).toEqual(["two@example.com VIEWER"]);
    expect(revoked()).toBe(1);
    expect(warn.mock.calls).toEqual([
      [
        "An attempt was refused by a rate limit",
        { code: "RATE_LIMITED", action: "INVITATION_CANCEL", dimension: "user" },
      ],
    ]);
    // Cancelling spends no sending.
    expect(landing(await inviting({ email: "three@example.com", role: "VIEWER" }))).toBe("notice=invited");
  });

  it("counts only after the origin and the sign-in, on the action's own policy alone, each account apart", async () => {
    const store = new InMemoryRateLimitStore();
    limits.value = limitsOf({ RATE_LIMIT_INVITATION_CANCEL: "1/86400" }, store);
    const id = await invited("a@example.com");
    const hit = vi.spyOn(store, "hit");
    expect((await cancelling(id, orgId, {})).status).toBe(403);
    expect((await cancelling(id, orgId, { origin: "https://evil.example.net" })).status).toBe(403);
    const token = cookie.value;
    cookie.value = undefined;
    expect((await cancelling(id)).headers.get("location")).toBe("/login");
    cookie.value = token;
    expect(hit).not.toHaveBeenCalled();
    // An invitation the service cannot find is counted, then refused by it.
    expect(landing(await cancelling("inv_unknown"))).toBe("error=gone");
    expect(landing(await cancelling(id))).toBe("error=cancel-limited&retry=1440");
    expect(await pending()).toEqual(["a@example.com VIEWER"]);
    expect(hit.mock.calls.map(([policy]) => policy.name)).toEqual(["invitation-cancel.user", "invitation-cancel.user"]);
    // Another member of the organization keeps its own count.
    subscribe("premium");
    await signInAs("ADMIN");
    expect(landing(await cancelling(id))).toBe("notice=cancelled");
    expect(revoked()).toBe(1);
  });

  it("rounds the wait up to whole minutes, and the window's end lets the account through again", async () => {
    limits.value = limitsOf({ RATE_LIMIT_INVITATION_CANCEL: "1/600" });
    const first = await invited("one@example.com");
    const second = await invited("two@example.com");
    expect(landing(await cancelling(first))).toBe("notice=cancelled");
    expect(landing(await cancelling(second))).toBe("error=cancel-limited&retry=10");
    // 570 seconds read as 10 minutes, 30 as 1.
    deps.clock.advanceSeconds(30);
    expect(landing(await cancelling(second))).toBe("error=cancel-limited&retry=10");
    deps.clock.advanceSeconds(540);
    expect(landing(await cancelling(second))).toBe("error=cancel-limited&retry=1");
    deps.clock.advanceSeconds(30);
    expect(landing(await cancelling(second))).toBe("notice=cancelled");
    expect(await pending()).toEqual([]);
    expect(revoked()).toBe(2);
  });

  it("fails closed as cancel-failed, never the limiter's text, cancelling nothing, logged by its code", async () => {
    const id = await invited("a@example.com");
    const broken = new InMemoryRateLimitStore();
    broken.hit = () => Promise.reject(new AppError("INTERNAL_ERROR", "The rate-limit hit returned no row"));
    limits.value = limitsOf({}, broken);
    const lines = vi.mocked(console.log);
    lines.mockClear();
    expect(landing(await cancelling(id))).toBe("error=cancel-failed");
    const routeLines = lines.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    expect(routeLines.map(({ message, code }) => [message, code])).toEqual([
      ["An invitation cancellation could not be counted", "INTERNAL_ERROR"],
    ]);
    expect(JSON.stringify(routeLines)).not.toMatch(/rate-limit hit|a@example\.com|inv_/);
    const logged: unknown[] = [];
    const log = { error: (message: string, fields?: unknown) => logged.push({ message, fields }) };
    expect(await countInvitationCancel("user-1", log)).toEqual({ error: "cancel-failed" });
    limits.value = undefined;
    expect(landing(await cancelling(id))).toBe("error=cancel-failed");
    expect(await countInvitationCancel("user-1", log)).toEqual({ error: "cancel-failed" });
    expect(logged).toEqual([
      { message: "An invitation cancellation could not be counted", fields: { code: "INTERNAL_ERROR" } },
      { message: "An invitation cancellation could not be counted", fields: { code: "UNEXPECTED" } },
    ]);
    expect(await pending()).toEqual(["a@example.com VIEWER"]);
    expect(revoked()).toBe(0);
  });
});
