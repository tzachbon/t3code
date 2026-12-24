import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  buildProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { AtomRegistry } from "effect/reactivity";

import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { useRealmDataStore } from "../realmDataStore";
import { useRealmUiStore } from "../realmUiStore";
import { environmentProjects } from "../state/projects";
import { isThreadInRealm, resolveActiveRealm, resolveRealmScopedProjectKeys } from "./realms";

/**
 * Caches the active Realm's allowed project keys so streaming thread updates do not
 * rebuild project groups on every notification check.
 */
export function createRealmNotificationFilter(
  registry: AtomRegistry.AtomRegistry,
  onScopeChange: () => void,
) {
  let dirty = true;
  let cachedRealm: ReturnType<typeof resolveActiveRealm> = null;
  let cachedScopedKeys: ReadonlySet<string> | null = null;

  const invalidate = () => {
    dirty = true;
    onScopeChange();
  };

  const ensureCache = () => {
    if (!dirty) return;
    dirty = false;
    const { realmsEnabled, realms } = useRealmDataStore.getState();
    if (!realmsEnabled) {
      cachedRealm = null;
      cachedScopedKeys = null;
      return;
    }
    const activeRealmId = useRealmUiStore.getState().activeRealmId;
    if (!activeRealmId) {
      cachedRealm = null;
      cachedScopedKeys = null;
      return;
    }
    cachedRealm = resolveActiveRealm(realms, activeRealmId);
    if (cachedRealm === null) {
      cachedScopedKeys = null;
      return;
    }
    const projectGroups = buildProjectGroups({
      projects: registry.get(environmentProjects.projectsAtom),
      groupScratchProjects: true,
      settings: selectProjectGroupingSettings(getClientSettings()),
    });
    cachedScopedKeys = resolveRealmScopedProjectKeys(
      cachedRealm,
      projectGroups.map((group) => ({
        projectKey: group.key,
        memberProjectRefs: group.memberProjectRefs,
        archived: group.archived,
      })),
    );
  };

  const unsubscribes = [
    subscribeClientSettings(invalidate),
    useRealmDataStore.subscribe(invalidate),
    registry.subscribe(environmentProjects.projectsAtom, invalidate),
  ];
  let previousRealmId = useRealmUiStore.getState().activeRealmId;
  const unsubscribeUi = useRealmUiStore.subscribe((next) => {
    if (next.activeRealmId === previousRealmId) return;
    previousRealmId = next.activeRealmId;
    invalidate();
  });

  return {
    isMuted: (
      thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId">,
    ): boolean => {
      ensureCache();
      if (cachedRealm === null) return false;
      return !isThreadInRealm(thread, cachedRealm, cachedScopedKeys);
    },
    dispose: () => {
      unsubscribeUi();
      for (const unsubscribe of unsubscribes) unsubscribe();
    },
  };
}
