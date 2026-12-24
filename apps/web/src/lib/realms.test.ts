import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

import { RealmFolderConfig, type RealmConfig } from "./realmSchema";

import {
  addFolderToList,
  assignProjectInFolderList,
  buildRealmHierarchyTree,
  computeInactiveRealmActivity,
  computeRealmFolderActivityCounts,
  computeRealmProjectActivityCounts,
  deleteFolderFromList,
  findThreadHierarchyPath,
  moveFolderInList,
  moveProjectBetweenRealms,
  moveProjectKeyRelative,
  partitionProjectsByRealmMembership,
  partitionRealmActivityThreads,
  patchDeleteScopedFolder,
  patchReorderProject,
  patchReorderThread,
  patchScopedFolders,
  patchThreadFolderOverride,
  placeFolderInList,
  placeProjectInFolderList,
  resolveRealmScopedProjectKeys,
  resolveRealmSwitchTargetThread,
  updateFolderInList,
  upsertRealm,
  type RealmProjectGroupLike,
} from "./realms";

const ENV_LOCAL = EnvironmentId.make("env-local");
const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");
const PROJ_C = ProjectId.make("proj-c");

const GROUPS: ReadonlyArray<RealmProjectGroupLike> = [
  {
    projectKey: "repo:a",
    memberProjectRefs: [{ environmentId: ENV_LOCAL, projectId: PROJ_A }],
    archived: false,
  },
  {
    projectKey: "repo:b",
    memberProjectRefs: [{ environmentId: ENV_LOCAL, projectId: PROJ_B }],
    archived: false,
  },
];

const THREE_GROUPS: ReadonlyArray<RealmProjectGroupLike> = [
  ...GROUPS,
  {
    projectKey: "repo:c",
    memberProjectRefs: [{ environmentId: ENV_LOCAL, projectId: PROJ_C }],
    archived: false,
  },
];

function makeThread(
  id: string,
  projectId: ProjectId,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: ENV_LOCAL,
    id: ThreadId.make(id),
    projectId,
    title: id,
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T10:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    lastVisitedAt: null,
    runtime: { status: "idle" },
    latestRun: null,
    pendingApprovalCount: 0,
    pendingUserInputCount: 0,
    pendingGuestRequestCount: 0,
    pendingSubagentRequest: null,
    lineage: { relationshipToParent: null, parentThreadId: null },
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("realms", () => {
  it("builds a fixed-order hierarchy independent of updatedAt", () => {
    const realm: RealmConfig = {
      id: "realm-work",
      name: "Work",
      projectKeys: ["repo:a", "repo:b"],
      folders: [
        { id: "f-core", name: "Core", projectKeys: ["repo:a"] },
        { id: "f-rel", name: "Release", parentFolderId: "f-core", projectKeys: [] },
      ],
    };

    const t1 = makeThread("t-1", PROJ_A, {
      createdAt: "2026-01-01T08:00:00.000Z",
      updatedAt: "2026-01-01T08:00:00.000Z",
    });
    const t2 = makeThread("t-2", PROJ_A, {
      createdAt: "2026-01-01T09:00:00.000Z",
      updatedAt: "2026-01-05T12:00:00.000Z",
    });

    const tree = buildRealmHierarchyTree({
      realm,
      projectGroups: GROUPS,
      openThreads: [t2, t1],
    });

    expect(tree.folders).toHaveLength(1);
    expect(tree.folders[0]?.id).toBe("f-core");
    expect(tree.folders[0]?.projects[0]?.openThreads.map((t) => t.id)).toEqual(["t-1", "t-2"]);
    expect(tree.rootProjects.map((node) => node.group.projectKey)).toEqual(["repo:b"]);
    expect(findThreadHierarchyPath(tree, `${ENV_LOCAL}:t-2`)).toEqual({
      folderIds: ["f-core"],
      projectKey: "repo:a",
      isOverrideSlice: false,
    });
  });

  it("supports virtual folders when viewing All projects (realm === null)", () => {
    const folders = addFolderToList([], { name: "Home" });
    const assigned = assignProjectInFolderList(folders, "repo:a", folders[0]!.id);
    const tree = buildRealmHierarchyTree({
      realm: null,
      defaultFolders: assigned,
      projectGroups: GROUPS,
      openThreads: [makeThread("t-1", PROJ_A)],
    });
    expect(tree.folders).toHaveLength(1);
    expect(tree.folders[0]?.projects.map((p) => p.group.projectKey)).toEqual(["repo:a"]);
    expect(tree.rootProjects.map((p) => p.group.projectKey)).toEqual(["repo:b"]);
  });

  it("partitions Activity into needsInput, working, inbox, snoozed, and settled", () => {
    const tInput = makeThread("t-input", PROJ_A, { hasPendingUserInput: true });
    const tApproval = makeThread("t-approval", PROJ_A, { hasPendingApprovals: true });
    const tWorking = makeThread("t-working", PROJ_A, {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const tInbox = makeThread("t-inbox", PROJ_A, { runtime: null });
    const tSnoozed = makeThread("t-snoozed", PROJ_A, { snoozedUntil: "2099-01-01T00:00:00.000Z" });
    const tSettled = makeThread("t-settled", PROJ_A, { settledOverride: "settled" });

    const buckets = partitionRealmActivityThreads({
      activeThreads: [tInput, tApproval, tWorking, tInbox],
      workingThreads: [],
      snoozedThreads: [tSnoozed],
      settledThreads: [tSettled],
      lastVisitedAtById: {},
    });

    expect(buckets.needsInput.map((t) => t.id)).toEqual(["t-input", "t-approval"]);
    expect(buckets.working.map((t) => t.id)).toEqual(["t-working"]);
    expect(buckets.inbox.map((t) => t.id)).toEqual(["t-inbox"]);
    expect(buckets.snoozed.map((t) => t.id)).toEqual(["t-snoozed"]);
    expect(buckets.settled.map((t) => t.id)).toEqual(["t-settled"]);
  });

  it("partitions projects into withoutRealm and inRealm with realm names", () => {
    const realms: RealmConfig[] = [
      { id: "r1", name: "Work", projectKeys: ["repo:a"] },
      { id: "r2", name: "OSS", projectKeys: ["repo:a"] },
    ];
    const result = partitionProjectsByRealmMembership(GROUPS, (group) => group.projectKey, realms);
    expect(result.withoutRealm.map((g) => g.projectKey)).toEqual(["repo:b"]);
    expect(result.inRealm).toEqual([{ item: GROUPS[0], realmNames: ["Work", "OSS"] }]);
  });

  it("picks pinned first, then remembered, then open thread when switching realms", () => {
    const realm: RealmConfig = { id: "r1", name: "Work", projectKeys: ["repo:a"] };
    const scoped = resolveRealmScopedProjectKeys(realm, GROUPS);
    const tOpen = makeThread("t-open", PROJ_A);
    const tPinned = makeThread("t-pinned", PROJ_A, { pinnedAt: "2026-01-01T10:00:00.000Z" });
    const tOther = makeThread("t-other", PROJ_B, { pinnedAt: "2026-01-01T10:00:00.000Z" });

    expect(
      resolveRealmSwitchTargetThread({
        realm,
        threads: [tOther, tOpen, tPinned],
        scopedProjectKeys: scoped,
        lastThreadByRealmId: { r1: `${ENV_LOCAL}:t-open` },
      })?.id,
    ).toBe("t-pinned");

    expect(
      resolveRealmSwitchTargetThread({
        realm,
        threads: [tOther, tOpen],
        scopedProjectKeys: scoped,
        lastThreadByRealmId: { r1: `${ENV_LOCAL}:t-open` },
      })?.id,
    ).toBe("t-open");
  });

  it("computes silent background activity only for inactive realms", () => {
    const realms: RealmConfig[] = [
      { id: "r1", name: "Work", projectKeys: ["repo:a"] },
      { id: "r2", name: "OSS", projectKeys: ["repo:b"] },
    ];
    const tWorking = makeThread("t-b", PROJ_B, {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const activity = computeInactiveRealmActivity({
      realms,
      activeRealmId: "r1",
      projectGroups: GROUPS,
      threads: [tWorking],
      lastVisitedAtById: {},
    });
    expect(activity.has("r1")).toBe(false);
    expect(activity.get("r2")).toEqual({ count: 1, dot: "working" });
  });

  it("moves projects between realms, mutates scoped folders, and nests folders without cycles", () => {
    const { realms: r1, realm } = upsertRealm([], { name: "Work", projectKeys: ["repo:a"] });
    const patch1 = patchScopedFolders(
      { activeRealmId: realm.id, realms: r1, defaultFolders: [] },
      (folders) => addFolderToList(folders, { name: "Core" }),
    );
    const r2 = patch1.realms!;
    const folderId = r2[0]!.folders![0]!.id;
    const r3 = patchScopedFolders(
      { activeRealmId: realm.id, realms: r2, defaultFolders: [] },
      (folders) => assignProjectInFolderList(folders, "repo:a", folderId),
      "repo:a",
    ).realms!;
    expect(r3[0]?.folders?.[0]?.projectKeys).toEqual(["repo:a"]);

    const r4 = [...r3, { id: "r2", name: "OSS", projectKeys: [] }];
    const moved = moveProjectBetweenRealms(r4, {
      projectKey: "repo:a",
      sourceRealmId: realm.id,
      targetRealmId: "r2",
    });
    expect(moved[0]?.projectKeys).toEqual([]);
    expect(moved[0]?.folders?.[0]?.projectKeys).toEqual([]);
    expect(moved[1]?.projectKeys).toEqual(["repo:a"]);

    const removed = moveProjectBetweenRealms(moved, {
      projectKey: "repo:a",
      sourceRealmId: "r2",
      targetRealmId: null,
    });
    expect(removed[1]?.projectKeys).toEqual([]);

    const folders = [
      { id: "f1", name: "Parent", projectKeys: [] },
      { id: "f2", name: "Child", parentFolderId: "f1", projectKeys: [] },
    ];
    expect(moveFolderInList(folders, "f1", "f2")).toBe(folders);
    expect(moveFolderInList(folders, "f2", null)[1]?.parentFolderId).toBeNull();
    expect(deleteFolderFromList(folders, "f1")[0]?.parentFolderId).toBeNull();
  });

  it("rolls up needsInput, working, and done counts recursively and updates folder icon/color", () => {
    const baseFolders = addFolderToList([], { name: "Infra", icon: "server", color: "blue" });
    const parentId = baseFolders[0]!.id;
    const withChild = addFolderToList(baseFolders, { name: "Sub", parentFolderId: parentId });
    const childId = withChild[1]!.id;
    const updated = updateFolderInList(withChild, childId, {
      name: "Home",
      icon: "home",
      color: "emerald",
    });
    const realm: RealmConfig = {
      id: "r1",
      name: "Work",
      projectKeys: ["repo:a", "repo:b"],
      folders: [
        { ...updated[0]!, projectKeys: ["repo:a"] },
        { ...updated[1]!, projectKeys: ["repo:b"] },
      ],
    };

    const tInput = makeThread("t-input", PROJ_A, { hasPendingUserInput: true });
    const tWorking = makeThread("t-working", PROJ_A, {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const tDone = makeThread("t-done", PROJ_B, {
      runtime: null,
      lastVisitedAt: "2026-01-01T09:00:00.000Z",
      latestRun: {
        status: "completed",
        completedAt: "2026-01-01T10:00:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });
    const tIdle = makeThread("t-idle", PROJ_B, {
      runtime: null,
      lastVisitedAt: "2026-01-01T11:00:00.000Z",
      latestRun: {
        status: "completed",
        completedAt: "2026-01-01T10:00:00.000Z",
      } as EnvironmentThreadShell["latestRun"],
    });

    const tree = buildRealmHierarchyTree({
      realm,
      projectGroups: GROUPS,
      openThreads: [tInput, tWorking, tDone, tIdle],
    });
    expect(tree.folders[0]?.icon).toBe("server");
    expect(tree.folders[0]?.color).toBe("blue");
    expect(tree.folders[0]?.folders[0]?.icon).toBe("home");
    expect(tree.folders[0]?.folders[0]?.color).toBe("emerald");

    expect(computeRealmProjectActivityCounts(tree.folders[0]!.projects[0]!, {})).toEqual({
      waiting: 1,
      hasNeedsInput: true,
      working: 1,
    });
    expect(computeRealmFolderActivityCounts(tree.folders[0]!, {})).toEqual({
      waiting: 3,
      hasNeedsInput: true,
      working: 1,
    });
    expect(computeRealmFolderActivityCounts(tree.folders[0]!.folders[0]!, {})).toEqual({
      waiting: 2,
      hasNeedsInput: false,
      working: 0,
    });
  });

  it("validates bounded Lucide folder icon names in RealmFolderConfig", () => {
    const isValid = Schema.is(RealmFolderConfig);
    expect(isValid({ id: "f1", name: "Core", projectKeys: [], icon: "folder-git-2" })).toBe(true);
    expect(isValid({ id: "f1", name: "Core", projectKeys: [], icon: null })).toBe(true);
    expect(isValid({ id: "f1", name: "Core", projectKeys: [], icon: "Not Valid!" })).toBe(false);
    expect(isValid({ id: "f1", name: "Core", projectKeys: [], icon: "a".repeat(65) })).toBe(false);
  });

  it("splits a project across multiple folders when individual threads are overridden", () => {
    const realm: RealmConfig = {
      id: "r1",
      name: "Work",
      projectKeys: ["repo:a", "repo:b"],
      folders: [
        { id: "f-a", name: "Folder A", projectKeys: ["repo:a"] },
        { id: "f-b", name: "Folder B", projectKeys: ["repo:b"] },
      ],
      threadOverrides: {
        [`${ENV_LOCAL}:t-2`]: "f-b",
        [`${ENV_LOCAL}:t-3`]: null,
      },
    };
    const t1 = makeThread("t-1", PROJ_A, { hasPendingUserInput: true });
    const t2 = makeThread("t-2", PROJ_A, {
      runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
    });
    const t3 = makeThread("t-3", PROJ_A);

    const tree = buildRealmHierarchyTree({
      realm,
      projectGroups: GROUPS,
      openThreads: [t1, t2, t3],
    });

    expect(tree.folders[0]?.projects.map((p) => [p.group.projectKey, p.isOverrideSlice])).toEqual([
      ["repo:a", undefined],
    ]);
    expect(tree.folders[0]?.projects[0]?.openThreads.map((t) => t.id)).toEqual(["t-1"]);

    expect(tree.folders[1]?.projects.map((p) => [p.group.projectKey, p.isOverrideSlice])).toEqual([
      ["repo:b", undefined],
      ["repo:a", true],
    ]);
    expect(tree.folders[1]?.projects[1]?.openThreads.map((t) => t.id)).toEqual(["t-2"]);

    expect(tree.rootProjects.map((p) => [p.group.projectKey, p.isOverrideSlice])).toEqual([
      ["repo:a", true],
    ]);
    expect(tree.rootProjects[0]?.openThreads.map((t) => t.id)).toEqual(["t-3"]);

    expect(findThreadHierarchyPath(tree, `${ENV_LOCAL}:t-2`)).toEqual({
      folderIds: ["f-b"],
      projectKey: "repo:a",
      isOverrideSlice: true,
    });
    expect(computeRealmFolderActivityCounts(tree.folders[0]!, {})).toEqual({
      waiting: 1,
      hasNeedsInput: true,
      working: 0,
    });
    expect(computeRealmFolderActivityCounts(tree.folders[1]!, {})).toEqual({
      waiting: 0,
      hasNeedsInput: false,
      working: 1,
    });

    const resetPatch = patchThreadFolderOverride(
      { activeRealmId: "r1", realms: [realm], defaultThreadOverrides: {} },
      `${ENV_LOCAL}:t-2`,
      "default",
    );
    expect(resetPatch.realms?.[0]?.threadOverrides).toEqual({ [`${ENV_LOCAL}:t-3`]: null });

    const delPatch = patchDeleteScopedFolder(
      { activeRealmId: "r1", realms: [realm], defaultFolders: [], defaultThreadOverrides: {} },
      "f-b",
    );
    expect(delPatch.realms?.[0]?.threadOverrides).toEqual({ [`${ENV_LOCAL}:t-3`]: null });
  });

  it("reorders projects within folders, across containers, at Realm root, and at All-projects root with no-op guards", () => {
    // Low-level relative move & no-op identity preservation
    const baseKeys = ["repo:a", "repo:b", "repo:c"];
    expect(moveProjectKeyRelative(baseKeys, "repo:c", "repo:a", "before")).toEqual([
      "repo:c",
      "repo:a",
      "repo:b",
    ]);
    expect(moveProjectKeyRelative(baseKeys, "repo:a", "repo:b", "after")).toEqual([
      "repo:b",
      "repo:a",
      "repo:c",
    ]);
    expect(moveProjectKeyRelative(baseKeys, "repo:a", "repo:b", "before")).toBe(baseKeys);
    expect(moveProjectKeyRelative(baseKeys, "repo:b", "repo:a", "after")).toBe(baseKeys);
    expect(moveProjectKeyRelative(baseKeys, "repo:a", "repo:a", "before")).toBe(baseKeys);

    // assignProjectInFolderList no-op preservation
    const twoFolders = [
      { id: "f1", name: "F1", projectKeys: ["repo:a", "repo:b"] },
      { id: "f2", name: "F2", projectKeys: ["repo:c"] },
    ];
    expect(assignProjectInFolderList(twoFolders, "repo:a", "f1")).toBe(twoFolders);
    expect(assignProjectInFolderList(twoFolders, "repo:d", null)).toBe(twoFolders);

    // Intra-folder & cross-folder exact placement
    const intra = placeProjectInFolderList(twoFolders, {
      projectKey: "repo:b",
      targetFolderId: "f1",
      targetProjectKey: "repo:a",
      placement: "before",
    });
    expect(intra[0]?.projectKeys).toEqual(["repo:b", "repo:a"]);
    const cross = placeProjectInFolderList(twoFolders, {
      projectKey: "repo:a",
      targetFolderId: "f2",
      targetProjectKey: "repo:c",
      placement: "before",
    });
    expect(cross[0]?.projectKeys).toEqual(["repo:b"]);
    expect(cross[1]?.projectKeys).toEqual(["repo:a", "repo:c"]);

    // Realm root reorder with foldered project interleaved + adjacent no-op
    const realm: RealmConfig = {
      id: "r1",
      name: "Work",
      projectKeys: ["repo:a", "repo:b", "repo:c"],
      folders: [{ id: "f1", name: "F1", projectKeys: ["repo:b"] }],
    };
    expect(
      patchReorderProject(
        {
          activeRealmId: "r1",
          realms: [realm],
          defaultFolders: [],
          defaultProjectOrder: [],
          visibleRootProjectKeys: ["repo:a", "repo:c"],
        },
        {
          projectKey: "repo:a",
          targetFolderId: null,
          targetProjectKey: "repo:c",
          placement: "before",
        },
      ),
    ).toBeNull();
    const realmRootSwap = patchReorderProject(
      {
        activeRealmId: "r1",
        realms: [realm],
        defaultFolders: [],
        defaultProjectOrder: [],
        visibleRootProjectKeys: ["repo:a", "repo:c"],
      },
      {
        projectKey: "repo:c",
        targetFolderId: null,
        targetProjectKey: "repo:a",
        placement: "before",
      },
    );
    expect(realmRootSwap?.realms?.[0]?.projectKeys).toEqual(["repo:c", "repo:a", "repo:b"]);

    // Folder -> root exact placement in All projects mode (atomic patch + offline key preserved)
    const defaultFolders = [{ id: "df1", name: "Core", projectKeys: ["repo:a"] }];
    const folderToRoot = patchReorderProject(
      {
        activeRealmId: null,
        realms: [],
        defaultFolders,
        defaultProjectOrder: ["repo:offline", "repo:b", "repo:c"],
        visibleRootProjectKeys: ["repo:b", "repo:c"],
      },
      {
        projectKey: "repo:a",
        targetFolderId: null,
        targetProjectKey: "repo:b",
        placement: "before",
      },
    );
    expect(folderToRoot).toEqual({
      realmDefaultFolders: [{ id: "df1", name: "Core", projectKeys: [] }],
      realmDefaultProjectOrder: ["repo:offline", "repo:a", "repo:b", "repo:c"],
    });

    // buildRealmHierarchyTree respects defaultProjectOrder, appends new projects, hides archived
    const archivedGroup: RealmProjectGroupLike = {
      projectKey: "repo:archived",
      memberProjectRefs: [{ environmentId: ENV_LOCAL, projectId: ProjectId.make("proj-arch") }],
      archived: true,
    };
    const orderedTree = buildRealmHierarchyTree({
      realm: null,
      defaultFolders: [],
      defaultProjectOrder: ["repo:archived", "repo:c", "repo:a"],
      projectGroups: [...THREE_GROUPS, archivedGroup],
      openThreads: [],
    });
    expect(orderedTree.rootProjects.map((node) => node.group.projectKey)).toEqual([
      "repo:c",
      "repo:a",
      "repo:b",
    ]);

    // Unknown target returns null
    expect(
      patchReorderProject(
        {
          activeRealmId: null,
          realms: [],
          defaultFolders,
          defaultProjectOrder: [],
          visibleRootProjectKeys: ["repo:b", "repo:c"],
        },
        {
          projectKey: "repo:a",
          targetFolderId: null,
          targetProjectKey: "repo:missing",
          placement: "before",
        },
      ),
    ).toBeNull();
  });

  it("reorders virtual folders manually with before/inside/after and prevents cycles", () => {
    const folders = [
      { id: "f1", name: "Alpha", projectKeys: [] },
      { id: "f2", name: "Beta", projectKeys: [] },
      { id: "f3", name: "Child", parentFolderId: "f2", projectKeys: [] },
    ];
    const reordered = placeFolderInList(folders, {
      folderId: "f2",
      targetFolderId: "f1",
      placement: "before",
    });
    expect(reordered.map((f) => f.id)).toEqual(["f2", "f1", "f3"]);

    // Promote child next to root folder f1
    const promoted = placeFolderInList(folders, {
      folderId: "f3",
      targetFolderId: "f1",
      placement: "after",
    });
    expect(promoted.map((f) => `${f.id}:${f.parentFolderId ?? "root"}`)).toEqual([
      "f1:root",
      "f3:root",
      "f2:root",
    ]);

    // Cycle prevented when dropping parent before/inside its own descendant
    expect(
      placeFolderInList(folders, { folderId: "f2", targetFolderId: "f3", placement: "before" }),
    ).toBe(folders);
    expect(
      placeFolderInList(folders, { folderId: "f2", targetFolderId: "f3", placement: "inside" }),
    ).toBe(folders);
  });

  it("reorders active threads inside projects and respects manual thread order", () => {
    const t1 = makeThread("t1", PROJ_A, { createdAt: "2026-01-01T00:00:00.000Z" });
    const t2 = makeThread("t2", PROJ_A, { createdAt: "2026-01-02T00:00:00.000Z" });
    const t3 = makeThread("t3", PROJ_A, { createdAt: "2026-01-03T00:00:00.000Z" });
    const k1 = `${ENV_LOCAL}:t1`;
    const k2 = `${ENV_LOCAL}:t2`;
    const k3 = `${ENV_LOCAL}:t3`;

    const patch = patchReorderThread(
      {
        activeRealmId: null,
        realms: [],
        defaultThreadOrder: [],
        defaultThreadOverrides: {},
      },
      {
        threadKey: k3,
        targetThreadKey: k1,
        placement: "before",
        visibleSiblingThreadKeys: [k1, k2, k3],
      },
    );
    expect(patch).toEqual({ realmDefaultThreadOrder: [k3, k1, k2] });

    const tree = buildRealmHierarchyTree({
      realm: null,
      defaultFolders: [],
      defaultThreadOrder: patch!.realmDefaultThreadOrder,
      projectGroups: GROUPS,
      openThreads: [t1, t2, t3],
    });
    const projA = tree.rootProjects.find((node) => node.group.projectKey === "repo:a");
    expect(projA?.openThreads.map((t) => t.id)).toEqual(["t3", "t1", "t2"]);
  });
});
