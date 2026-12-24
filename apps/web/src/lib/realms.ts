import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ProjectFolderDot } from "@t3tools/client-runtime/state/thread-list";
import type { ProjectIconColor, ScopedProjectRef } from "@t3tools/contracts";
import type { RealmDataPatch } from "../realmDataStore";
import type { RealmConfig, RealmFolderConfig } from "./realmSchema";

import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import { randomUUID } from "./utils";

export interface RealmProjectGroupLike {
  readonly projectKey: string;
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly archived: boolean;
}

export interface RealmHierarchyProjectNode<
  TGroup extends RealmProjectGroupLike = RealmProjectGroupLike,
  TThread extends EnvironmentThreadShell = EnvironmentThreadShell,
> {
  readonly group: TGroup;
  readonly openThreads: ReadonlyArray<TThread>;
  /** True when this project appears in this container solely for individually overridden threads. */
  readonly isOverrideSlice?: boolean;
}

export interface RealmHierarchyFolderNode<
  TGroup extends RealmProjectGroupLike = RealmProjectGroupLike,
  TThread extends EnvironmentThreadShell = EnvironmentThreadShell,
> {
  readonly id: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly color?: ProjectIconColor | null;
  readonly folders: ReadonlyArray<RealmHierarchyFolderNode<TGroup, TThread>>;
  readonly projects: ReadonlyArray<RealmHierarchyProjectNode<TGroup, TThread>>;
  readonly orphanThreads: ReadonlyArray<TThread>;
}

export interface RealmHierarchyTree<
  TGroup extends RealmProjectGroupLike = RealmProjectGroupLike,
  TThread extends EnvironmentThreadShell = EnvironmentThreadShell,
> {
  readonly folders: ReadonlyArray<RealmHierarchyFolderNode<TGroup, TThread>>;
  readonly rootProjects: ReadonlyArray<RealmHierarchyProjectNode<TGroup, TThread>>;
  readonly rootOrphanThreads: ReadonlyArray<TThread>;
}

export interface RealmThreadHierarchyPath {
  readonly folderIds: ReadonlyArray<string>;
  readonly projectKey: string;
  readonly isOverrideSlice: boolean;
}

export interface RealmActivityBuckets<
  TThread extends EnvironmentThreadShell = EnvironmentThreadShell,
> {
  readonly needsInput: ReadonlyArray<TThread>;
  readonly working: ReadonlyArray<TThread>;
  readonly inbox: ReadonlyArray<TThread>;
  readonly snoozed: ReadonlyArray<TThread>;
  readonly settled: ReadonlyArray<TThread>;
}

export interface RealmFolderActivityCounts {
  readonly waiting: number;
  readonly hasNeedsInput: boolean;
  readonly working: number;
}

export interface InactiveRealmActivity {
  readonly count: number;
  readonly dot: ProjectFolderDot;
}

export type RealmThreadActivityClass = "needsInput" | "working" | "done" | "idle";
export type RealmProjectDropPlacement = "before" | "after";
export type RealmFolderDropPlacement = "before" | "inside" | "after";

function threadStableOrderCompare(left: EnvironmentThreadShell, right: EnvironmentThreadShell) {
  const leftMs = Date.parse(left.createdAt);
  const rightMs = Date.parse(right.createdAt);
  const safeLeft = Number.isFinite(leftMs) ? leftMs : 0;
  const safeRight = Number.isFinite(rightMs) ? rightMs : 0;
  if (safeLeft !== safeRight) return safeLeft - safeRight;
  return left.id.localeCompare(right.id);
}

function threadScopedKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function projectRefKey(projectRef: ScopedProjectRef): string {
  return `${projectRef.environmentId}:${projectRef.projectId}`;
}

export function classifyRealmThreadStatus(
  thread: EnvironmentThreadShell,
  lastVisitedAtById: Readonly<Record<string, string>>,
): RealmThreadActivityClass {
  const key = threadScopedKey(thread);
  const withVisited = {
    ...thread,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, lastVisitedAtById[key]),
  };
  const status = resolveThreadListRowStatus(withVisited);
  const isWorking = isThreadWorking(thread);
  const hasActionablePlan =
    !isWorking && thread.interactionMode === "plan" && thread.hasActionableProposedPlan;

  if (
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    status === "failed" ||
    status === "limited" ||
    hasActionablePlan
  ) {
    return "needsInput";
  }
  if (status === "working" || status === "preparing" || status === "waiting" || isWorking) {
    return "working";
  }
  if (status === "ready" && hasUnseenCompletion(withVisited)) {
    return "done";
  }
  return "idle";
}

export function partitionProjectsByRealmMembership<T>(
  items: ReadonlyArray<T>,
  getProjectKey: (item: T) => string,
  realms: ReadonlyArray<RealmConfig>,
): {
  readonly withoutRealm: ReadonlyArray<T>;
  readonly inRealm: ReadonlyArray<{ readonly item: T; readonly realmNames: ReadonlyArray<string> }>;
} {
  const realmNamesByProjectKey = new Map<string, string[]>();
  for (const realm of realms) {
    for (const key of realm.projectKeys) {
      const existing = realmNamesByProjectKey.get(key);
      if (existing) {
        if (!existing.includes(realm.name)) existing.push(realm.name);
      } else {
        realmNamesByProjectKey.set(key, [realm.name]);
      }
    }
  }
  const withoutRealm: T[] = [];
  const inRealm: Array<{ readonly item: T; readonly realmNames: ReadonlyArray<string> }> = [];
  for (const item of items) {
    const names = realmNamesByProjectKey.get(getProjectKey(item));
    if (names && names.length > 0) inRealm.push({ item, realmNames: names });
    else withoutRealm.push(item);
  }
  return { withoutRealm, inRealm };
}

export function resolveActiveRealm(
  realms: ReadonlyArray<RealmConfig>,
  activeRealmId: string | null,
): RealmConfig | null {
  if (!activeRealmId) return null;
  return realms.find((realm) => realm.id === activeRealmId) ?? null;
}

export function resolveRealmScopedProjectKeys(
  realm: RealmConfig | null,
  projectGroups: ReadonlyArray<RealmProjectGroupLike>,
): ReadonlySet<string> | null {
  if (realm === null) return null;
  const allowedGroupKeys = new Set(realm.projectKeys);
  const scoped = new Set<string>();
  for (const group of projectGroups) {
    if (!allowedGroupKeys.has(group.projectKey)) continue;
    for (const ref of group.memberProjectRefs) scoped.add(projectRefKey(ref));
  }
  return scoped;
}

export function isThreadInRealm(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId">,
  realm: RealmConfig | null,
  scopedProjectKeys: ReadonlySet<string> | null,
): boolean {
  if (realm === null || scopedProjectKeys === null) return true;
  return scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`);
}

export function findRealmContainingThread(
  realms: ReadonlyArray<RealmConfig>,
  thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId">,
  projectGroups: ReadonlyArray<RealmProjectGroupLike>,
): RealmConfig | null {
  for (const realm of realms) {
    const scoped = resolveRealmScopedProjectKeys(realm, projectGroups);
    if (isThreadInRealm(thread, realm, scoped)) return realm;
  }
  return null;
}

export function buildRealmHierarchyTree<
  TGroup extends RealmProjectGroupLike,
  TThread extends EnvironmentThreadShell,
>(input: {
  readonly realm: RealmConfig | null;
  readonly defaultFolders?: ReadonlyArray<RealmFolderConfig>;
  readonly defaultProjectOrder?: ReadonlyArray<string>;
  readonly defaultThreadOverrides?: Readonly<Record<string, string | null>>;
  readonly defaultThreadOrder?: ReadonlyArray<string> | undefined;
  readonly projectGroups: ReadonlyArray<TGroup>;
  readonly openThreads: ReadonlyArray<TThread>;
}): RealmHierarchyTree<TGroup, TThread> {
  const {
    realm,
    defaultFolders,
    defaultProjectOrder,
    defaultThreadOverrides,
    defaultThreadOrder,
    projectGroups,
    openThreads,
  } = input;
  const groupByKey = new Map<string, TGroup>();
  const groupKeyByProjectRef = new Map<string, string>();
  for (const group of projectGroups) {
    groupByKey.set(group.projectKey, group);
    for (const ref of group.memberProjectRefs) {
      groupKeyByProjectRef.set(projectRefKey(ref), group.projectKey);
    }
  }

  const orderedGroups: TGroup[] = [];
  if (realm !== null) {
    const seen = new Set<string>();
    for (const projectKey of realm.projectKeys) {
      const group = groupByKey.get(projectKey);
      if (!group || seen.has(projectKey)) continue;
      seen.add(projectKey);
      orderedGroups.push(group);
    }
  } else if (defaultProjectOrder && defaultProjectOrder.length > 0) {
    const seen = new Set<string>();
    for (const projectKey of defaultProjectOrder) {
      const group = groupByKey.get(projectKey);
      if (!group || group.archived || seen.has(projectKey)) continue;
      seen.add(projectKey);
      orderedGroups.push(group);
    }
    for (const group of projectGroups) {
      if (!group.archived && !seen.has(group.projectKey)) {
        seen.add(group.projectKey);
        orderedGroups.push(group);
      }
    }
  } else {
    for (const group of projectGroups) {
      if (!group.archived) orderedGroups.push(group);
    }
  }

  const folders = realm !== null ? (realm.folders ?? []) : (defaultFolders ?? []);
  const threadOverrides =
    realm !== null ? (realm.threadOverrides ?? {}) : (defaultThreadOverrides ?? {});
  const threadOrder = realm !== null ? (realm.threadOrder ?? []) : (defaultThreadOrder ?? []);
  const threadRankByKey = new Map<string, number>(
    threadOrder.map((key, index) => [key, index] as const),
  );
  const sortThreads = (threads: ReadonlyArray<TThread>): TThread[] =>
    [...threads].sort((left, right) => {
      const leftRank = threadRankByKey.get(threadScopedKey(left));
      const rightRank = threadRankByKey.get(threadScopedKey(right));
      if (leftRank !== undefined && rightRank !== undefined && leftRank !== rightRank) {
        return leftRank - rightRank;
      }
      if (leftRank !== undefined && rightRank === undefined) return -1;
      if (leftRank === undefined && rightRank !== undefined) return 1;
      return threadStableOrderCompare(left, right);
    });
  const folderById = new Map(folders.map((folder) => [folder.id, folder] as const));
  const allowedProjectKeys = new Set(orderedGroups.map((group) => group.projectKey));

  // Resolve each project's home folder first (first claiming folder wins).
  const homeFolderByProjectKey = new Map<string, string>();
  for (const folder of folders) {
    for (const projectKey of folder.projectKeys) {
      if (!allowedProjectKeys.has(projectKey) || homeFolderByProjectKey.has(projectKey)) continue;
      homeFolderByProjectKey.set(projectKey, folder.id);
    }
  }

  const containerKeyOf = (folderId: string | null, projectKey: string) =>
    `${folderId ?? "__root__"}\0${projectKey}`;
  const threadsByContainerProject = new Map<string, TThread[]>();
  const orphanThreadsByFolder = new Map<string | null, TThread[]>();
  for (const thread of openThreads) {
    if (thread.archivedAt !== null) continue;
    const key = threadScopedKey(thread);
    const groupKey = groupKeyByProjectRef.get(`${thread.environmentId}:${thread.projectId}`);
    if (groupKey === undefined) {
      if (realm !== null) continue;
      const override = Object.hasOwn(threadOverrides, key) ? threadOverrides[key] : null;
      const effectiveFolderId =
        typeof override === "string" && folderById.has(override) ? override : null;
      const orphans = orphanThreadsByFolder.get(effectiveFolderId);
      if (orphans) orphans.push(thread);
      else orphanThreadsByFolder.set(effectiveFolderId, [thread]);
      continue;
    }
    if (!allowedProjectKeys.has(groupKey)) continue;
    const homeFolderId = homeFolderByProjectKey.get(groupKey) ?? null;
    let effectiveFolderId = homeFolderId;
    if (Object.hasOwn(threadOverrides, key)) {
      const override = threadOverrides[key];
      if (override === null) {
        effectiveFolderId = null;
      } else if (typeof override === "string" && folderById.has(override)) {
        effectiveFolderId = override;
      }
    }
    const bucketKey = containerKeyOf(effectiveFolderId, groupKey);
    const list = threadsByContainerProject.get(bucketKey);
    if (list) list.push(thread);
    else threadsByContainerProject.set(bucketKey, [thread]);
  }

  const makeProjectNode = (
    group: TGroup,
    containerFolderId: string | null,
    isOverrideSlice = false,
  ): RealmHierarchyProjectNode<TGroup, TThread> => ({
    group,
    openThreads: sortThreads(
      threadsByContainerProject.get(containerKeyOf(containerFolderId, group.projectKey)) ?? [],
    ),
    ...(isOverrideSlice ? { isOverrideSlice: true } : {}),
  });

  const childFoldersByParent = new Map<string | null, RealmFolderConfig[]>();
  for (const folder of folders) {
    const parentId =
      folder.parentFolderId &&
      folder.parentFolderId !== folder.id &&
      folderById.has(folder.parentFolderId)
        ? folder.parentFolderId
        : null;
    const list = childFoldersByParent.get(parentId);
    if (list) list.push(folder);
    else childFoldersByParent.set(parentId, [folder]);
  }

  const visitedFolders = new Set<string>();
  const buildFolderNode = (
    folder: RealmFolderConfig,
  ): RealmHierarchyFolderNode<TGroup, TThread> => {
    visitedFolders.add(folder.id);
    const childFolders = (childFoldersByParent.get(folder.id) ?? [])
      .filter((child) => !visitedFolders.has(child.id))
      .map(buildFolderNode);
    const folderProjects: RealmHierarchyProjectNode<TGroup, TThread>[] = [];
    const emittedInFolder = new Set<string>();
    for (const projectKey of folder.projectKeys) {
      if (homeFolderByProjectKey.get(projectKey) !== folder.id || emittedInFolder.has(projectKey)) {
        continue;
      }
      const group = groupByKey.get(projectKey);
      if (!group) continue;
      emittedInFolder.add(projectKey);
      folderProjects.push(makeProjectNode(group, folder.id));
    }
    // Include projects from other containers that have individually overridden threads in this folder.
    for (const group of orderedGroups) {
      if (emittedInFolder.has(group.projectKey)) continue;
      const sliceThreads = threadsByContainerProject.get(
        containerKeyOf(folder.id, group.projectKey),
      );
      if (!sliceThreads || sliceThreads.length === 0) continue;
      emittedInFolder.add(group.projectKey);
      folderProjects.push(makeProjectNode(group, folder.id, true));
    }
    return {
      id: folder.id,
      name: folder.name,
      ...(folder.icon !== undefined ? { icon: folder.icon } : {}),
      ...(folder.color !== undefined ? { color: folder.color } : {}),
      folders: childFolders,
      projects: folderProjects,
      orphanThreads: sortThreads(orphanThreadsByFolder.get(folder.id) ?? []),
    };
  };

  const rootFolders: RealmHierarchyFolderNode<TGroup, TThread>[] = [];
  for (const folder of childFoldersByParent.get(null) ?? []) {
    if (!visitedFolders.has(folder.id)) rootFolders.push(buildFolderNode(folder));
  }
  for (const folder of folders) {
    if (!visitedFolders.has(folder.id)) rootFolders.push(buildFolderNode(folder));
  }

  const rootProjects: RealmHierarchyProjectNode<TGroup, TThread>[] = [];
  for (const group of orderedGroups) {
    const isHomeAtRoot = !homeFolderByProjectKey.has(group.projectKey);
    if (isHomeAtRoot) {
      rootProjects.push(makeProjectNode(group, null));
      continue;
    }
    const rootSliceThreads = threadsByContainerProject.get(containerKeyOf(null, group.projectKey));
    if (rootSliceThreads && rootSliceThreads.length > 0) {
      rootProjects.push(makeProjectNode(group, null, true));
    }
  }

  return {
    folders: rootFolders,
    rootProjects,
    rootOrphanThreads: sortThreads(orphanThreadsByFolder.get(null) ?? []),
  };
}

export function findThreadHierarchyPath<
  TGroup extends RealmProjectGroupLike,
  TThread extends EnvironmentThreadShell,
>(
  tree: RealmHierarchyTree<TGroup, TThread>,
  targetThreadKey: string,
): RealmThreadHierarchyPath | null {
  const searchProjects = (
    projects: ReadonlyArray<RealmHierarchyProjectNode<TGroup, TThread>>,
    ancestorFolders: ReadonlyArray<string>,
  ): RealmThreadHierarchyPath | null => {
    for (const node of projects) {
      if (node.openThreads.some((thread) => threadScopedKey(thread) === targetThreadKey)) {
        return {
          folderIds: ancestorFolders,
          projectKey: node.group.projectKey,
          isOverrideSlice: Boolean(node.isOverrideSlice),
        };
      }
    }
    return null;
  };

  const searchFolder = (
    folder: RealmHierarchyFolderNode<TGroup, TThread>,
    ancestors: ReadonlyArray<string>,
  ): RealmThreadHierarchyPath | null => {
    const nextAncestors = [...ancestors, folder.id];
    const projectHit = searchProjects(folder.projects, nextAncestors);
    if (projectHit !== null) return projectHit;
    for (const child of folder.folders) {
      const childHit = searchFolder(child, nextAncestors);
      if (childHit !== null) return childHit;
    }
    return null;
  };

  for (const folder of tree.folders) {
    const hit = searchFolder(folder, []);
    if (hit !== null) return hit;
  }
  return searchProjects(tree.rootProjects, []);
}

export function partitionRealmActivityThreads<TThread extends EnvironmentThreadShell>(input: {
  readonly activeThreads: ReadonlyArray<TThread>;
  readonly workingThreads: ReadonlyArray<TThread>;
  readonly snoozedThreads: ReadonlyArray<TThread>;
  readonly settledThreads: ReadonlyArray<TThread>;
  readonly lastVisitedAtById: Readonly<Record<string, string>>;
}): RealmActivityBuckets<TThread> {
  const needsInput: TThread[] = [];
  const working: TThread[] = [];
  const inbox: TThread[] = [];
  const seen = new Set<string>();

  for (const thread of [...input.activeThreads, ...input.workingThreads]) {
    const key = threadScopedKey(thread);
    if (seen.has(key)) continue;
    seen.add(key);

    const kind = classifyRealmThreadStatus(thread, input.lastVisitedAtById);
    if (kind === "needsInput") needsInput.push(thread);
    else if (kind === "working") working.push(thread);
    else inbox.push(thread);
  }

  return {
    needsInput,
    working,
    inbox,
    snoozed: input.snoozedThreads,
    settled: input.settledThreads,
  };
}

export function computeRealmProjectActivityCounts<
  TGroup extends RealmProjectGroupLike,
  TThread extends EnvironmentThreadShell,
>(
  project: RealmHierarchyProjectNode<TGroup, TThread>,
  lastVisitedAtById: Readonly<Record<string, string>>,
): RealmFolderActivityCounts {
  let waiting = 0;
  let hasNeedsInput = false;
  let working = 0;
  const seen = new Set<string>();

  for (const thread of project.openThreads) {
    const key = threadScopedKey(thread);
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = classifyRealmThreadStatus(thread, lastVisitedAtById);
    if (kind === "working") {
      working += 1;
    } else {
      waiting += 1;
      if (kind === "needsInput") hasNeedsInput = true;
    }
  }

  return { waiting, hasNeedsInput, working };
}

export function computeRealmFolderActivityCounts<
  TGroup extends RealmProjectGroupLike,
  TThread extends EnvironmentThreadShell,
>(
  folder: RealmHierarchyFolderNode<TGroup, TThread>,
  lastVisitedAtById: Readonly<Record<string, string>>,
): RealmFolderActivityCounts {
  const seen = new Set<string>();
  let waiting = 0;
  let hasNeedsInput = false;
  let working = 0;

  const countThread = (thread: TThread) => {
    const key = threadScopedKey(thread);
    if (seen.has(key)) return;
    seen.add(key);
    const kind = classifyRealmThreadStatus(thread, lastVisitedAtById);
    if (kind === "working") {
      working += 1;
    } else {
      waiting += 1;
      if (kind === "needsInput") hasNeedsInput = true;
    }
  };

  const walk = (node: RealmHierarchyFolderNode<TGroup, TThread>) => {
    for (const project of node.projects) {
      for (const thread of project.openThreads) countThread(thread);
    }
    for (const thread of node.orphanThreads) countThread(thread);
    for (const child of node.folders) walk(child);
  };

  walk(folder);
  return { waiting, hasNeedsInput, working };
}

export function resolveRealmSwitchTargetThread<TThread extends EnvironmentThreadShell>(input: {
  readonly realm: RealmConfig | null;
  readonly threads: ReadonlyArray<TThread>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly lastThreadByRealmId: Readonly<Record<string, string>>;
}): TThread | null {
  const { realm, threads, scopedProjectKeys, lastThreadByRealmId } = input;
  const candidates = threads.filter(
    (thread) => thread.archivedAt === null && isThreadInRealm(thread, realm, scopedProjectKeys),
  );
  if (candidates.length === 0) return null;

  const pinned = candidates.find((thread) => thread.pinnedAt != null);
  if (pinned) return pinned;

  const rememberedKey = realm !== null ? lastThreadByRealmId[realm.id] : undefined;
  if (rememberedKey) {
    const remembered = candidates.find((thread) => threadScopedKey(thread) === rememberedKey);
    if (remembered) return remembered;
  }

  return candidates.find((thread) => thread.settledOverride !== "settled") ?? candidates[0] ?? null;
}

export function computeInactiveRealmActivity(input: {
  readonly realms: ReadonlyArray<RealmConfig>;
  readonly activeRealmId: string | null;
  readonly projectGroups: ReadonlyArray<RealmProjectGroupLike>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly lastVisitedAtById: Readonly<Record<string, string>>;
}): Map<string, InactiveRealmActivity> {
  const result = new Map<string, InactiveRealmActivity>();
  for (const realm of input.realms) {
    if (realm.id === input.activeRealmId) continue;
    const scopedProjectKeys = resolveRealmScopedProjectKeys(realm, input.projectGroups);
    const matching = input.threads
      .filter(
        (thread) =>
          thread.archivedAt === null &&
          thread.settledOverride !== "settled" &&
          isThreadInRealm(thread, realm, scopedProjectKeys),
      )
      .map((thread) => ({
        ...thread,
        lastVisitedAt: resolveThreadLastVisitedAt(
          thread.lastVisitedAt,
          input.lastVisitedAtById[threadScopedKey(thread)],
        ),
      }));
    if (matching.length === 0) continue;
    const dot = resolveSidebarFolderDot(matching);
    if (dot === null) continue;
    const activeCount = matching.filter(
      (thread) => resolveSidebarFolderDot([thread]) !== null,
    ).length;
    if (activeCount > 0) result.set(realm.id, { count: activeCount, dot });
  }
  return result;
}

function makeRealmEntityId(prefix: string): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`;
}

function uniqueStrings(values: ReadonlyArray<string>): string[] {
  return [...new Set(values.map((v) => v.trim()).filter((v) => v.length > 0))];
}

export function upsertRealm(
  realms: ReadonlyArray<RealmConfig>,
  input: {
    readonly id?: string;
    readonly name: string;
    readonly projectKeys: ReadonlyArray<string>;
  },
): { readonly realms: ReadonlyArray<RealmConfig>; readonly realm: RealmConfig } {
  const trimmedName = input.name.trim();
  const projectKeys = uniqueStrings(input.projectKeys);
  const existing = input.id ? realms.find((realm) => realm.id === input.id) : undefined;
  if (existing) {
    const allowedSet = new Set(projectKeys);
    const updated: RealmConfig = {
      ...existing,
      name: trimmedName,
      projectKeys,
      ...(existing.folders
        ? {
            folders: existing.folders.map((folder) => ({
              ...folder,
              projectKeys: folder.projectKeys.filter((key) => allowedSet.has(key)),
            })),
          }
        : {}),
    };
    return {
      realms: realms.map((realm) => (realm.id === existing.id ? updated : realm)),
      realm: updated,
    };
  }
  const created: RealmConfig = {
    id: input.id ?? makeRealmEntityId("realm"),
    name: trimmedName,
    projectKeys,
  };
  return { realms: [...realms, created], realm: created };
}

export function deleteRealm(
  realms: ReadonlyArray<RealmConfig>,
  realmId: string,
): ReadonlyArray<RealmConfig> {
  return realms.filter((realm) => realm.id !== realmId);
}

export function moveProjectBetweenRealms(
  realms: ReadonlyArray<RealmConfig>,
  input: {
    readonly projectKey: string;
    readonly sourceRealmId: string | null;
    readonly targetRealmId: string | null;
  },
): ReadonlyArray<RealmConfig> {
  const { projectKey, sourceRealmId, targetRealmId } = input;
  if (!projectKey || sourceRealmId === targetRealmId) return realms;
  return realms.map((realm) => {
    if (realm.id === targetRealmId) {
      if (realm.projectKeys.includes(projectKey)) return realm;
      return { ...realm, projectKeys: [...realm.projectKeys, projectKey] };
    }
    if (sourceRealmId !== null && realm.id === sourceRealmId) {
      if (!realm.projectKeys.includes(projectKey)) return realm;
      return {
        ...realm,
        projectKeys: realm.projectKeys.filter((key) => key !== projectKey),
        ...(realm.folders
          ? {
              folders: realm.folders.map((folder) => ({
                ...folder,
                projectKeys: folder.projectKeys.filter((key) => key !== projectKey),
              })),
            }
          : {}),
      };
    }
    return realm;
  });
}

export function addFolderToList(
  folders: ReadonlyArray<RealmFolderConfig>,
  input: {
    readonly name: string;
    readonly parentFolderId?: string | null;
    readonly icon?: string | null;
    readonly color?: ProjectIconColor | null;
  },
): ReadonlyArray<RealmFolderConfig> {
  const name = input.name.trim();
  if (!name) return folders;
  const folder: RealmFolderConfig = {
    id: makeRealmEntityId("folder"),
    name,
    ...(input.parentFolderId ? { parentFolderId: input.parentFolderId } : {}),
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.color ? { color: input.color } : {}),
    projectKeys: [],
  };
  return [...folders, folder];
}

export function updateFolderInList(
  folders: ReadonlyArray<RealmFolderConfig>,
  folderId: string,
  input: {
    readonly name: string;
    readonly icon?: string | null;
    readonly color?: ProjectIconColor | null;
  },
): ReadonlyArray<RealmFolderConfig> {
  const name = input.name.trim();
  if (!name) return folders;
  return folders.map((folder) =>
    folder.id === folderId
      ? { ...folder, name, icon: input.icon ?? null, color: input.color ?? null }
      : folder,
  );
}

export function deleteFolderFromList(
  folders: ReadonlyArray<RealmFolderConfig>,
  folderId: string,
): ReadonlyArray<RealmFolderConfig> {
  const target = folders.find((folder) => folder.id === folderId);
  if (!target) return folders;
  const promotedParent = target.parentFolderId ?? null;
  return folders
    .filter((folder) => folder.id !== folderId)
    .map((folder) =>
      folder.parentFolderId === folderId ? { ...folder, parentFolderId: promotedParent } : folder,
    );
}

export function assignProjectInFolderList(
  folders: ReadonlyArray<RealmFolderConfig>,
  projectKey: string,
  folderId: string | null,
): ReadonlyArray<RealmFolderConfig> {
  if (!projectKey) return folders;
  if (folderId === null) {
    if (!folders.some((folder) => folder.projectKeys.includes(projectKey))) return folders;
  } else {
    const targetExists = folders.some((folder) => folder.id === folderId);
    if (!targetExists) return folders;
    const alreadyOnlyInTarget = folders.every((folder) =>
      folder.id === folderId
        ? folder.projectKeys.includes(projectKey)
        : !folder.projectKeys.includes(projectKey),
    );
    if (alreadyOnlyInTarget) return folders;
  }
  return folders.map((folder) => {
    const without = folder.projectKeys.filter((key) => key !== projectKey);
    return folder.id === folderId
      ? { ...folder, projectKeys: [...without, projectKey] }
      : { ...folder, projectKeys: without };
  });
}

function sameStringArray(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Moves `draggedKey` immediately before or after `targetKey` inside an ordered key list. */
export function moveProjectKeyRelative(
  keys: ReadonlyArray<string>,
  draggedKey: string,
  targetKey: string,
  placement: RealmProjectDropPlacement,
): ReadonlyArray<string> {
  if (!draggedKey || !targetKey || draggedKey === targetKey) return keys;
  const without = keys.filter((key) => key !== draggedKey);
  const targetIndex = without.indexOf(targetKey);
  if (targetIndex === -1) return keys;
  const insertIndex = placement === "before" ? targetIndex : targetIndex + 1;
  const next = [...without.slice(0, insertIndex), draggedKey, ...without.slice(insertIndex)];
  return sameStringArray(keys, next) ? keys : next;
}

/** Places `projectKey` before or after `targetProjectKey` inside `targetFolderId` (intra- or cross-folder). */
export function placeProjectInFolderList(
  folders: ReadonlyArray<RealmFolderConfig>,
  input: {
    readonly projectKey: string;
    readonly targetFolderId: string;
    readonly targetProjectKey: string;
    readonly placement: RealmProjectDropPlacement;
  },
): ReadonlyArray<RealmFolderConfig> {
  const { projectKey, targetFolderId, targetProjectKey, placement } = input;
  if (!projectKey || !targetProjectKey || projectKey === targetProjectKey) return folders;
  const targetFolder = folders.find((folder) => folder.id === targetFolderId);
  if (!targetFolder || !targetFolder.projectKeys.includes(targetProjectKey)) return folders;

  let changed = false;
  const next = folders.map((folder) => {
    if (folder.id === targetFolderId) {
      const reordered = moveProjectKeyRelative(
        folder.projectKeys,
        projectKey,
        targetProjectKey,
        placement,
      );
      if (reordered !== folder.projectKeys) {
        changed = true;
        return { ...folder, projectKeys: reordered };
      }
      return folder;
    }
    if (!folder.projectKeys.includes(projectKey)) return folder;
    changed = true;
    return { ...folder, projectKeys: folder.projectKeys.filter((key) => key !== projectKey) };
  });
  return changed ? next : folders;
}

function isAdjacentVisualNoOp(
  visibleSiblingKeys: ReadonlyArray<string>,
  draggedKey: string,
  targetKey: string,
  placement: RealmProjectDropPlacement,
): boolean {
  const draggedIndex = visibleSiblingKeys.indexOf(draggedKey);
  const targetIndex = visibleSiblingKeys.indexOf(targetKey);
  if (draggedIndex === -1 || targetIndex === -1) return false;
  return (
    draggedIndex === targetIndex ||
    (placement === "before" && draggedIndex === targetIndex - 1) ||
    (placement === "after" && draggedIndex === targetIndex + 1)
  );
}

/** Reorders a project relative to another project (inside a folder, at Realm root, or at All-projects root). */
export function patchReorderProject(
  scope: {
    readonly activeRealmId: string | null;
    readonly realms: ReadonlyArray<RealmConfig>;
    readonly defaultFolders: ReadonlyArray<RealmFolderConfig>;
    readonly defaultProjectOrder: ReadonlyArray<string>;
    readonly visibleRootProjectKeys: ReadonlyArray<string>;
  },
  input: {
    readonly projectKey: string;
    readonly targetFolderId: string | null;
    readonly targetProjectKey: string;
    readonly placement: RealmProjectDropPlacement;
  },
): RealmDataPatch | null {
  const { projectKey, targetFolderId, targetProjectKey, placement } = input;
  if (!projectKey || !targetProjectKey || projectKey === targetProjectKey) return null;

  if (targetFolderId !== null) {
    if (scope.activeRealmId === null) {
      const nextFolders = placeProjectInFolderList(scope.defaultFolders, {
        projectKey,
        targetFolderId,
        targetProjectKey,
        placement,
      });
      return nextFolders === scope.defaultFolders ? null : { realmDefaultFolders: nextFolders };
    }
    const activeRealm = scope.realms.find((realm) => realm.id === scope.activeRealmId);
    if (!activeRealm) return null;
    const currentFolders = activeRealm.folders ?? [];
    const nextFolders = placeProjectInFolderList(currentFolders, {
      projectKey,
      targetFolderId,
      targetProjectKey,
      placement,
    });
    if (nextFolders === currentFolders) return null;
    const nextProjectKeys = activeRealm.projectKeys.includes(projectKey)
      ? activeRealm.projectKeys
      : [...activeRealm.projectKeys, projectKey];
    return {
      realms: scope.realms.map((realm) =>
        realm.id === activeRealm.id
          ? { ...realm, projectKeys: nextProjectKeys, folders: nextFolders }
          : realm,
      ),
    };
  }

  // Dropping onto a root project (targetFolderId === null).
  if (scope.activeRealmId !== null) {
    const activeRealm = scope.realms.find((realm) => realm.id === scope.activeRealmId);
    if (!activeRealm || !activeRealm.projectKeys.includes(targetProjectKey)) return null;
    const currentFolders = activeRealm.folders ?? [];
    const nextFolders = assignProjectInFolderList(currentFolders, projectKey, null);
    const foldersChanged = nextFolders !== currentFolders;
    if (
      !foldersChanged &&
      isAdjacentVisualNoOp(scope.visibleRootProjectKeys, projectKey, targetProjectKey, placement)
    ) {
      return null;
    }
    const nextProjectKeys = moveProjectKeyRelative(
      activeRealm.projectKeys,
      projectKey,
      targetProjectKey,
      placement,
    );
    if (!foldersChanged && nextProjectKeys === activeRealm.projectKeys) return null;
    return {
      realms: scope.realms.map((realm) =>
        realm.id === activeRealm.id
          ? {
              ...realm,
              projectKeys: nextProjectKeys,
              ...(foldersChanged ? { folders: nextFolders } : {}),
            }
          : realm,
      ),
    };
  }

  // Root drop in All projects / Folders-only mode (activeRealmId === null).
  if (!scope.visibleRootProjectKeys.includes(targetProjectKey)) return null;
  const nextFolders = assignProjectInFolderList(scope.defaultFolders, projectKey, null);
  const foldersChanged = nextFolders !== scope.defaultFolders;
  if (
    !foldersChanged &&
    isAdjacentVisualNoOp(scope.visibleRootProjectKeys, projectKey, targetProjectKey, placement)
  ) {
    return null;
  }
  const baseOrder = uniqueStrings([
    ...scope.defaultProjectOrder,
    ...scope.visibleRootProjectKeys,
    projectKey,
  ]);
  const nextOrder = moveProjectKeyRelative(baseOrder, projectKey, targetProjectKey, placement);
  const orderChanged = !sameStringArray(scope.defaultProjectOrder, nextOrder);
  if (!foldersChanged && !orderChanged) return null;
  return {
    ...(foldersChanged ? { realmDefaultFolders: nextFolders } : {}),
    ...(orderChanged ? { realmDefaultProjectOrder: nextOrder } : {}),
  };
}

export function moveFolderInList(
  folders: ReadonlyArray<RealmFolderConfig>,
  folderId: string,
  nextParentFolderId: string | null,
): ReadonlyArray<RealmFolderConfig> {
  if (folderId === nextParentFolderId) return folders;
  const folderById = new Map(folders.map((folder) => [folder.id, folder] as const));
  const target = folderById.get(folderId);
  if (!target) return folders;
  if (nextParentFolderId !== null) {
    if (!folderById.has(nextParentFolderId)) return folders;
    let cursor: string | null | undefined = nextParentFolderId;
    const seen = new Set<string>();
    while (cursor) {
      if (cursor === folderId) return folders;
      if (seen.has(cursor)) break;
      seen.add(cursor);
      cursor = folderById.get(cursor)?.parentFolderId ?? null;
    }
  }
  if ((target.parentFolderId ?? null) === nextParentFolderId) return folders;
  return folders.map((folder) =>
    folder.id === folderId ? { ...folder, parentFolderId: nextParentFolderId } : folder,
  );
}

/** Places `folderId` before, inside, or after `targetFolderId` in the ordered folder list. */
export function placeFolderInList(
  folders: ReadonlyArray<RealmFolderConfig>,
  input: {
    readonly folderId: string;
    readonly targetFolderId: string;
    readonly placement: RealmFolderDropPlacement;
  },
): ReadonlyArray<RealmFolderConfig> {
  const { folderId, targetFolderId, placement } = input;
  if (!folderId || !targetFolderId || folderId === targetFolderId) return folders;
  if (placement === "inside") {
    return moveFolderInList(folders, folderId, targetFolderId);
  }
  const folderById = new Map(folders.map((folder) => [folder.id, folder] as const));
  const dragged = folderById.get(folderId);
  const target = folderById.get(targetFolderId);
  if (!dragged || !target) return folders;
  const nextParentId = target.parentFolderId ?? null;
  if (nextParentId !== null) {
    let cursor: string | null | undefined = nextParentId;
    const seen = new Set<string>();
    while (cursor) {
      if (cursor === folderId) return folders;
      if (seen.has(cursor)) break;
      seen.add(cursor);
      cursor = folderById.get(cursor)?.parentFolderId ?? null;
    }
  }
  const updatedDragged: RealmFolderConfig =
    (dragged.parentFolderId ?? null) === nextParentId
      ? dragged
      : { ...dragged, parentFolderId: nextParentId };
  const without = folders.filter((folder) => folder.id !== folderId);
  const targetIndex = without.findIndex((folder) => folder.id === targetFolderId);
  if (targetIndex === -1) return folders;
  const insertIndex = placement === "before" ? targetIndex : targetIndex + 1;
  const next = [...without.slice(0, insertIndex), updatedDragged, ...without.slice(insertIndex)];
  const unchanged =
    next.length === folders.length &&
    next.every(
      (folder, index) =>
        folder.id === folders[index]?.id &&
        (folder.parentFolderId ?? null) === (folders[index]?.parentFolderId ?? null),
    );
  return unchanged ? folders : next;
}

/** Reorders a thread relative to another thread in the active scope (optionally moving its folder override). */
export function patchReorderThread(
  scope: {
    readonly activeRealmId: string | null;
    readonly realms: ReadonlyArray<RealmConfig>;
    readonly defaultThreadOrder: ReadonlyArray<string>;
    readonly defaultThreadOverrides: Readonly<Record<string, string | null>>;
  },
  input: {
    readonly threadKey: string;
    readonly targetThreadKey: string;
    readonly placement: RealmProjectDropPlacement;
    readonly visibleSiblingThreadKeys: ReadonlyArray<string>;
    readonly targetFolderOverride?: "default" | string | null;
  },
): RealmDataPatch | null {
  const { threadKey, targetThreadKey, placement, visibleSiblingThreadKeys, targetFolderOverride } =
    input;
  if (!threadKey || !targetThreadKey || threadKey === targetThreadKey) return null;

  const activeRealm =
    scope.activeRealmId !== null
      ? (scope.realms.find((realm) => realm.id === scope.activeRealmId) ?? null)
      : null;
  if (scope.activeRealmId !== null && activeRealm === null) return null;

  const currentOrder =
    activeRealm !== null ? (activeRealm.threadOrder ?? []) : scope.defaultThreadOrder;
  const currentOverrides =
    activeRealm !== null ? (activeRealm.threadOverrides ?? {}) : scope.defaultThreadOverrides;
  const nextOverrides =
    targetFolderOverride !== undefined
      ? updateThreadOverrideMap(currentOverrides, threadKey, targetFolderOverride)
      : currentOverrides;
  const overridesChanged =
    targetFolderOverride !== undefined &&
    JSON.stringify(nextOverrides) !== JSON.stringify(currentOverrides);

  if (
    !overridesChanged &&
    isAdjacentVisualNoOp(visibleSiblingThreadKeys, threadKey, targetThreadKey, placement)
  ) {
    return null;
  }

  const baseOrder = uniqueStrings([
    ...currentOrder,
    ...visibleSiblingThreadKeys,
    threadKey,
    targetThreadKey,
  ]);
  const nextOrder = moveProjectKeyRelative(baseOrder, threadKey, targetThreadKey, placement);
  const orderChanged = !sameStringArray(currentOrder, nextOrder);
  if (!orderChanged && !overridesChanged) return null;

  if (activeRealm === null) {
    return {
      ...(orderChanged ? { realmDefaultThreadOrder: nextOrder } : {}),
      ...(overridesChanged ? { realmDefaultThreadOverrides: nextOverrides } : {}),
    };
  }
  return {
    realms: scope.realms.map((realm) =>
      realm.id === activeRealm.id
        ? {
            ...realm,
            ...(orderChanged ? { threadOrder: nextOrder } : {}),
            ...(overridesChanged ? { threadOverrides: nextOverrides } : {}),
          }
        : realm,
    ),
  };
}

/** Builds a RealmDataPatch mutating either the active Realm's folders or All-projects folders. */
export function patchScopedFolders(
  scope: {
    readonly activeRealmId: string | null;
    readonly realms: ReadonlyArray<RealmConfig>;
    readonly defaultFolders: ReadonlyArray<RealmFolderConfig>;
  },
  transform: (folders: ReadonlyArray<RealmFolderConfig>) => ReadonlyArray<RealmFolderConfig>,
  ensureProjectKey?: string,
): RealmDataPatch {
  if (scope.activeRealmId === null) {
    return { realmDefaultFolders: transform(scope.defaultFolders) };
  }
  return {
    realms: scope.realms.map((realm) => {
      if (realm.id !== scope.activeRealmId) return realm;
      const nextFolders = transform(realm.folders ?? []);
      const nextProjectKeys =
        ensureProjectKey && !realm.projectKeys.includes(ensureProjectKey)
          ? [...realm.projectKeys, ensureProjectKey]
          : realm.projectKeys;
      return { ...realm, projectKeys: nextProjectKeys, folders: nextFolders };
    }),
  };
}

function updateThreadOverrideMap(
  current: Readonly<Record<string, string | null>>,
  threadKey: string,
  target: "default" | string | null,
): Record<string, string | null> {
  if (target === "default") {
    if (!Object.hasOwn(current, threadKey)) return { ...current };
    const { [threadKey]: _removed, ...rest } = current;
    return rest;
  }
  return { ...current, [threadKey]: target };
}

function cleanupThreadOverridesOnFolderDelete(
  current: Readonly<Record<string, string | null>>,
  deletedFolderId: string,
  promotedParentId: string | null,
): Record<string, string | null> {
  const next: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(current)) {
    if (value === deletedFolderId) {
      if (promotedParentId !== null) next[key] = promotedParentId;
      continue;
    }
    next[key] = value;
  }
  return next;
}

/** Deletes a folder in the active scope and cleans up or promotes thread overrides referencing it. */
export function patchDeleteScopedFolder(
  scope: {
    readonly activeRealmId: string | null;
    readonly realms: ReadonlyArray<RealmConfig>;
    readonly defaultFolders: ReadonlyArray<RealmFolderConfig>;
    readonly defaultThreadOverrides: Readonly<Record<string, string | null>>;
  },
  folderId: string,
): RealmDataPatch {
  if (scope.activeRealmId === null) {
    const target = scope.defaultFolders.find((folder) => folder.id === folderId);
    return {
      realmDefaultFolders: deleteFolderFromList(scope.defaultFolders, folderId),
      realmDefaultThreadOverrides: cleanupThreadOverridesOnFolderDelete(
        scope.defaultThreadOverrides,
        folderId,
        target?.parentFolderId ?? null,
      ),
    };
  }
  return {
    realms: scope.realms.map((realm) => {
      if (realm.id !== scope.activeRealmId) return realm;
      const folders = realm.folders ?? [];
      const target = folders.find((folder) => folder.id === folderId);
      return {
        ...realm,
        folders: deleteFolderFromList(folders, folderId),
        ...(realm.threadOverrides
          ? {
              threadOverrides: cleanupThreadOverridesOnFolderDelete(
                realm.threadOverrides,
                folderId,
                target?.parentFolderId ?? null,
              ),
            }
          : {}),
      };
    }),
  };
}

/** Moves an individual thread to a specific virtual folder, root (`null`), or back to `"default"`. */
export function patchThreadFolderOverride(
  scope: {
    readonly activeRealmId: string | null;
    readonly realms: ReadonlyArray<RealmConfig>;
    readonly defaultThreadOverrides: Readonly<Record<string, string | null>>;
  },
  threadKey: string,
  target: "default" | string | null,
): RealmDataPatch {
  if (scope.activeRealmId === null) {
    return {
      realmDefaultThreadOverrides: updateThreadOverrideMap(
        scope.defaultThreadOverrides,
        threadKey,
        target,
      ),
    };
  }
  return {
    realms: scope.realms.map((realm) => {
      if (realm.id !== scope.activeRealmId) return realm;
      return {
        ...realm,
        threadOverrides: updateThreadOverrideMap(realm.threadOverrides ?? {}, threadKey, target),
      };
    }),
  };
}

export interface RealmFolderScopeItem {
  readonly value: string;
  readonly folder: RealmFolderConfig;
  readonly depth: number;
  readonly projectKeys: ReadonlyArray<string>;
}

/** Virtual folders as project filter entries, parents first, each covering its subfolders. */
export function buildFolderScopeItems(
  folders: ReadonlyArray<RealmFolderConfig>,
  pickableProjectKeys: ReadonlySet<string>,
): ReadonlyArray<RealmFolderScopeItem> {
  const folderIds = new Set(folders.map((folder) => folder.id));
  const childrenByParent = new Map<string | null, RealmFolderConfig[]>();
  for (const folder of folders) {
    const parentId =
      folder.parentFolderId && folderIds.has(folder.parentFolderId) ? folder.parentFolderId : null;
    const siblings = childrenByParent.get(parentId);
    if (siblings) siblings.push(folder);
    else childrenByParent.set(parentId, [folder]);
  }
  const items: RealmFolderScopeItem[] = [];
  // A project belongs to the first folder that claims it, as in the folders tree.
  const claimed = new Set<string>();
  const homeKeys = new Map(
    folders.map((folder) => {
      const keys = folder.projectKeys.filter(
        (key) => pickableProjectKeys.has(key) && !claimed.has(key),
      );
      for (const key of keys) claimed.add(key);
      return [folder.id, keys] as const;
    }),
  );
  const visit = (folder: RealmFolderConfig, depth: number): ReadonlyArray<string> => {
    const index = items.length;
    const projectKeys = [...(homeKeys.get(folder.id) ?? [])];
    for (const child of childrenByParent.get(folder.id) ?? []) {
      projectKeys.push(...visit(child, depth + 1));
    }
    // An empty folder would clear the filter instead of narrowing it.
    if (projectKeys.length > 0) {
      items.splice(index, 0, { value: `virtual-folder:${folder.id}`, folder, depth, projectKeys });
    }
    return projectKeys;
  };
  for (const folder of childrenByParent.get(null) ?? []) visit(folder, 0);
  return items;
}

/** Shift-picking a folder drops its projects when all are chosen, and adds them otherwise. */
export function toggleScopeKeys(
  current: ReadonlyArray<string>,
  keys: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const chosen = new Set(current);
  if (keys.every((key) => chosen.has(key))) {
    const removed = new Set(keys);
    return current.filter((key) => !removed.has(key));
  }
  return [...new Set([...current, ...keys])];
}
