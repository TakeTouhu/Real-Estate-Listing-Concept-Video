// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import {
  AssetService,
  AuthService,
  DEFAULT_UPLOAD_LIMITS,
  OrganizationService,
  PropertyService,
  StorageStandingService,
  type MediaAsset,
  type Permission,
  type Property,
  type PropertyAssignmentChoices,
  type StorageNoticeView,
} from "@app/domain";
import {
  createTestDeps,
  everyOrganizationHasAPlan,
  InMemoryMediaAssetRepository,
  InMemoryPropertyRepository,
  InMemoryStorageUsageReader,
  noLeftoverOriginal,
} from "@app/domain/testing";
import { LocalObjectStorage } from "@app/storage";

/**
 * The Property page's assignment (AT-10a, ADR-0144): an `OWNER` or `ADMIN`
 * sees the responsible user and group and a closed form that changes them,
 * carrying the assignment shown; anyone else sees neither. The page says what
 * a fixed code in its address names, and nothing else. The services are
 * stubbed: what they decide is tested with them and through the route. A
 * member holding `asset.delete` or `property.delete` sees the closed forms
 * that delete each photo, in any status, or the Property (PT-3c, ADR-0202).
 * Rendering it ends no upload left unfinished (ADR-0232, C-2), shown with the real services over in-memory rows.
 */
const ORG = "org_kanda";
const PROPERTY = "prp_harbor";

const choices = vi.hoisted(() => ({ value: null as PropertyAssignmentChoices | null, asked: [] as string[][] }));
const member = vi.hoisted(() => ({ permissions: [] as Permission[], assets: [] as MediaAsset[] }));
const storage = vi.hoisted(() => ({
  value: { notice: null, uploadBlocked: null } as StorageNoticeView,
  asked: [] as string[][],
}));
/** The signed-in member and organization, and the real services a test puts in place of the stubs. */
const live = vi.hoisted(() => ({
  userId: "usr_viewer",
  orgId: "org_kanda",
  assets: null as unknown,
  notices: null as unknown,
}));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => Promise.resolve({ user: { id: live.userId } }) }));
vi.mock("@/lib/identity", () => ({
  getIdentityServices: () => ({
    organizations: {
      listForUser: () =>
        Promise.resolve([{ organization: { id: live.orgId, name: "Studio Kanda" }, permissions: member.permissions }]),
    },
  }),
}));
vi.mock("@/lib/property", () => ({
  getPropertyServices: () => ({
    properties: {
      get: (_actor: string, _org: string, propertyId: string) =>
        Promise.resolve({ id: propertyId, name: "Harbor View", propertyType: "APARTMENT" } as Property),
      assignmentChoices: (...asked: string[]) => {
        choices.asked.push(asked);
        return Promise.resolve(choices.value);
      },
    },
    assets: live.assets ?? { list: () => Promise.resolve(member.assets), countsTowardLimit: () => false },
  }),
}));
vi.mock("@/lib/units", () => ({
  getStorageStandingService: () =>
    live.notices ?? {
      notice: (...asked: string[]) => {
        storage.asked.push(asked);
        return Promise.resolve(storage.value);
      },
    },
}));
vi.mock("./upload-panel", () => ({
  UploadPanel: ({ blocked, remainingSlots }: { blocked: string | null; remainingSlots: number }) => (
    <div data-upload-panel={String(blocked)} data-remaining={remainingSlots} />
  ),
}));

const { default: PropertyPage } = await import("./page");

const ASSIGNED: PropertyAssignmentChoices = {
  responsibleUserId: "usr_sora",
  groupId: "grp_east",
  members: [
    { userId: "usr_aiko", name: "Aiko Owner", email: "owner@example.com", role: "OWNER" },
    { userId: "usr_sora", name: "Sora Creator", email: "sora@example.com", role: "CREATOR" },
  ],
  groups: [
    { id: "grp_east", name: "East office" },
    { id: "grp_west", name: "West office" },
  ],
};

beforeEach(() => {
  choices.value = ASSIGNED;
  choices.asked = [];
  member.permissions = [];
  member.assets = [];
  storage.value = { notice: null, uploadBlocked: null };
  storage.asked = [];
  Object.assign(live, { userId: "usr_viewer", orgId: ORG, assets: null, notices: null });
});

afterEach(() => {
  cleanup();
});

async function show(query: Record<string, string | string[]> = {}, propertyId = PROPERTY): Promise<void> {
  const page = (await PropertyPage({
    params: Promise.resolve({ propertyId }),
    searchParams: Promise.resolve(query),
  })) as ReactElement;
  render(page);
}

/** The assignment form: where it posts, the assignment it carries as shown, and each list's choice and options. */
function assignmentForm(): string | null {
  const button = screen.queryByRole("button", { name: "Save assignment" });
  if (button === null) return null;
  const form = button.closest("form")!;
  const hidden = [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map(
    ({ name, value }) => `${name}=${value}`,
  );
  const lists = [...form.querySelectorAll("select")].map((list) => {
    const label = form.querySelector(`label[for="${list.id}"]`)?.textContent;
    const options = [...list.options].map(({ value, textContent }) => `${textContent} = ${value}`);
    return `${label} [${list.name}: ${list.value}] ${options.join(" | ")}`;
  });
  return [`${form.getAttribute("method")} ${form.getAttribute("action")}`, ...hidden, ...lists].join("\n");
}

describe("the Property page's assignment", () => {
  it("shows an owner or admin the assignment, and a closed form that carries it as shown", async () => {
    await show();
    expect(choices.asked).toEqual([["usr_viewer", ORG, PROPERTY]]);
    expect(screen.getByRole("heading", { name: "Assignment" })).toBeTruthy();
    expect(screen.getByText("Responsible user: Sora Creator · sora@example.com · Creator")).toBeTruthy();
    expect(screen.getByText("Group: East office")).toBeTruthy();
    expect(screen.getByText("Change assignment…", { selector: "summary" })).toBeTruthy();
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
    expect(assignmentForm()).toBe(
      [
        `post /api/organizations/${ORG}/properties/${PROPERTY}/assignment`,
        "shownResponsibleUserId=usr_sora",
        "shownGroupId=grp_east",
        "Responsible user [responsibleUserId: usr_sora] None =  | " +
          "Aiko Owner · owner@example.com · Owner = usr_aiko | " +
          "Sora Creator · sora@example.com · Creator = usr_sora",
        "Group [groupId: grp_east] None =  | East office = grp_east | West office = grp_west",
      ].join("\n"),
    );
  });

  it("says none for an unset assignment, and the form carries none as shown", async () => {
    choices.value = { ...ASSIGNED, responsibleUserId: null, groupId: null, members: [], groups: [] };
    await show();
    expect(screen.getByText("Responsible user: None")).toBeTruthy();
    expect(screen.getByText("Group: None")).toBeTruthy();
    expect(assignmentForm()).toBe(
      [
        `post /api/organizations/${ORG}/properties/${PROPERTY}/assignment`,
        "shownResponsibleUserId=",
        "shownGroupId=",
        "Responsible user [responsibleUserId: ] None = ",
        "Group [groupId: ] None = ",
      ].join("\n"),
    );
  });

  it("names a member without an address by name and role", async () => {
    choices.value = {
      ...ASSIGNED,
      members: [{ userId: "usr_sora", name: "Sora Creator", email: null, role: "CREATOR" }],
    };
    await show();
    expect(screen.getByText("Responsible user: Sora Creator · Creator")).toBeTruthy();
  });

  it("shows anyone else neither the assignment nor the form", async () => {
    choices.value = null;
    await show();
    expect(screen.getByRole("heading", { name: "Harbor View" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Assignment" })).toBeNull();
    expect(assignmentForm()).toBeNull();
  });

  it("encodes the Property's id in the form's address", async () => {
    await show({}, "prp a/b");
    expect(assignmentForm()?.split("\n")[0]).toBe(`post /api/organizations/${ORG}/properties/prp%20a%2Fb/assignment`);
  });

  it.each([
    ["notice", "assignment-saved", "status", "The responsible user and group were saved."],
    ["notice", "assignment-unchanged", "status", "Nothing changed: that is the Property's assignment already."],
    ["error", "property-gone", "alert", "That Property no longer exists."],
    [
      "error",
      "responsible-user-gone",
      "alert",
      "That person can no longer be made responsible: they left the organization or now handle its billing.",
    ],
    ["error", "assignment-group-gone", "alert", "That group no longer exists."],
    [
      "error",
      "assignment-changed",
      "alert",
      "Someone changed this Property's assignment meanwhile. Check it below and try again.",
    ],
    [
      "error",
      "may-not-assign",
      "alert",
      "Only an Owner or an Admin can change a Property's responsible user and group.",
    ],
    ["error", "assign-failed", "alert", "Something went wrong. Check below whether the assignment was saved."],
  ] as const)("says what %s=%s names", async (key, code, role, sentence) => {
    await show({ [key]: code });
    expect(screen.getByRole(role).textContent).toBe(sentence);
  });

  it.each([
    ["an unknown code", { error: "<b>Stolen</b>" }],
    ["a name every object inherits", { notice: "constructor" }],
    ["a repeated code", { notice: ["assignment-saved", "assignment-saved"] }],
  ])("says nothing for %s", async (_what, query) => {
    await show(query);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the Property page's deletion", () => {
  const photo = (id: string, status: MediaAsset["status"]) =>
    ({ id, status, originalFilename: `${id}.jpg`, failureReason: null }) as MediaAsset;
  const forms = () =>
    [...document.querySelectorAll("form")]
      .filter((form) => form.getAttribute("action")?.endsWith("/delete"))
      .map((form) => {
        const hidden = [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')];
        return [form.getAttribute("action"), ...hidden.map(({ name, value }) => `${name}=${value}`)].join(" ");
      });

  it("offers a member with both permissions every photo in any status, and the Property", async () => {
    member.permissions = ["property.view", "asset.delete", "property.delete"];
    member.assets = [photo("ast_ready", "READY"), photo("ast_stuck", "SCANNING"), photo("ast_bad", "FAILED")];
    await show();
    expect(forms()).toEqual([
      ...["ast_ready", "ast_stuck", "ast_bad"].map(
        (id) => `/api/assets/${id}/delete organizationId=${ORG} propertyId=${PROPERTY}`,
      ),
      `/api/properties/${PROPERTY}/delete organizationId=${ORG}`,
    ]);
    expect(screen.getAllByText("Delete…", { selector: "summary" })).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Delete Harbor View" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete Harbor View" }).getAttribute("aria-describedby")).toBe(
      "delete-property-effects",
    );
    expect(document.getElementById("delete-property-effects")?.textContent).toBe(
      "Harbor View will be deleted with its photos, for everyone in the organization. Neither it nor its videos " +
        "will count toward the organization's storage. Videos not finished yet are stopped and their Units " +
        "returned. It cannot be restored.",
    );
    expect(document.querySelectorAll("details[open]")).toHaveLength(0);
  });

  it("offers each control only with its own permission, and hides a photo asked to be deleted", async () => {
    member.assets = [photo("ast_ready", "READY"), photo("ast_gone", "DELETION_PENDING")];
    await show();
    expect(forms()).toEqual([]);
    expect(screen.queryByText("ast_gone.jpg", { exact: false })).toBeNull();
    cleanup();
    member.permissions = ["asset.delete"];
    await show();
    expect(forms()).toEqual([`/api/assets/ast_ready/delete organizationId=${ORG} propertyId=${PROPERTY}`]);
  });

  it.each([
    [
      "notice",
      "photo-deleted",
      "status",
      "The photo was deleted. It no longer counts toward the organization's storage.",
    ],
    ["error", "photo-gone", "alert", "That photo no longer exists."],
    ["error", "may-not-delete-photo", "alert", "Your role cannot delete this Property's photos."],
    ["error", "delete-photo-failed", "alert", "Something went wrong. Check below whether the photo was deleted."],
    ["error", "may-not-delete-property", "alert", "Your role cannot delete this Property."],
    ["error", "delete-property-failed", "alert", "Something went wrong. The Property may not have been deleted."],
  ] as const)("says what %s=%s names", async (key, code, role, sentence) => {
    await show({ [key]: code });
    expect(screen.getByRole(role).textContent).toBe(sentence);
  });
});

/** The organization's notice above the upload panel, and the panel blocked as the page read it (PT-5c). */
describe("the Property page's storage notice", () => {
  const shown = () =>
    [...document.querySelectorAll("[data-storage-notice], [data-upload-panel]")].map(
      (node) => node.textContent || `panel blocked ${node.getAttribute("data-upload-panel")}`,
    );

  it.each([
    ["WARN_80", null, "This organization has used 80% of its storage."],
    ["WARN_90", null, "This organization has used 90% of its storage. New uploads and new videos stop at 100%."],
    [
      "FULL",
      "STORAGE_FULL",
      "This organization's storage is full. New uploads and new videos are refused until space is freed.",
    ],
  ] as const)("shows %s above the panel, blocked %s", async (notice, uploadBlocked, sentence) => {
    storage.value = { notice, uploadBlocked };
    await show();
    expect(storage.asked).toEqual([["usr_viewer", ORG]]);
    expect(shown()).toEqual([sentence, `panel blocked ${uploadBlocked}`]);
  });

  it("shows no notice where none reaches the member, and blocks the panel with no plan", async () => {
    await show();
    expect(shown()).toEqual(["panel blocked null"]);
    cleanup();
    storage.value = { notice: null, uploadBlocked: "NO_PLAN" };
    await show();
    expect(shown()).toEqual(["panel blocked NO_PLAN"]);
  });
});

/** A photo left `SCANNING` past the age stays as it is on a render; only an upload request ends it (C-2, C-7). */
describe("the Property page and a photo left unfinished (ADR-0232)", () => {
  it("writes nothing: no abandonment, the row unchanged, no entry, and the photo still holds its place", async () => {
    const deps = createTestDeps();
    const owner = await new AuthService(deps, { sessionTtlSeconds: 3600 }).register({
      ...{ email: "o@e.com", password: "password-123456", name: "Owner" },
    });
    const { organization } = await new OrganizationService(deps).createOrganization(owner.id, { name: "Kanda" });
    const assetRepo = new InMemoryMediaAssetRepository(deps.clock);
    const propertyRepo = new InMemoryPropertyRepository(deps.clock, deps.repos, assetRepo);
    assetRepo.abandonWith({ auditLogs: deps.repos.auditLogs, properties: propertyRepo });
    const assets = new AssetService({
      ...{ identity: deps, properties: propertyRepo, assets: assetRepo, clock: deps.clock, ids: deps.ids },
      storage: new LocalObjectStorage({ secret: "property-page-test-signing-secret" }),
      scanner: { scan: () => Promise.reject(new Error("a render scans nothing")) },
      images: { process: () => Promise.reject(new Error("a render processes nothing")) },
      ...{ subscriptions: everyOrganizationHasAPlan(), log: noLeftoverOriginal, abandonAfterSeconds: 900 },
    });
    const usage = new InMemoryStorageUsageReader(assetRepo, propertyRepo);
    const notices = new StorageStandingService({ identity: deps, subscriptions: everyOrganizationHasAPlan(), usage });
    const { clock, ids } = deps;
    const properties = new PropertyService({ identity: deps, properties: propertyRepo, clock, ids });
    const property = await properties.create(owner.id, {
      ...{ organizationId: organization.id, name: "Harbor View", propertyType: "APARTMENT", rightsConfirmed: true },
    });
    const input = { organizationId: organization.id, propertyId: property.id, declaredSizeBytes: 2_048 };
    const { asset } = await assets.requestUpload(owner.id, { ...input, originalFilename: "left.jpg" });
    assetRepo.restore(new Map([...assetRepo.snapshot(), [asset.id, { ...asset, status: "SCANNING" as const }]]));
    deps.clock.advanceSeconds(900 + 60);
    const before = await assetRepo.findById(organization.id, asset.id);
    const abandon = vi.spyOn(assetRepo, "abandonStale");
    Object.assign(live, { userId: owner.id, orgId: organization.id, assets, notices });
    member.permissions = ["property.view", "asset.upload"];

    await show({}, property.id);

    expect(abandon).not.toHaveBeenCalled();
    expect(await assetRepo.findById(organization.id, asset.id)).toEqual(before);
    expect((await deps.repos.auditLogs.listByOrganization(organization.id)).map((e) => e.action)).not.toContain(
      "asset.failed",
    );
    expect(screen.getByText("left.jpg", { exact: false }).closest("li")?.textContent).toContain("SCANNING");
    const places = DEFAULT_UPLOAD_LIMITS.maxAssetsPerProperty;
    expect(screen.getByText(`(1/${places})`)).toBeTruthy();
    expect(document.querySelector("[data-upload-panel]")?.getAttribute("data-remaining")).toBe(String(places - 1));
  });
});
