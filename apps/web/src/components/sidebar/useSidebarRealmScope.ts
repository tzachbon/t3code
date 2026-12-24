import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useGT } from "gt-react";
import { useEffect } from "react";

import {
  findRealmContainingThread,
  isThreadInRealm,
  patchThreadFolderOverride,
  resolveActiveRealm,
  resolveRealmScopedProjectKeys,
} from "../../lib/realms";
import type { RealmConfig } from "../../lib/realmSchema";
import { updateRealmData, useRealmDataStore } from "../../realmDataStore";
import { useRealmUiStore } from "../../realmUiStore";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";

function threadKeyOf(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function useSidebarRealmScope(projectGroups: ReadonlyArray<SidebarProjectSnapshot>) {
  const gt = useGT();
  const realmsEnabled = useRealmDataStore((data) => data.realmsEnabled);
  const virtualFoldersEnabled = useRealmDataStore((data) => data.virtualFoldersEnabled);
  const realms = useRealmDataStore((data) => data.realms);
  const realmDefaultFolders = useRealmDataStore((data) => data.realmDefaultFolders);
  const realmDefaultThreadOverrides = useRealmDataStore((data) => data.realmDefaultThreadOverrides);
  const activeRealmId = useRealmUiStore((store) => store.activeRealmId);
  const activitySettledExpanded = useRealmUiStore(
    (store) =>
      !store.realmCollapsedSections["activity"] &&
      store.realmCollapsedSections["activity:settled"] === false,
  );

  const activeRealm = realmsEnabled ? resolveActiveRealm(realms, activeRealmId) : null;
  const activeRealmScopedProjectKeys = realmsEnabled
    ? resolveRealmScopedProjectKeys(activeRealm, projectGroups)
    : null;
  const activeFolders = activeRealm !== null ? (activeRealm.folders ?? []) : realmDefaultFolders;
  const activeThreadOverrides =
    activeRealm !== null ? (activeRealm.threadOverrides ?? {}) : realmDefaultThreadOverrides;

  const getThreadFolderMoveTargets = (threadKey: string) => {
    if (!virtualFoldersEnabled || activeFolders.length === 0) return null;
    const hasOverride = Object.hasOwn(activeThreadOverrides, threadKey);
    const currentOverride = hasOverride ? activeThreadOverrides[threadKey] : undefined;
    return [
      { id: "default", label: gt`Project default`, checked: !hasOverride },
      { id: "root", label: gt`Root (no folder)`, checked: hasOverride && currentOverride === null },
      ...activeFolders.map((folder) => ({
        id: folder.id,
        label: folder.name,
        checked: hasOverride && currentOverride === folder.id,
      })),
    ];
  };

  const moveThreadToFolder = (threadKey: string, targetId: string) => {
    const target = targetId === "default" ? "default" : targetId === "root" ? null : targetId;
    updateRealmData(
      patchThreadFolderOverride(
        {
          activeRealmId: activeRealm?.id ?? null,
          realms,
          defaultThreadOverrides: realmDefaultThreadOverrides,
        },
        threadKey,
        target,
      ),
    );
  };

  return {
    realmsEnabled,
    virtualFoldersEnabled,
    realms,
    activeRealm,
    activeFolders,
    activeRealmScopedProjectKeys,
    activitySettledExpanded,
    getThreadFolderMoveTargets,
    moveThreadToFolder,
  };
}

export function useSidebarRealmRouteSync(input: {
  readonly realmsEnabled: boolean;
  readonly realms: ReadonlyArray<RealmConfig>;
  readonly activeRealm: RealmConfig | null;
  readonly activeRealmScopedProjectKeys: ReadonlySet<string> | null;
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly routeRowThreadKey: string | null;
  readonly revealWidensScope: boolean;
  readonly allProjectsReady: boolean;
}) {
  const setActiveRealmId = useRealmUiStore((store) => store.setActiveRealmId);
  const recordRealmLastThread = useRealmUiStore((store) => store.recordRealmLastThread);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switches active realm when route navigation reveals a thread outside the current realm
  useEffect(() => {
    if (
      !input.revealWidensScope ||
      !input.realmsEnabled ||
      !input.allProjectsReady ||
      input.activeRealm === null ||
      input.routeRowThreadKey === null
    ) {
      return;
    }
    const targetThread = input.threads.find(
      (candidate) => threadKeyOf(candidate) === input.routeRowThreadKey,
    );
    if (!targetThread) return;
    if (isThreadInRealm(targetThread, input.activeRealm, input.activeRealmScopedProjectKeys)) {
      return;
    }
    const containing = findRealmContainingThread(input.realms, targetThread, input.projectGroups);
    setActiveRealmId(containing?.id ?? null);
  }, [
    input.activeRealm,
    input.activeRealmScopedProjectKeys,
    input.allProjectsReady,
    input.projectGroups,
    input.realms,
    input.realmsEnabled,
    input.revealWidensScope,
    input.routeRowThreadKey,
    input.threads,
    setActiveRealmId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- remembers the last visited thread per realm so switching back restores context
  useEffect(() => {
    if (!input.realmsEnabled || input.activeRealm === null || input.routeRowThreadKey === null) {
      return;
    }
    const currentThread = input.threads.find(
      (candidate) => threadKeyOf(candidate) === input.routeRowThreadKey,
    );
    if (!currentThread) return;
    if (
      input.activeRealmScopedProjectKeys?.has(
        `${currentThread.environmentId}:${currentThread.projectId}`,
      )
    ) {
      recordRealmLastThread(input.activeRealm.id, input.routeRowThreadKey);
    }
  }, [
    input.activeRealm,
    input.activeRealmScopedProjectKeys,
    input.realmsEnabled,
    input.routeRowThreadKey,
    input.threads,
    recordRealmLastThread,
  ]);
}
