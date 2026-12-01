import { beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../identity/auth-service";
import { OrganizationService } from "../identity/organization-service";
import { PermissionGrantService } from "../identity/permission-grant-service";
import { ROLES, type Role } from "../identity/roles";
import { createTestDeps, type TestDeps } from "../testing/in-memory";
import { InMemoryUnitsReader } from "../testing/in-memory-units";
import { StorageStandingService, maySeeStorageFigure, storageNoticeFor } from "./standing-service";

/**
 * The storage usage figure (PT-5a, ADR-0204): by role, to an organization's
 * `OWNER`s, `ADMIN`s and `BILLING` members (Q10, CTO call C15), never by a
 * grant; refused to a non-member; read without writing or auditing (Q13).
 */

let deps: TestDeps;
let reader: InMemoryUnitsReader;
let service: StorageStandingService;
let orgId: string;
let otherOrgId: string;
let ids: Record<Role | "outsider", string>;
let usage: Map<string, number>;
let usageReads: string[];

beforeEach(async () => {
  deps = createTestDeps();
  reader = new InMemoryUnitsReader();
  usage = new Map();
  usageReads = [];
  service = new StorageStandingService({
    identity: deps,
    subscriptions: reader,
    usage: {
      usageOf: (organizationId) => {
        usageReads.push(organizationId);
        return Promise.resolve(usage.get(organizationId) ?? 0);
      },
    },
  });
  const auth = new AuthService(deps, { sessionTtlSeconds: 3600 });
  const register = async (name: string) =>
    (await auth.register({ email: `${name}@example.com`, name, password: "password-123456" })).id;
  const owner = await register("owner");
  const organizations = new OrganizationService(deps);
  ({ organization: { id: orgId } } = await organizations.createOrganization(owner, { name: "Org A" }));
  ids = {
    OWNER: owner,
    ADMIN: await register("admin"),
    MANAGER: await register("manager"),
    CREATOR: await register("creator"),
    VIEWER: await register("viewer"),
    BILLING: await register("billing"),
    outsider: await register("outsider"),
  };
  for (const role of ["ADMIN", "MANAGER", "CREATOR", "VIEWER", "BILLING"] as const) {
    await deps.repos.memberships.create({ organizationId: orgId, userId: ids[role], role });
  }
  ({ organization: { id: otherOrgId } } = await organizations.createOrganization(ids.outsider, { name: "Org B" }));
  for (const organizationId of [orgId, otherOrgId]) {
    reader.subscriptions.set(organizationId, {
      id: `sub_${organizationId}`,
      organizationId,
      planKey: "standard",
      channel: "SALES_ASSISTED",
      anchorAt: new Date("2026-03-15T00:00:00.000Z"),
      commercialReference: "C-1",
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    });
  }
  usage.set(orgId, 41_234_567_890);
  usage.set(otherOrgId, 7);
});

describe("who sees the storage figure", () => {
  it.each([
    ["OWNER", true],
    ["ADMIN", true],
    ["BILLING", true],
    ["MANAGER", false],
    ["CREATOR", false],
    ["VIEWER", false],
  ] as const)("decides a %s by role: %s", (role, sees) => {
    expect(maySeeStorageFigure(role)).toBe(sees);
  });

  it("names every role", () => {
    expect(ROLES.filter(maySeeStorageFigure)).toEqual(["OWNER", "ADMIN", "BILLING"]);
  });

  it.each(["OWNER", "ADMIN", "BILLING"] as const)("shows a %s the usage, the cap and the level", async (role) => {
    expect(await service.standing(ids[role], orgId)).toEqual({
      kind: "STANDING",
      standing: "WARN_80",
      usedBytes: 41_234_567_890,
      capBytes: 50_000_000_000,
    });
    expect(usageReads).toEqual([orgId]);
  });

  it.each(["MANAGER", "CREATOR", "VIEWER"] as const)("shows a %s nothing, and reads nothing", async (role) => {
    expect(await service.standing(ids[role], orgId)).toEqual({ kind: "HIDDEN" });
    expect(usageReads).toEqual([]);
  });

  it.each([
    ["CREATOR", "billing.view"],
    ["MANAGER", "billing.view"],
    ["VIEWER", "billing.view"],
    ["VIEWER", "unit.view"],
  ] as const)("shows a %s granted %s nothing: a grant is not a role", async (role, permission) => {
    await new PermissionGrantService(deps).grant(ids.OWNER, orgId, ids[role], permission);
    expect(await service.standing(ids[role], orgId)).toEqual({ kind: "HIDDEN" });
    expect(usageReads).toEqual([]);
  });

  it("refuses a user who is not a member", async () => {
    await expect(service.standing(ids.outsider, orgId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(usageReads).toEqual([]);
  });

  it("gives a member of one organization nothing of another's", async () => {
    await expect(service.standing(ids.OWNER, otherOrgId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await service.standing(ids.outsider, otherOrgId)).toMatchObject({ usedBytes: 7 });
    expect(usageReads).toEqual([otherOrgId]);
  });
});

describe("the storage figure", () => {
  it("says there is no plan when there is no subscription, without reading usage", async () => {
    reader.subscriptions.delete(orgId);
    expect(await service.standing(ids.OWNER, orgId)).toEqual({ kind: "NO_PLAN" });
    expect(usageReads).toEqual([]);
  });

  it("counts a plan from its row, before it starts, as uploads do (Q1)", async () => {
    deps.clock.set(new Date("2026-03-01T00:00:00.000Z"));
    expect(await service.standing(ids.BILLING, orgId)).toMatchObject({ kind: "STANDING", usedBytes: 41_234_567_890 });
  });

  it.each([
    ["premium", 200_000_000_000],
    ["enterprise", 500_000_000_000],
  ] as const)("uses the %s plan's cap from the catalog", async (planKey, capBytes) => {
    const subscription = reader.subscriptions.get(orgId);
    if (subscription === undefined) throw new Error("expected a subscription");
    reader.subscriptions.set(orgId, { ...subscription, planKey });
    expect(await service.standing(ids.OWNER, orgId)).toMatchObject({ standing: "UNDER", capBytes });
  });

  it.each([
    [49_999_999_999, "WARN_90"],
    [50_000_000_000, "FULL"],
    [51_300_000_000, "FULL"],
  ] as const)("is the uploads' own level at %i bytes: %s", async (usedBytes, standing) => {
    usage.set(orgId, usedBytes);
    expect(await service.standing(ids.ADMIN, orgId)).toMatchObject({ standing, usedBytes });
  });

  it("writes and audits nothing", async () => {
    const before = deps.repos.auditLogs.all().length;
    await service.standing(ids.OWNER, orgId);
    await service.standing(ids.CREATOR, orgId);
    expect(deps.repos.auditLogs.all()).toHaveLength(before);
  });
});

describe("the storage notices (PT-5c)", () => {
  const LEVELS = [
    ["below 80%", 39_999_999_999],
    ["at 80%", 40_000_000_000],
    ["at 90%", 45_000_000_000],
    ["full", 50_000_000_000],
  ] as const;
  const seen = async (role: Role) => {
    const shown = [];
    for (const [, used] of LEVELS) {
      usage.set(orgId, used);
      shown.push(await service.notice(ids[role], orgId));
    }
    return shown;
  };
  const none = { notice: null, uploadBlocked: null };

  it.each(["OWNER", "ADMIN"] as const)("shows an %s every level, by role", async (role) => {
    expect(await seen(role)).toEqual([
      none,
      { notice: "WARN_80", uploadBlocked: null },
      { notice: "WARN_90", uploadBlocked: null },
      { notice: "FULL", uploadBlocked: "STORAGE_FULL" },
    ]);
    expect(storageNoticeFor("WARN_80", role, [])).toBe("WARN_80");
  });

  it.each(["MANAGER", "CREATOR"] as const)("shows a %s, who uploads, 90%% and Full only", async (role) => {
    expect(await seen(role)).toEqual([
      none,
      none,
      { notice: "WARN_90", uploadBlocked: null },
      { notice: "FULL", uploadBlocked: "STORAGE_FULL" },
    ]);
  });

  it.each(["VIEWER", "BILLING"] as const)("shows a %s nothing, and reads no usage", async (role) => {
    expect(await seen(role)).toEqual([none, none, none, none]);
    expect(usageReads).toEqual([]);
  });

  it("shows a VIEWER granted asset.upload what an uploader sees, and no 80% notice", async () => {
    await new PermissionGrantService(deps).grant(ids.OWNER, orgId, ids.VIEWER, "asset.upload");
    expect((await seen("VIEWER")).map(({ notice }) => notice)).toEqual([null, null, "WARN_90", "FULL"]);
  });

  it("blocks an uploader's panel with no plan, reading no usage, and tells no one else", async () => {
    reader.subscriptions.delete(orgId);
    for (const role of ["OWNER", "ADMIN", "MANAGER", "CREATOR"] as const) {
      expect(await service.notice(ids[role], orgId)).toEqual({ notice: null, uploadBlocked: "NO_PLAN" });
    }
    expect(await service.notice(ids.VIEWER, orgId)).toEqual(none);
    expect(usageReads).toEqual([]);
  });

  it("refuses a non-member and another organization's member, writing and auditing nothing", async () => {
    const before = deps.repos.auditLogs.all().length;
    await expect(service.notice(ids.outsider, orgId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service.notice(ids.OWNER, otherOrgId)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(usageReads).toEqual([]);
    await service.notice(ids.CREATOR, orgId);
    expect(deps.repos.auditLogs.all()).toHaveLength(before);
  });
});
