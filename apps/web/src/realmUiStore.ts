import { Debouncer } from "@tanstack/react-pacer";
import { create } from "zustand";

export const REALM_UI_PERSISTED_STATE_KEY = "t3code:realm-ui-state:v1";

interface PersistedRealmUiState {
  activeRealmId?: string | null;
  realmLastThreadByRealmId?: Record<string, string>;
  realmCollapsedSections?: Record<string, boolean>;
  realmPaneHeights?: Record<string, number>;
}

export interface RealmUiState {
  activeRealmId: string | null;
  realmLastThreadByRealmId: Record<string, string>;
  realmCollapsedSections: Record<string, boolean>;
  realmPaneHeights: Record<string, number>;
  /** Ephemeral request from right-click or Activity to expand and highlight a thread in Folders. */
  revealThreadRequest: { readonly threadKey: string; readonly nonce: number } | null;
}

const initialState: RealmUiState = {
  activeRealmId: null,
  realmLastThreadByRealmId: {},
  realmCollapsedSections: {},
  realmPaneHeights: {},
  revealThreadRequest: null,
};

function sanitizeOptionalKey(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sanitizeStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] =>
        entry[0].length > 0 && typeof entry[1] === "string" && entry[1].length > 0,
    ),
  );
}

function sanitizeBooleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => entry[0].length > 0 && typeof entry[1] === "boolean",
    ),
  );
}

function sanitizeNumberRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        (entry): entry is [string, number] =>
          entry[0].length > 0 &&
          typeof entry[1] === "number" &&
          Number.isFinite(entry[1]) &&
          entry[1] >= 48 &&
          entry[1] <= 1200,
      )
      .map(([key, height]) => [key, Math.round(height)]),
  );
}

export function parsePersistedRealmUiState(parsed: PersistedRealmUiState): RealmUiState {
  return {
    activeRealmId: sanitizeOptionalKey(parsed.activeRealmId),
    realmLastThreadByRealmId: sanitizeStringRecord(parsed.realmLastThreadByRealmId),
    realmCollapsedSections: sanitizeBooleanRecord(parsed.realmCollapsedSections),
    realmPaneHeights: sanitizeNumberRecord(parsed.realmPaneHeights),
    revealThreadRequest: null,
  };
}

function readPersistedState(): RealmUiState {
  if (typeof window === "undefined") return initialState;
  try {
    const raw = window.localStorage.getItem(REALM_UI_PERSISTED_STATE_KEY);
    if (!raw) return initialState;
    return parsePersistedRealmUiState(JSON.parse(raw) as PersistedRealmUiState);
  } catch {
    return initialState;
  }
}

function persistState(state: RealmUiState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      REALM_UI_PERSISTED_STATE_KEY,
      JSON.stringify({
        activeRealmId: state.activeRealmId,
        realmLastThreadByRealmId: state.realmLastThreadByRealmId,
        realmCollapsedSections: state.realmCollapsedSections,
        realmPaneHeights: state.realmPaneHeights,
      } satisfies PersistedRealmUiState),
    );
  } catch {}
}

const debouncedPersist = new Debouncer(persistState, { wait: 400 });

interface RealmUiStore extends RealmUiState {
  setActiveRealmId: (realmId: string | null) => void;
  recordRealmLastThread: (realmId: string, threadKey: string) => void;
  setRealmSectionCollapsed: (sectionKey: string, collapsed: boolean) => void;
  toggleRealmSectionCollapsed: (sectionKey: string, defaultCollapsed?: boolean) => void;
  setRealmPaneHeight: (paneKey: string, height: number | null) => void;
  requestRevealThreadInFolders: (threadKey: string) => void;
  clearRevealThreadRequest: () => void;
}

export const useRealmUiStore = create<RealmUiStore>((set) => ({
  ...readPersistedState(),
  setActiveRealmId: (realmId) =>
    set((state) => {
      const nextId = realmId && realmId.length > 0 ? realmId : null;
      return state.activeRealmId === nextId ? state : { ...state, activeRealmId: nextId };
    }),
  recordRealmLastThread: (realmId, threadKey) =>
    set((state) => {
      if (!realmId || !threadKey || state.realmLastThreadByRealmId[realmId] === threadKey) {
        return state;
      }
      return {
        ...state,
        realmLastThreadByRealmId: { ...state.realmLastThreadByRealmId, [realmId]: threadKey },
      };
    }),
  setRealmSectionCollapsed: (sectionKey, collapsed) =>
    set((state) => {
      if (!sectionKey || state.realmCollapsedSections[sectionKey] === collapsed) return state;
      return {
        ...state,
        realmCollapsedSections: { ...state.realmCollapsedSections, [sectionKey]: collapsed },
      };
    }),
  toggleRealmSectionCollapsed: (sectionKey, defaultCollapsed = false) =>
    set((state) => {
      if (!sectionKey) return state;
      const current =
        state.realmCollapsedSections[sectionKey] === undefined
          ? defaultCollapsed
          : Boolean(state.realmCollapsedSections[sectionKey]);
      return {
        ...state,
        realmCollapsedSections: { ...state.realmCollapsedSections, [sectionKey]: !current },
      };
    }),
  setRealmPaneHeight: (paneKey, height) =>
    set((state) => {
      if (!paneKey) return state;
      if (height === null) {
        if (!(paneKey in state.realmPaneHeights)) return state;
        const { [paneKey]: _removed, ...rest } = state.realmPaneHeights;
        return { ...state, realmPaneHeights: rest };
      }
      if (!Number.isFinite(height)) return state;
      const rounded = Math.max(48, Math.min(1200, Math.round(height)));
      if (state.realmPaneHeights[paneKey] === rounded) return state;
      return {
        ...state,
        realmPaneHeights: { ...state.realmPaneHeights, [paneKey]: rounded },
      };
    }),
  requestRevealThreadInFolders: (threadKey) =>
    set((state) => ({
      ...state,
      revealThreadRequest: {
        threadKey,
        nonce: (state.revealThreadRequest?.nonce ?? 0) + 1,
      },
    })),
  clearRevealThreadRequest: () =>
    set((state) =>
      state.revealThreadRequest === null ? state : { ...state, revealThreadRequest: null },
    ),
}));

useRealmUiStore.subscribe((state) => debouncedPersist.maybeExecute(state));

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("beforeunload", () => {
    debouncedPersist.flush();
  });
}
