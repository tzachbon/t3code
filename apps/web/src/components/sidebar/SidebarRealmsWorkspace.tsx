import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { THREAD_LIST_SETTLED_PAGE_COUNT } from "@t3tools/client-runtime/state/thread-list";
import type {
  ContextMenuItem,
  ContextMenuSource,
  ProjectIconColor,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { ProjectFolderDot } from "@t3tools/client-runtime/state/thread-list";
import type { RealmConfig } from "../../lib/realmSchema";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  FolderPlusIcon,
  LayersIcon,
  LocateFixedIcon,
  PencilIcon,
  PlusIcon,
} from "lucide-react";
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { updateRealmData, useRealmDataStore } from "../../realmDataStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  addFolderToList,
  assignProjectInFolderList,
  buildRealmHierarchyTree,
  computeInactiveRealmActivity,
  computeRealmFolderActivityCounts,
  computeRealmProjectActivityCounts,
  deleteRealm,
  findThreadHierarchyPath,
  moveFolderInList,
  moveProjectBetweenRealms,
  partitionRealmActivityThreads,
  patchDeleteScopedFolder,
  patchReorderProject,
  patchReorderThread,
  patchScopedFolders,
  patchThreadFolderOverride,
  placeFolderInList,
  resolveActiveRealm,
  resolveRealmScopedProjectKeys,
  resolveRealmSwitchTargetThread,
  updateFolderInList,
  upsertRealm,
  type InactiveRealmActivity,
  type RealmActivityBuckets,
  type RealmFolderActivityCounts,
  type RealmFolderDropPlacement,
  type RealmHierarchyFolderNode,
  type RealmHierarchyProjectNode,
  type RealmHierarchyTree,
  type RealmProjectDropPlacement,
} from "../../lib/realms";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useRealmUiStore } from "../../realmUiStore";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { ScrollArea } from "../ui/scroll-area";
import { RealmPaneResizeHandle } from "./RealmPaneResizeHandle";
import { RealmEditorDialog, RealmFolderDialog, RealmFolderGlyph } from "./SidebarRealmsDialogs";

const DOT_CLASS_NAME: Record<ProjectFolderDot, string> = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
};

const REALM_DRAG_MIME = "application/x-t3-realm-drag";

function folderContainsId<
  TGroup extends SidebarProjectSnapshot,
  TThread extends EnvironmentThreadShell,
>(folder: RealmHierarchyFolderNode<TGroup, TThread>, candidateId: string): boolean {
  if (folder.id === candidateId) return true;
  return folder.folders.some((child) => folderContainsId(child, candidateId));
}

type RealmDragPayload =
  | { readonly kind: "project"; readonly projectKey: string }
  | { readonly kind: "folder"; readonly folderId: string }
  | {
      readonly kind: "thread";
      readonly threadKey: string;
      readonly projectKey: string;
      readonly containerFolderId: string | null;
    };

function writeRealmDragPayload(event: DragEvent<HTMLElement>, payload: RealmDragPayload): void {
  event.dataTransfer.effectAllowed = "move";
  try {
    event.dataTransfer.setData(REALM_DRAG_MIME, JSON.stringify(payload));
    event.dataTransfer.setData(
      "text/plain",
      payload.kind === "project"
        ? payload.projectKey
        : payload.kind === "folder"
          ? payload.folderId
          : payload.threadKey,
    );
  } catch {}
}

function readRealmDragPayload(
  event: DragEvent<HTMLElement>,
  fallback: RealmDragPayload | null,
): RealmDragPayload | null {
  try {
    const raw = event.dataTransfer.getData(REALM_DRAG_MIME);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<RealmDragPayload>;
      if (parsed.kind === "project" && typeof parsed.projectKey === "string") {
        return { kind: "project", projectKey: parsed.projectKey };
      }
      if (parsed.kind === "folder" && typeof parsed.folderId === "string") {
        return { kind: "folder", folderId: parsed.folderId };
      }
      if (
        parsed.kind === "thread" &&
        typeof parsed.threadKey === "string" &&
        typeof parsed.projectKey === "string"
      ) {
        return {
          kind: "thread",
          threadKey: parsed.threadKey,
          projectKey: parsed.projectKey,
          containerFolderId:
            typeof parsed.containerFolderId === "string" ? parsed.containerFolderId : null,
        };
      }
    }
  } catch {}
  return fallback;
}

const TREE_BRANCH_CONNECTOR_CLASS =
  "relative before:pointer-events-none before:absolute before:-left-2 before:top-3.5 before:h-px before:w-1.5 before:bg-sidebar-border/70";

function RealmActivityCountBadges(props: {
  readonly counts: RealmFolderActivityCounts;
  readonly testId?: string;
  readonly className?: string;
}) {
  const gt = useGT();
  if (props.counts.waiting === 0 && props.counts.working === 0) return null;
  const labelParts = [
    props.counts.waiting > 0 ? gt`${{ count: props.counts.waiting }} waiting` : null,
    props.counts.working > 0 ? gt`${{ count: props.counts.working }} working` : null,
  ].filter((part): part is string => part !== null);

  return (
    <span
      data-testid={props.testId}
      aria-label={labelParts.join(" · ")}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-2xs font-normal tabular-nums text-sidebar-muted-foreground",
        props.className,
      )}
    >
      {props.counts.waiting > 0 ? (
        <span className="inline-flex items-center gap-0.5">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              props.counts.hasNeedsInput ? "bg-warning" : "bg-success",
            )}
          />
          <span>{props.counts.waiting}</span>
        </span>
      ) : null}
      {props.counts.working > 0 ? (
        <span className="inline-flex items-center gap-0.5">
          <span className="size-1.5 shrink-0 rounded-full bg-info" />
          <span>{props.counts.working}</span>
        </span>
      ) : null}
    </span>
  );
}

function dotPriority(dot: ProjectFolderDot): number {
  switch (dot) {
    case "attention":
      return 4;
    case "failed":
      return 3;
    case "unread":
      return 2;
    case "working":
      return 1;
  }
}

function summarizeInactiveActivity(
  activityByRealmId: ReadonlyMap<string, InactiveRealmActivity>,
): InactiveRealmActivity | null {
  let count = 0;
  let topDot: ProjectFolderDot | null = null;
  for (const entry of activityByRealmId.values()) {
    count += entry.count;
    if (topDot === null || dotPriority(entry.dot) > dotPriority(topDot)) topDot = entry.dot;
  }
  return topDot !== null && count > 0 ? { count, dot: topDot } : null;
}

function SidebarRealmsSection(props: {
  readonly realms: ReadonlyArray<RealmConfig>;
  readonly activeRealm: RealmConfig | null;
  readonly collapsed: boolean;
  readonly activityByRealmId: ReadonlyMap<string, InactiveRealmActivity>;
  readonly dragPayload: RealmDragPayload | null;
  readonly onToggleCollapsed: () => void;
  readonly onSelectRealm: (realmId: string | null) => void;
  readonly onCreateRealm: () => void;
  readonly onEditRealm: (realm: RealmConfig) => void;
  readonly onDropProjectOnRealm: (projectKey: string, targetRealmId: string | null) => void;
  readonly onRealmContextMenu: (
    realm: RealmConfig,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const summary = props.collapsed ? summarizeInactiveActivity(props.activityByRealmId) : null;
  const headerLabel =
    props.collapsed && props.activeRealm !== null
      ? gt`Realms · ${{ name: props.activeRealm.name }}`
      : gt`Realms`;
  const isDraggingProject = props.dragPayload?.kind === "project";
  const activeDropTarget = isDraggingProject ? dropTargetKey : null;

  return (
    <div data-testid="sidebar-realms-section" className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-0.5">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={!props.collapsed}
            onClick={props.onToggleCollapsed}
            accessory={
              summary ? (
                <span className="inline-flex shrink-0 items-center gap-1.5 tabular-nums">
                  <span className={cn("size-1.5 rounded-full", DOT_CLASS_NAME[summary.dot])} />
                  <span>{summary.count}</span>
                </span>
              ) : undefined
            }
          >
            {headerLabel}
          </CollapsibleSectionHeader>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`New realm`}
          onClick={props.onCreateRealm}
        >
          <PlusIcon className="size-3.5" />
        </Button>
      </div>
      {!props.collapsed ? (
        <ScrollArea
          hideScrollbars
          scrollFade
          scrollFadePadding={false}
          viewportTabIndex={-1}
          className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
        >
          <ul className="flex flex-col gap-0.5 pb-1">
            <li className="list-none">
              <button
                type="button"
                data-testid="sidebar-realm-row:all"
                aria-current={props.activeRealm === null ? "true" : undefined}
                onClick={() => props.onSelectRealm(null)}
                onDragOver={(event) => {
                  if (!isDraggingProject || props.activeRealm === null) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dropTargetKey !== "all") setDropTargetKey("all");
                }}
                onDragLeave={(event) => {
                  if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                  if (dropTargetKey === "all") setDropTargetKey(null);
                }}
                onDrop={(event) => {
                  const payload = readRealmDragPayload(event, props.dragPayload);
                  setDropTargetKey(null);
                  if (payload?.kind !== "project" || props.activeRealm === null) return;
                  event.preventDefault();
                  props.onDropProjectOnRealm(payload.projectKey, null);
                }}
                className={cn(
                  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs transition-colors outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  props.activeRealm === null
                    ? "bg-sidebar-row-selected font-medium text-sidebar-foreground"
                    : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
                  activeDropTarget === "all" &&
                    "bg-sidebar-row-selected/80 ring-2 ring-inset ring-ring",
                )}
              >
                <LayersIcon className="size-3.5 shrink-0 opacity-60" />
                <span className="min-w-0 flex-1 truncate">
                  <T>All projects</T>
                </span>
              </button>
            </li>
            {props.realms.map((realm) => {
              const isActive = props.activeRealm?.id === realm.id;
              const activity = isActive ? undefined : props.activityByRealmId.get(realm.id);
              const canAcceptDrop = isDraggingProject && !isActive;
              const isDropTarget = activeDropTarget === realm.id;
              return (
                <li
                  key={realm.id}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    props.onRealmContextMenu(
                      realm,
                      { x: event.clientX, y: event.clientY },
                      contextMenuSourceOf(event),
                    );
                  }}
                  className="group/realm-row relative list-none"
                >
                  <button
                    type="button"
                    data-testid={`sidebar-realm-row:${realm.id}`}
                    aria-current={isActive ? "true" : undefined}
                    onClick={() => props.onSelectRealm(realm.id)}
                    onDragOver={(event) => {
                      if (!canAcceptDrop) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      if (dropTargetKey !== realm.id) setDropTargetKey(realm.id);
                    }}
                    onDragLeave={(event) => {
                      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                      if (dropTargetKey === realm.id) setDropTargetKey(null);
                    }}
                    onDrop={(event) => {
                      const payload = readRealmDragPayload(event, props.dragPayload);
                      setDropTargetKey(null);
                      if (payload?.kind !== "project" || isActive) return;
                      event.preventDefault();
                      props.onDropProjectOnRealm(payload.projectKey, realm.id);
                    }}
                    className={cn(
                      "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 pr-7 text-left text-xs transition-colors outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      isActive
                        ? "bg-sidebar-row-selected font-medium text-sidebar-foreground"
                        : "text-sidebar-foreground/85",
                      isDropTarget && "bg-sidebar-row-selected/80 ring-2 ring-inset ring-ring",
                    )}
                  >
                    <LayersIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{realm.name}</span>
                    {activity ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-sidebar-muted-foreground group-hover/realm-row:invisible">
                        <span
                          className={cn("size-1.5 rounded-full", DOT_CLASS_NAME[activity.dot])}
                        />
                        <span>{activity.count}</span>
                      </span>
                    ) : null}
                  </button>
                  <span className="absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity group-hover/realm-row:opacity-100 focus-within:opacity-100">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={gt`Edit realm ${{ name: realm.name }}`}
                      onClick={() => props.onEditRealm(realm)}
                    >
                      <PencilIcon className="size-3" />
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      ) : null}
    </div>
  );
}

function RealmThreadSlot(props: {
  readonly thread: EnvironmentThreadShell;
  readonly projectKey: string;
  readonly containerFolderId: string | null;
  readonly isRevealed: boolean;
  readonly isNested?: boolean;
  readonly isDraggingThis?: boolean;
  readonly dropPlacement?: RealmProjectDropPlacement | null;
  readonly onDragStart?: (event: DragEvent<HTMLLIElement>) => void;
  readonly onDragEnd?: () => void;
  readonly onDragOver?: (event: DragEvent<HTMLLIElement>) => void;
  readonly onDragLeave?: (event: DragEvent<HTMLLIElement>) => void;
  readonly onDrop?: (event: DragEvent<HTMLLIElement>) => void;
  readonly children: ReactNode;
}) {
  const key = scopedThreadKey(scopeThreadRef(props.thread.environmentId, props.thread.id));
  const [el, setEl] = useState<HTMLLIElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the revealed hierarchy row into view when triggered from Inbox or context menu
  useEffect(() => {
    if (!props.isRevealed || !el) return;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [el, props.isRevealed]);
  return (
    <li
      ref={setEl}
      draggable
      data-realm-thread-key={key}
      data-realm-project-key={props.projectKey}
      data-realm-folder-id={props.containerFolderId ?? "root"}
      data-realm-revealed={props.isRevealed ? "true" : undefined}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      onDragOver={props.onDragOver}
      onDragLeave={props.onDragLeave}
      onDrop={props.onDrop}
      className={cn(
        "relative list-none rounded-md transition-shadow",
        props.isNested && TREE_BRANCH_CONNECTOR_CLASS,
        props.isDraggingThis && "opacity-50",
        props.isRevealed && "bg-accent/10 ring-2 ring-inset ring-ring/80",
      )}
    >
      {props.dropPlacement ? (
        <span
          aria-hidden
          data-testid={`sidebar-realm-thread-drop-indicator:${key}:${props.dropPlacement}`}
          className={cn(
            "pointer-events-none absolute inset-x-1.5 z-10 h-0.5 rounded-full bg-ring",
            props.dropPlacement === "before" ? "-top-px" : "-bottom-px",
          )}
        />
      ) : null}
      <ul role="presentation" className="flex flex-col">
        {props.children}
      </ul>
    </li>
  );
}

type FolderDropTarget =
  | { readonly kind: "root" }
  | {
      readonly kind: "folder";
      readonly folderId: string;
      readonly placement: RealmFolderDropPlacement;
    }
  | {
      readonly kind: "project";
      readonly projectKey: string;
      readonly containerFolderId: string | null;
      readonly placement: RealmProjectDropPlacement;
    }
  | {
      readonly kind: "thread";
      readonly threadKey: string;
      readonly containerFolderId: string | null;
      readonly placement: RealmProjectDropPlacement;
    };

function sameFolderDropTarget(a: FolderDropTarget | null, b: FolderDropTarget | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.kind !== b.kind) return false;
  if (a.kind === "root") return true;
  if (a.kind === "folder" && b.kind === "folder") {
    return a.folderId === b.folderId && a.placement === b.placement;
  }
  if (a.kind === "project" && b.kind === "project") {
    return (
      a.projectKey === b.projectKey &&
      a.containerFolderId === b.containerFolderId &&
      a.placement === b.placement
    );
  }
  if (a.kind === "thread" && b.kind === "thread") {
    return (
      a.threadKey === b.threadKey &&
      a.containerFolderId === b.containerFolderId &&
      a.placement === b.placement
    );
  }
  return false;
}

function SidebarFoldersHierarchySection(props: {
  readonly tree: RealmHierarchyTree<SidebarProjectSnapshot, EnvironmentThreadShell>;
  readonly hasActiveRealm: boolean;
  readonly collapsed: boolean;
  readonly collapsedMap: Readonly<Record<string, boolean>>;
  readonly lastVisitedAtById: Readonly<Record<string, string>>;
  readonly revealedThreadKey: string | null;
  readonly dragPayload: RealmDragPayload | null;
  readonly draftsSlot?: ReactNode;
  readonly onToggleCollapsed: () => void;
  readonly onToggleNode: (nodeKey: string) => void;
  readonly onAddFolder: (parentFolderId: string | null) => void;
  readonly onDragStartPayload: (payload: RealmDragPayload) => void;
  readonly onDragEndPayload: () => void;
  readonly onDropProjectOnFolder: (projectKey: string, folderId: string | null) => void;
  readonly onDropProjectOnProject: (input: {
    readonly projectKey: string;
    readonly targetFolderId: string | null;
    readonly targetProjectKey: string;
    readonly placement: RealmProjectDropPlacement;
  }) => void;
  readonly onDropFolderOnRoot: (folderId: string) => void;
  readonly onDropFolderOnFolder: (input: {
    readonly folderId: string;
    readonly targetFolderId: string;
    readonly placement: RealmFolderDropPlacement;
  }) => void;
  readonly onDropThreadOnFolder: (threadKey: string, folderId: string | null) => void;
  readonly onDropThreadOnThread: (input: {
    readonly threadKey: string;
    readonly targetThreadKey: string;
    readonly sourceFolderId: string | null;
    readonly targetFolderId: string | null;
    readonly placement: RealmProjectDropPlacement;
    readonly visibleSiblingThreadKeys: ReadonlyArray<string>;
  }) => void;
  readonly onFolderContextMenu: (
    folder: RealmHierarchyFolderNode<SidebarProjectSnapshot, EnvironmentThreadShell>,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  readonly onProjectContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
  readonly onNewThreadInProject: (group: SidebarProjectSnapshot) => void;
  readonly renderThreadRow: (
    thread: EnvironmentThreadShell,
    section: "active",
    parentRowId?: string,
  ) => ReactNode;
}) {
  const gt = useGT();
  const [dropTarget, setDropTarget] = useState<FolderDropTarget | null>(null);
  const activeDropTarget = props.dragPayload !== null ? dropTarget : null;
  const setDropTargetIfChanged = (next: FolderDropTarget | null) => {
    setDropTarget((current) => (sameFolderDropTarget(current, next) ? current : next));
  };

  const renderThreadNode = (input: {
    readonly thread: EnvironmentThreadShell;
    readonly projectKey: string;
    readonly containerFolderId: string | null;
    readonly siblingThreadKeys: ReadonlyArray<string>;
    readonly parentRowId: string;
    readonly isNested: boolean;
  }): ReactNode => {
    const key = scopedThreadKey(scopeThreadRef(input.thread.environmentId, input.thread.id));
    const isDraggingThread = props.dragPayload?.kind === "thread";
    const draggedThread = isDraggingThread ? props.dragPayload : null;
    const isDraggingThis = draggedThread?.threadKey === key;
    const threadDropPlacement =
      activeDropTarget?.kind === "thread" &&
      activeDropTarget.threadKey === key &&
      activeDropTarget.containerFolderId === input.containerFolderId
        ? activeDropTarget.placement
        : null;
    const isThreadDropNoOp = (
      dragged: Extract<RealmDragPayload, { readonly kind: "thread" }>,
      placement: RealmProjectDropPlacement,
    ) => {
      if (dragged.threadKey === key || dragged.projectKey !== input.projectKey) return true;
      if (dragged.containerFolderId !== input.containerFolderId) return false;
      const draggedIndex = input.siblingThreadKeys.indexOf(dragged.threadKey);
      const targetIndex = input.siblingThreadKeys.indexOf(key);
      if (draggedIndex === -1 || targetIndex === -1) return false;
      return (
        (placement === "before" && draggedIndex === targetIndex - 1) ||
        (placement === "after" && draggedIndex === targetIndex + 1)
      );
    };

    return (
      <RealmThreadSlot
        key={key}
        thread={input.thread}
        projectKey={input.projectKey}
        containerFolderId={input.containerFolderId}
        isRevealed={props.revealedThreadKey === key}
        isNested={input.isNested}
        isDraggingThis={isDraggingThis}
        dropPlacement={threadDropPlacement}
        onDragStart={(event) => {
          event.stopPropagation();
          const payload: RealmDragPayload = {
            kind: "thread",
            threadKey: key,
            projectKey: input.projectKey,
            containerFolderId: input.containerFolderId,
          };
          writeRealmDragPayload(event, payload);
          props.onDragStartPayload(payload);
        }}
        onDragEnd={() => {
          setDropTarget(null);
          props.onDragEndPayload();
        }}
        onDragOver={(event) => {
          if (draggedThread === null || draggedThread.projectKey !== input.projectKey) return;
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          const placement: RealmProjectDropPlacement =
            event.clientY < rect.top + rect.height / 2 ? "before" : "after";
          if (isThreadDropNoOp(draggedThread, placement)) {
            setDropTargetIfChanged(null);
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropTargetIfChanged({
            kind: "thread",
            threadKey: key,
            containerFolderId: input.containerFolderId,
            placement,
          });
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          if (
            dropTarget?.kind === "thread" &&
            dropTarget.threadKey === key &&
            dropTarget.containerFolderId === input.containerFolderId
          ) {
            setDropTarget(null);
          }
        }}
        onDrop={(event) => {
          const payload = readRealmDragPayload(event, props.dragPayload);
          if (payload?.kind !== "thread" || payload.projectKey !== input.projectKey) return;
          event.stopPropagation();
          setDropTarget(null);
          const rect = event.currentTarget.getBoundingClientRect();
          const placement: RealmProjectDropPlacement =
            event.clientY < rect.top + rect.height / 2 ? "before" : "after";
          if (isThreadDropNoOp(payload, placement)) return;
          event.preventDefault();
          props.onDropThreadOnThread({
            threadKey: payload.threadKey,
            targetThreadKey: key,
            sourceFolderId: payload.containerFolderId,
            targetFolderId: input.containerFolderId,
            placement,
            visibleSiblingThreadKeys: input.siblingThreadKeys,
          });
        }}
      >
        {props.renderThreadRow(input.thread, "active", input.parentRowId)}
      </RealmThreadSlot>
    );
  };

  const renderProjectNode = (
    node: RealmHierarchyProjectNode<SidebarProjectSnapshot, EnvironmentThreadShell>,
    containerFolderId: string | null,
    siblingProjectKeys: ReadonlyArray<string>,
    isNested: boolean,
  ): ReactNode => {
    const projectCollapseKey = node.isOverrideSlice
      ? `project:${containerFolderId ?? "root"}:${node.group.projectKey}`
      : `project:${node.group.projectKey}`;
    const isCollapsed = Boolean(props.collapsedMap[projectCollapseKey]);
    const parentRowId = node.isOverrideSlice
      ? `realm-project:${containerFolderId ?? "root"}:${node.group.projectKey}`
      : `realm-project:${node.group.projectKey}`;
    const hasOpen = node.openThreads.length > 0;
    const isDraggingProject = props.dragPayload?.kind === "project";
    const draggedProjectKey = isDraggingProject ? props.dragPayload.projectKey : null;
    const isDraggingThis = !node.isOverrideSlice && draggedProjectKey === node.group.projectKey;
    const projectDropPlacement =
      !node.isOverrideSlice &&
      activeDropTarget?.kind === "project" &&
      activeDropTarget.projectKey === node.group.projectKey &&
      activeDropTarget.containerFolderId === containerFolderId
        ? activeDropTarget.placement
        : null;
    const isProjectDropNoOp = (draggedKey: string, placement: RealmProjectDropPlacement) => {
      if (node.isOverrideSlice || draggedKey === node.group.projectKey) return true;
      const draggedIndex = siblingProjectKeys.indexOf(draggedKey);
      const targetIndex = siblingProjectKeys.indexOf(node.group.projectKey);
      if (draggedIndex === -1 || targetIndex === -1) return false;
      return (
        (placement === "before" && draggedIndex === targetIndex - 1) ||
        (placement === "after" && draggedIndex === targetIndex + 1)
      );
    };
    const projectCounts = computeRealmProjectActivityCounts(node, props.lastVisitedAtById);
    const projectThreadKeys = node.openThreads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    return (
      <li
        key={projectCollapseKey}
        data-testid={`sidebar-realm-project:${node.group.projectKey}`}
        className={cn("group/realm-project list-none", isNested && TREE_BRANCH_CONNECTOR_CLASS)}
      >
        <div
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            props.onProjectContextMenu(
              node.group,
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            );
          }}
          onDragOver={(event) => {
            if (!isDraggingProject || draggedProjectKey === null) return;
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            const placement: RealmProjectDropPlacement =
              event.clientY < rect.top + rect.height / 2 ? "before" : "after";
            if (isProjectDropNoOp(draggedProjectKey, placement)) {
              setDropTargetIfChanged(null);
              return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropTargetIfChanged({
              kind: "project",
              projectKey: node.group.projectKey,
              containerFolderId,
              placement,
            });
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            if (
              dropTarget?.kind === "project" &&
              dropTarget.projectKey === node.group.projectKey &&
              dropTarget.containerFolderId === containerFolderId
            ) {
              setDropTarget(null);
            }
          }}
          onDrop={(event) => {
            const payload = readRealmDragPayload(event, props.dragPayload);
            if (payload?.kind !== "project") return;
            event.stopPropagation();
            setDropTarget(null);
            const rect = event.currentTarget.getBoundingClientRect();
            const placement: RealmProjectDropPlacement =
              event.clientY < rect.top + rect.height / 2 ? "before" : "after";
            if (isProjectDropNoOp(payload.projectKey, placement)) return;
            event.preventDefault();
            props.onDropProjectOnProject({
              projectKey: payload.projectKey,
              targetFolderId: containerFolderId,
              targetProjectKey: node.group.projectKey,
              placement,
            });
          }}
          className="relative flex items-center"
        >
          {projectDropPlacement !== null ? (
            <span
              aria-hidden
              data-testid={`sidebar-realm-project-drop-indicator:${node.group.projectKey}:${projectDropPlacement}`}
              className={cn(
                "pointer-events-none absolute inset-x-1.5 z-10 h-0.5 rounded-full bg-ring",
                projectDropPlacement === "before" ? "-top-px" : "-bottom-px",
              )}
            />
          ) : null}
          <button
            type="button"
            draggable={!node.isOverrideSlice}
            aria-expanded={!isCollapsed}
            onClick={() => props.onToggleNode(projectCollapseKey)}
            onDragStart={
              node.isOverrideSlice
                ? undefined
                : (event) => {
                    const payload: RealmDragPayload = {
                      kind: "project",
                      projectKey: node.group.projectKey,
                    };
                    writeRealmDragPayload(event, payload);
                    props.onDragStartPayload(payload);
                  }
            }
            onDragEnd={
              node.isOverrideSlice
                ? undefined
                : () => {
                    setDropTarget(null);
                    props.onDragEndPayload();
                  }
            }
            className={cn(
              "flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-xs font-medium text-sidebar-foreground/90 outline-none hover:bg-sidebar-row-hover group-hover/realm-project:pr-7 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isDraggingThis && "opacity-50",
            )}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
                isCollapsed && "-rotate-90",
              )}
            />
            <ProjectFavicon
              project={node.group}
              fallbackProjects={groupIconFallbacks(node.group.memberProjects, node.group)}
              className="size-3.5 shrink-0"
            />
            <span className="min-w-0 flex-1 truncate">{node.group.displayName}</span>
            <RealmActivityCountBadges
              counts={projectCounts}
              testId={`sidebar-realm-project-activity:${node.group.projectKey}`}
              className="group-hover/realm-project:hidden"
            />
          </button>
          <span className="absolute inset-y-0 right-0.5 flex items-center opacity-0 transition-opacity group-hover/realm-project:opacity-100 focus-within:opacity-100">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`New thread in ${{ project: node.group.displayName }}`}
              onClick={() => props.onNewThreadInProject(node.group)}
            >
              <PlusIcon className="size-3" />
            </Button>
          </span>
        </div>
        {!isCollapsed && hasOpen ? (
          <div className="ml-2.5 border-l border-sidebar-border/70 pl-2">
            <ul className="flex flex-col gap-px">
              {node.openThreads.map((thread) =>
                renderThreadNode({
                  thread,
                  projectKey: node.group.projectKey,
                  containerFolderId,
                  siblingThreadKeys: projectThreadKeys,
                  parentRowId,
                  isNested: true,
                }),
              )}
            </ul>
          </div>
        ) : null}
      </li>
    );
  };

  const renderFolderNode = (
    folder: RealmHierarchyFolderNode<SidebarProjectSnapshot, EnvironmentThreadShell>,
    isNested: boolean,
  ): ReactNode => {
    const folderCollapseKey = `folder:${folder.id}`;
    const isCollapsed = Boolean(props.collapsedMap[folderCollapseKey]);
    const draggedFolderId =
      props.dragPayload?.kind === "folder" ? props.dragPayload.folderId : null;
    const draggedProjectKey =
      props.dragPayload?.kind === "project" ? props.dragPayload.projectKey : null;
    const isDraggingThis =
      props.dragPayload?.kind === "folder" && props.dragPayload.folderId === folder.id;
    const isProjectAlreadyInThisFolder =
      props.dragPayload?.kind === "project" &&
      folder.projects.some(
        (projectNode) =>
          !projectNode.isOverrideSlice && projectNode.group.projectKey === draggedProjectKey,
      );
    const isThreadAlreadyInThisFolder =
      props.dragPayload?.kind === "thread" && props.dragPayload.containerFolderId === folder.id;
    const isDescendantOfDraggedFolder =
      props.dragPayload?.kind === "folder" &&
      folderContainsId(folder, props.dragPayload.folderId) === false &&
      (() => {
        const findAndCheck = (
          nodes: ReadonlyArray<
            RealmHierarchyFolderNode<SidebarProjectSnapshot, EnvironmentThreadShell>
          >,
        ): boolean => {
          for (const node of nodes) {
            if (node.id === draggedFolderId) {
              return folderContainsId(node, folder.id);
            }
            if (findAndCheck(node.folders)) return true;
          }
          return false;
        };
        return findAndCheck(props.tree.folders);
      })();
    const canAcceptDrop =
      props.dragPayload !== null &&
      !isDraggingThis &&
      !isDescendantOfDraggedFolder &&
      !isProjectAlreadyInThisFolder &&
      !isThreadAlreadyInThisFolder;
    const folderDropPlacement =
      activeDropTarget?.kind === "folder" && activeDropTarget.folderId === folder.id
        ? activeDropTarget.placement
        : null;
    const resolveFolderDropPlacement = (
      event: DragEvent<HTMLDivElement>,
      payload: RealmDragPayload,
    ): RealmFolderDropPlacement => {
      if (payload.kind !== "folder") return "inside";
      const rect = event.currentTarget.getBoundingClientRect();
      const ratio = (event.clientY - rect.top) / Math.max(rect.height, 1);
      if (ratio < 0.28) return "before";
      if (ratio > 0.72) return "after";
      return "inside";
    };
    const folderHomeProjectKeys = folder.projects
      .filter((projectNode) => !projectNode.isOverrideSlice)
      .map((projectNode) => projectNode.group.projectKey);
    const folderOrphanKeys = folder.orphanThreads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const activityCounts = computeRealmFolderActivityCounts(folder, props.lastVisitedAtById);
    const hasChildren =
      folder.folders.length > 0 || folder.projects.length > 0 || folder.orphanThreads.length > 0;
    return (
      <li
        key={folder.id}
        data-testid={`sidebar-realm-folder:${folder.id}`}
        className={cn("group/realm-folder list-none", isNested && TREE_BRANCH_CONNECTOR_CLASS)}
      >
        <div
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
            props.onFolderContextMenu(
              folder,
              { x: event.clientX, y: event.clientY },
              contextMenuSourceOf(event),
            );
          }}
          onDragOver={(event) => {
            if (props.dragPayload === null) return;
            event.stopPropagation();
            if (!canAcceptDrop) {
              setDropTargetIfChanged(null);
              return;
            }
            const placement = resolveFolderDropPlacement(event, props.dragPayload);
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropTargetIfChanged({ kind: "folder", folderId: folder.id, placement });
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            if (dropTarget?.kind === "folder" && dropTarget.folderId === folder.id) {
              setDropTarget(null);
            }
          }}
          onDrop={(event) => {
            const payload = readRealmDragPayload(event, props.dragPayload);
            setDropTarget(null);
            if (!payload) return;
            event.stopPropagation();
            if (!canAcceptDrop) return;
            event.preventDefault();
            if (payload.kind === "project") {
              props.onDropProjectOnFolder(payload.projectKey, folder.id);
            } else if (payload.kind === "thread") {
              props.onDropThreadOnFolder(payload.threadKey, folder.id);
            } else {
              const placement = resolveFolderDropPlacement(event, payload);
              props.onDropFolderOnFolder({
                folderId: payload.folderId,
                targetFolderId: folder.id,
                placement,
              });
            }
          }}
          className={cn(
            "relative flex items-center rounded-md",
            folderDropPlacement === "inside" &&
              "bg-sidebar-row-selected/80 ring-2 ring-inset ring-ring",
          )}
        >
          {folderDropPlacement === "before" || folderDropPlacement === "after" ? (
            <span
              aria-hidden
              data-testid={`sidebar-realm-folder-drop-indicator:${folder.id}:${folderDropPlacement}`}
              className={cn(
                "pointer-events-none absolute inset-x-1.5 z-10 h-0.5 rounded-full bg-ring",
                folderDropPlacement === "before" ? "-top-px" : "-bottom-px",
              )}
            />
          ) : null}
          <button
            type="button"
            draggable
            aria-expanded={!isCollapsed}
            onClick={() => props.onToggleNode(folderCollapseKey)}
            onDragStart={(event) => {
              const payload: RealmDragPayload = { kind: "folder", folderId: folder.id };
              writeRealmDragPayload(event, payload);
              props.onDragStartPayload(payload);
            }}
            onDragEnd={() => {
              setDropTarget(null);
              props.onDragEndPayload();
            }}
            className={cn(
              "flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-xs font-medium text-sidebar-foreground outline-none hover:bg-sidebar-row-hover group-hover/realm-folder:pr-7 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isDraggingThis && "opacity-50",
            )}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
                isCollapsed && "-rotate-90",
              )}
            />
            <RealmFolderGlyph icon={folder.icon} color={folder.color} />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
            <RealmActivityCountBadges
              counts={activityCounts}
              testId={`sidebar-realm-folder-activity:${folder.id}`}
              className="group-hover/realm-folder:hidden"
            />
          </button>
          <span className="absolute inset-y-0 right-0.5 flex items-center opacity-0 transition-opacity group-hover/realm-folder:opacity-100 focus-within:opacity-100">
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`New subfolder in ${{ folder: folder.name }}`}
              data-testid={`sidebar-realm-new-subfolder:${folder.id}`}
              onClick={() => props.onAddFolder(folder.id)}
            >
              <FolderPlusIcon className="size-3" />
            </Button>
          </span>
        </div>
        {!isCollapsed && hasChildren ? (
          <div className="ml-2.5 border-l border-sidebar-border/70 pl-2">
            <ul className="flex flex-col gap-0.5">
              {folder.folders.map((child) => renderFolderNode(child, true))}
              {folder.projects.map((projectNode) =>
                renderProjectNode(projectNode, folder.id, folderHomeProjectKeys, true),
              )}
              {folder.orphanThreads.map((thread) =>
                renderThreadNode({
                  thread,
                  projectKey: `${thread.environmentId}:${thread.projectId}`,
                  containerFolderId: folder.id,
                  siblingThreadKeys: folderOrphanKeys,
                  parentRowId: `realm-folder:${folder.id}`,
                  isNested: true,
                }),
              )}
            </ul>
          </div>
        ) : null}
      </li>
    );
  };

  const rootHomeProjectKeys = props.tree.rootProjects
    .filter((projectNode) => !projectNode.isOverrideSlice)
    .map((projectNode) => projectNode.group.projectKey);
  const rootOrphanKeys = props.tree.rootOrphanThreads.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const isEmpty =
    props.tree.folders.length === 0 &&
    props.tree.rootProjects.length === 0 &&
    props.tree.rootOrphanThreads.length === 0;
  const handleRootDrop = (event: DragEvent<HTMLElement>) => {
    const payload = readRealmDragPayload(event, props.dragPayload);
    setDropTarget(null);
    if (!payload) return;
    event.preventDefault();
    if (payload.kind === "project") {
      props.onDropProjectOnFolder(payload.projectKey, null);
    } else if (payload.kind === "thread") {
      props.onDropThreadOnFolder(payload.threadKey, null);
    } else {
      props.onDropFolderOnRoot(payload.folderId);
    }
  };

  return (
    <div data-testid="sidebar-realm-folders-section" className="flex min-h-0 flex-1 flex-col">
      <div
        data-testid="sidebar-realm-folders-root-drop"
        onDragOver={(event) => {
          if (props.dragPayload === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setDropTargetIfChanged({ kind: "root" });
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          if (dropTarget?.kind === "root") setDropTarget(null);
        }}
        onDrop={handleRootDrop}
        className={cn(
          "flex shrink-0 items-center gap-0.5 rounded-md",
          activeDropTarget?.kind === "root" &&
            "bg-sidebar-row-selected/70 ring-2 ring-inset ring-ring",
        )}
      >
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader expanded={!props.collapsed} onClick={props.onToggleCollapsed}>
            {gt({ context: "sidebar virtual folders section" })`Virtual Folders`}
          </CollapsibleSectionHeader>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost-muted"
          aria-label={gt`New folder`}
          data-testid="sidebar-realm-new-folder-button"
          onClick={() => props.onAddFolder(null)}
        >
          <FolderPlusIcon className="size-3.5" />
        </Button>
      </div>
      {!props.collapsed ? (
        <ScrollArea
          hideScrollbars
          scrollFade
          scrollFadePadding={false}
          viewportTabIndex={-1}
          onDragOver={(event) => {
            if (props.dragPayload === null) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setDropTargetIfChanged({ kind: "root" });
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            if (dropTarget?.kind === "root") setDropTarget(null);
          }}
          onDrop={handleRootDrop}
          className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
        >
          <div className="pb-1">
            {props.draftsSlot}
            {isEmpty ? (
              <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground">
                {props.hasActiveRealm ? (
                  <T>No projects in this realm yet.</T>
                ) : (
                  <T>No projects yet.</T>
                )}
              </p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {props.tree.folders.map((folder) => renderFolderNode(folder, false))}
                {props.tree.rootProjects.map((projectNode) =>
                  renderProjectNode(projectNode, null, rootHomeProjectKeys, false),
                )}
                {props.tree.rootOrphanThreads.map((thread) =>
                  renderThreadNode({
                    thread,
                    projectKey: `${thread.environmentId}:${thread.projectId}`,
                    containerFolderId: null,
                    siblingThreadKeys: rootOrphanKeys,
                    parentRowId: "realm-root",
                    isNested: false,
                  }),
                )}
              </ul>
            )}
            {props.dragPayload !== null ? (
              <div
                data-testid="sidebar-realm-root-drop-footer"
                onDragOver={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = "move";
                  setDropTargetIfChanged({ kind: "root" });
                }}
                onDrop={(event) => {
                  event.stopPropagation();
                  handleRootDrop(event);
                }}
                className={cn(
                  "mt-1.5 rounded-md border border-dashed px-2 py-1 text-center text-2xs transition-colors",
                  activeDropTarget?.kind === "root"
                    ? "border-ring bg-sidebar-row-selected/70 text-sidebar-foreground"
                    : "border-sidebar-border/80 text-sidebar-muted-foreground",
                )}
              >
                <T>Drop here to move to root</T>
              </div>
            ) : null}
          </div>
        </ScrollArea>
      ) : null}
    </div>
  );
}

function SidebarRealmActivitySection(props: {
  readonly buckets: RealmActivityBuckets<EnvironmentThreadShell>;
  readonly settledCount: number;
  readonly hiddenSettledCount: number;
  readonly olderSettledLoading: boolean;
  readonly olderSettledFailed: boolean;
  readonly onShowMoreSettled: () => void;
  readonly collapsed: boolean;
  readonly collapsedMap: Readonly<Record<string, boolean>>;
  readonly onToggleCollapsed: () => void;
  readonly onToggleSubSection: (sectionKey: string, defaultCollapsed: boolean) => void;
  readonly onShowInFolders: (threadKey: string) => void;
  readonly renderThreadRow: (
    thread: EnvironmentThreadShell,
    section: "active" | "working" | "snoozed" | "settled",
  ) => ReactNode;
}) {
  const gt = useGT();

  const inboxThreads = [...props.buckets.needsInput, ...props.buckets.inbox];
  const inboxCount = inboxThreads.length;
  const totalCount =
    inboxCount + props.buckets.working.length + props.buckets.snoozed.length + props.settledCount;

  const shelves = [
    {
      id: "working",
      collapseKey: "activity:working",
      label: gt({ context: "sidebar section" })`Working`,
      threads: props.buckets.working,
      displayCount: props.buckets.working.length,
      rowSection: "working" as const,
      defaultCollapsed: false,
      dotClassName: "bg-info",
      allowShowInFolders: true,
    },
    {
      id: "snoozed",
      collapseKey: "activity:snoozed",
      label: gt({ context: "sidebar section" })`Snoozed`,
      threads: props.buckets.snoozed,
      displayCount: props.buckets.snoozed.length,
      rowSection: "snoozed" as const,
      defaultCollapsed: true,
      dotClassName: null,
      allowShowInFolders: true,
    },
    {
      id: "settled",
      collapseKey: "activity:settled",
      label: gt({ context: "sidebar section" })`Settled`,
      threads: props.buckets.settled,
      displayCount: Math.max(props.settledCount, props.buckets.settled.length),
      rowSection: "settled" as const,
      defaultCollapsed: true,
      dotClassName: null,
      allowShowInFolders: false,
    },
  ];

  const renderDockThreadRow = (
    thread: EnvironmentThreadShell,
    rowSection: "active" | "working" | "snoozed" | "settled",
    allowShowInFolders: boolean,
  ) => {
    if (!allowShowInFolders) {
      return props.renderThreadRow(thread, rowSection);
    }
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    return (
      <li key={key} className="group/inbox-row relative list-none">
        <ul role="presentation" className="flex flex-col">
          {props.renderThreadRow(thread, rowSection)}
        </ul>
        <span className="pointer-events-auto absolute right-1.5 bottom-1.5 z-10 rounded-md border border-sidebar-border/60 bg-sidebar/95 opacity-0 shadow-xs transition-opacity group-hover/inbox-row:opacity-100 focus-within:opacity-100">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Show in Virtual Folders`}
            onClick={(event) => {
              event.stopPropagation();
              props.onShowInFolders(key);
            }}
          >
            <LocateFixedIcon className="size-3" />
          </Button>
        </span>
      </li>
    );
  };

  return (
    <div data-testid="sidebar-realm-activity-dock" className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0">
        <CollapsibleSectionHeader
          expanded={!props.collapsed}
          onClick={props.onToggleCollapsed}
          accessory={<span className="shrink-0 tabular-nums">{inboxCount}</span>}
        >
          {gt({ context: "sidebar dynamic activity section" })`Inbox`}
        </CollapsibleSectionHeader>
      </div>
      {!props.collapsed ? (
        totalCount === 0 ? (
          <p className="px-2 py-1.5 text-xs text-sidebar-muted-foreground">
            <T>No active threads right now.</T>
          </p>
        ) : (
          <ScrollArea
            hideScrollbars
            scrollFade
            scrollFadePadding={false}
            viewportTabIndex={-1}
            className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
          >
            <div className="flex flex-col gap-1 pb-1">
              {inboxThreads.length > 0 ? (
                <ul
                  data-testid="sidebar-realm-activity-group:inbox"
                  className="flex flex-col gap-px"
                >
                  {inboxThreads.map((thread) => renderDockThreadRow(thread, "active", true))}
                </ul>
              ) : null}
              {shelves.map((sub) => {
                if (sub.displayCount === 0) return null;
                const isCollapsed =
                  props.collapsedMap[sub.collapseKey] === undefined
                    ? sub.defaultCollapsed
                    : Boolean(props.collapsedMap[sub.collapseKey]);
                const showMoreSettled =
                  sub.id === "settled" &&
                  (props.hiddenSettledCount > 0 || props.olderSettledLoading);
                return (
                  <div
                    key={sub.id}
                    data-testid={`sidebar-realm-activity-group:${sub.id}`}
                    className="flex flex-col"
                  >
                    <button
                      type="button"
                      data-testid={`sidebar-realm-activity-sub:${sub.id}`}
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        props.onToggleSubSection(sub.collapseKey, sub.defaultCollapsed)
                      }
                      className="flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-2xs font-medium text-sidebar-muted-foreground transition-colors outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <ChevronDownIcon
                        aria-hidden
                        className={cn(
                          "size-3 shrink-0 transition-transform",
                          isCollapsed && "-rotate-90",
                        )}
                      />
                      {sub.dotClassName ? (
                        <span className={cn("size-1.5 shrink-0 rounded-full", sub.dotClassName)} />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate">{sub.label}</span>
                      <span className="shrink-0 tabular-nums">{sub.displayCount}</span>
                    </button>
                    {!isCollapsed ? (
                      <ul className="flex flex-col gap-px">
                        {sub.threads.map((thread) =>
                          renderDockThreadRow(thread, sub.rowSection, sub.allowShowInFolders),
                        )}
                        {showMoreSettled ? (
                          <li className="list-none">
                            <button
                              type="button"
                              aria-disabled={props.olderSettledLoading}
                              onClick={() => {
                                if (props.olderSettledLoading) return;
                                props.onShowMoreSettled();
                              }}
                              className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                            >
                              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
                              <span>
                                {props.olderSettledLoading
                                  ? gt`Loading`
                                  : props.olderSettledFailed
                                    ? gt`Could not load older threads. Retry`
                                    : gt`Show ${{ count: Math.min(props.hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`}
                              </span>
                            </button>
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </ScrollArea>
        )
      ) : null}
    </div>
  );
}

function useRealmSwitcherController(input: {
  readonly enabled: boolean;
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly listedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly routeThreadKey: string | null;
  readonly onRealmSelected: () => void;
  readonly onNavigateToThread: (ref: ScopedThreadRef) => void;
  readonly onBeforeSelect?: () => void;
}) {
  const gt = useGT();
  const realms = useRealmDataStore((data) => data.realms);
  const activeRealmId = useRealmUiStore((store) => store.activeRealmId);
  const setActiveRealmId = useRealmUiStore((store) => store.setActiveRealmId);
  const realmLastThreadByRealmId = useRealmUiStore((store) => store.realmLastThreadByRealmId);
  const localLastVisitedAtById = useUiStateStore((store) => store.threadLastVisitedAtById);
  const [editorState, setEditorState] = useState<{
    readonly open: boolean;
    readonly editingRealm: RealmConfig | null;
  }>({ open: false, editingRealm: null });

  const activeRealm = input.enabled ? resolveActiveRealm(realms, activeRealmId) : null;
  const inactiveRealmActivity = input.enabled
    ? computeInactiveRealmActivity({
        realms,
        activeRealmId: activeRealm?.id ?? null,
        projectGroups: input.projectGroups,
        threads: input.listedThreads,
        lastVisitedAtById: localLastVisitedAtById,
      })
    : new Map<string, InactiveRealmActivity>();

  const handleSelectRealm = (
    nextRealmId: string | null,
    realmsOverride: ReadonlyArray<RealmConfig> = realms,
  ) => {
    input.onRealmSelected();
    setActiveRealmId(nextRealmId);
    input.onBeforeSelect?.();
    const nextRealm = resolveActiveRealm(realmsOverride, nextRealmId);
    const nextScopedKeys = resolveRealmScopedProjectKeys(nextRealm, input.projectGroups);
    const target = resolveRealmSwitchTargetThread({
      realm: nextRealm,
      threads: input.listedThreads,
      scopedProjectKeys: nextScopedKeys,
      lastThreadByRealmId: realmLastThreadByRealmId,
    });
    if (target) {
      const targetRef = scopeThreadRef(target.environmentId, target.id);
      if (scopedThreadKey(targetRef) !== input.routeThreadKey) {
        input.onNavigateToThread(targetRef);
      }
    }
  };

  const handleRealmContextMenu = useStableCallback(
    (realm: RealmConfig, position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "edit", label: gt`Edit realm`, icon: "pencil" },
              {
                id: "delete",
                label: gt`Delete realm`,
                icon: "trash",
                destructive: true,
                separatorBefore: true,
              },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        if (clicked.value === "edit") {
          setEditorState({ open: true, editingRealm: realm });
        } else if (clicked.value === "delete") {
          updateRealmData({ realms: deleteRealm(realms, realm.id) });
          if (activeRealmId === realm.id) setActiveRealmId(null);
        }
      })();
    },
  );

  const handleSaveRealm = (saveInput: {
    readonly id?: string;
    readonly name: string;
    readonly projectKeys: ReadonlyArray<string>;
  }) => {
    const { realms: next, realm } = upsertRealm(realms, saveInput);
    updateRealmData({ realms: next });
    if (!saveInput.id) handleSelectRealm(realm.id, next);
  };

  const handleDeleteRealm = (realmId: string) => {
    updateRealmData({ realms: deleteRealm(realms, realmId) });
    if (activeRealmId === realmId) setActiveRealmId(null);
  };

  return {
    realms,
    activeRealm,
    inactiveRealmActivity,
    editorState,
    setEditorState,
    handleSelectRealm,
    handleRealmContextMenu,
    handleSaveRealm,
    handleDeleteRealm,
    localLastVisitedAtById,
  };
}

/** Compact Realms switcher shown above the standard thread list when only `realmsEnabled` is on. */
export function SidebarRealmsTopStrip(props: {
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly listedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projectScopeKeys: ReadonlyArray<string>;
  readonly routeThreadKey: string | null;
  readonly onRealmSelected: () => void;
  readonly onNavigateToThread: (ref: ScopedThreadRef) => void;
}) {
  const realmCollapsedSections = useRealmUiStore((store) => store.realmCollapsedSections);
  const toggleRealmSectionCollapsed = useRealmUiStore((store) => store.toggleRealmSectionCollapsed);
  const switcher = useRealmSwitcherController({
    enabled: true,
    projectGroups: props.projectGroups,
    listedThreads: props.listedThreads,
    routeThreadKey: props.routeThreadKey,
    onRealmSelected: props.onRealmSelected,
    onNavigateToThread: props.onNavigateToThread,
  });

  const collapsed = Boolean(realmCollapsedSections["realms"]);

  return (
    <>
      <div className={cn("mt-1 flex flex-col", !collapsed && "max-h-44")}>
        <SidebarRealmsSection
          realms={switcher.realms}
          activeRealm={switcher.activeRealm}
          collapsed={collapsed}
          activityByRealmId={switcher.inactiveRealmActivity}
          dragPayload={null}
          onToggleCollapsed={() => toggleRealmSectionCollapsed("realms")}
          onSelectRealm={switcher.handleSelectRealm}
          onCreateRealm={() => switcher.setEditorState({ open: true, editingRealm: null })}
          onEditRealm={(realm) => switcher.setEditorState({ open: true, editingRealm: realm })}
          onDropProjectOnRealm={() => {}}
          onRealmContextMenu={switcher.handleRealmContextMenu}
        />
      </div>
      <RealmEditorDialog
        open={switcher.editorState.open}
        editingRealm={switcher.editorState.editingRealm}
        realms={switcher.realms}
        initialProjectKeys={props.projectScopeKeys}
        projectGroups={props.projectGroups}
        onOpenChange={(open) => switcher.setEditorState((current) => ({ ...current, open }))}
        onSave={switcher.handleSaveRealm}
        onDelete={switcher.handleDeleteRealm}
      />
    </>
  );
}

/** Full resizable multi-pane sidebar workspace when `virtualFoldersEnabled` is on (with optional Realms). */
export function SidebarRealmsWorkspace(props: {
  readonly showRealmsPane: boolean;
  readonly projectGroups: ReadonlyArray<SidebarProjectSnapshot>;
  readonly listedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pinnedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly activeThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly workingThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly snoozedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly settledThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly settledCount: number;
  readonly hiddenSettledCount: number;
  readonly olderSettledLoading: boolean;
  readonly olderSettledFailed: boolean;
  readonly onShowMoreSettled: () => void;
  readonly projectScopeKeys: ReadonlyArray<string>;
  readonly routeThreadKey: string | null;
  readonly draftsSlot: ReactNode;
  readonly onRealmSelected: () => void;
  readonly onNavigateToThread: (ref: ScopedThreadRef) => void;
  readonly onNewThreadInProject: (group: SidebarProjectSnapshot) => void;
  readonly onProjectContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
    extraItems?: readonly ContextMenuItem[],
    onExtraAction?: (id: string) => boolean,
  ) => void;
  readonly renderThreadRow: (
    thread: EnvironmentThreadShell,
    section: "pinned" | "active" | "working" | "snoozed" | "settled",
    parentRowId?: string,
  ) => ReactNode;
}) {
  const gt = useGT();
  const realmDefaultFolders = useRealmDataStore((data) => data.realmDefaultFolders);
  const realmDefaultProjectOrder = useRealmDataStore((data) => data.realmDefaultProjectOrder);
  const realmDefaultThreadOverrides = useRealmDataStore((data) => data.realmDefaultThreadOverrides);
  const realmDefaultThreadOrder = useRealmDataStore((data) => data.realmDefaultThreadOrder);
  const realmCollapsedSections = useRealmUiStore((store) => store.realmCollapsedSections);
  const setRealmSectionCollapsed = useRealmUiStore((store) => store.setRealmSectionCollapsed);
  const toggleRealmSectionCollapsed = useRealmUiStore((store) => store.toggleRealmSectionCollapsed);
  const realmPaneHeights = useRealmUiStore((store) => store.realmPaneHeights);
  const setRealmPaneHeight = useRealmUiStore((store) => store.setRealmPaneHeight);
  const revealThreadRequest = useRealmUiStore((store) => store.revealThreadRequest);
  const clearRevealThreadRequest = useRealmUiStore((store) => store.clearRevealThreadRequest);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const realmsPaneRef = useRef<HTMLDivElement | null>(null);
  const pinnedPaneRef = useRef<HTMLDivElement | null>(null);
  const activityPaneRef = useRef<HTMLDivElement | null>(null);

  const [dragPayload, setDragPayload] = useState<RealmDragPayload | null>(null);
  const [revealedThreadKey, setRevealedThreadKey] = useState<string | null>(null);
  const [folderDialog, setFolderDialog] = useState<{
    readonly open: boolean;
    readonly mode: "create" | "edit";
    readonly parentFolderId: string | null;
    readonly folderId: string | null;
    readonly initialName: string;
    readonly initialIcon: string | null;
    readonly initialColor: ProjectIconColor | null;
  }>({
    open: false,
    mode: "create",
    parentFolderId: null,
    folderId: null,
    initialName: "",
    initialIcon: null,
    initialColor: null,
  });

  const switcher = useRealmSwitcherController({
    enabled: props.showRealmsPane,
    projectGroups: props.projectGroups,
    listedThreads: props.listedThreads,
    routeThreadKey: props.routeThreadKey,
    onRealmSelected: props.onRealmSelected,
    onNavigateToThread: props.onNavigateToThread,
    onBeforeSelect: () => setRevealedThreadKey(null),
  });
  const { realms, activeRealm, localLastVisitedAtById } = switcher;
  const activeFolders = activeRealm !== null ? (activeRealm.folders ?? []) : realmDefaultFolders;
  const folderScope = {
    activeRealmId: activeRealm?.id ?? null,
    realms,
    defaultFolders: realmDefaultFolders,
  };

  const hierarchyTree = buildRealmHierarchyTree({
    realm: activeRealm,
    defaultFolders: realmDefaultFolders,
    defaultProjectOrder: realmDefaultProjectOrder,
    defaultThreadOverrides: realmDefaultThreadOverrides,
    defaultThreadOrder: realmDefaultThreadOrder,
    projectGroups: props.projectGroups,
    openThreads: [
      ...props.pinnedThreads.filter((thread) => thread.settledOverride !== "settled"),
      ...props.activeThreads,
      ...props.workingThreads,
      ...props.snoozedThreads,
    ],
  });
  const visibleRootProjectKeys = hierarchyTree.rootProjects
    .filter((node) => !node.isOverrideSlice)
    .map((node) => node.group.projectKey);
  const activityBuckets = partitionRealmActivityThreads({
    activeThreads: props.activeThreads,
    workingThreads: props.workingThreads,
    snoozedThreads: props.snoozedThreads,
    settledThreads: props.settledThreads,
    lastVisitedAtById: localLastVisitedAtById,
  });

  const revealThreadInFolders = useStableCallback((targetThreadKey: string) => {
    const hit = findThreadHierarchyPath(hierarchyTree, targetThreadKey);
    if (!hit) return;
    setRealmSectionCollapsed("projects", false);
    for (const folderId of hit.folderIds) setRealmSectionCollapsed(`folder:${folderId}`, false);
    const projectCollapseKey = hit.isOverrideSlice
      ? `project:${hit.folderIds.at(-1) ?? "root"}:${hit.projectKey}`
      : `project:${hit.projectKey}`;
    setRealmSectionCollapsed(projectCollapseKey, false);
    setRevealedThreadKey(targetThreadKey);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes cross-component reveal requests triggered from Sidebar thread context menu
  useEffect(() => {
    if (!revealThreadRequest) return;
    revealThreadInFolders(revealThreadRequest.threadKey);
    clearRevealThreadRequest();
  }, [clearRevealThreadRequest, revealThreadInFolders, revealThreadRequest]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary Show in Folders highlight after guiding the user's eye
  useEffect(() => {
    if (revealedThreadKey === null) return;
    const timer = window.setTimeout(() => setRevealedThreadKey(null), 2400);
    return () => window.clearTimeout(timer);
  }, [revealedThreadKey]);

  const handleDropProjectOnRealm = (projectKey: string, targetRealmId: string | null) => {
    setDragPayload(null);
    const next = moveProjectBetweenRealms(realms, {
      projectKey,
      sourceRealmId: activeRealm?.id ?? null,
      targetRealmId,
    });
    if (next !== realms) updateRealmData({ realms: next });
  };

  const handleDropProjectOnFolder = (projectKey: string, folderId: string | null) => {
    setDragPayload(null);
    const nextFolders = assignProjectInFolderList(activeFolders, projectKey, folderId);
    const needsRealmAdd = activeRealm !== null && !activeRealm.projectKeys.includes(projectKey);
    if (nextFolders === activeFolders && !needsRealmAdd) return;
    if (folderId !== null) setRealmSectionCollapsed(`folder:${folderId}`, false);
    updateRealmData(patchScopedFolders(folderScope, () => nextFolders, projectKey));
  };

  const handleDropProjectOnProject = (input: {
    readonly projectKey: string;
    readonly targetFolderId: string | null;
    readonly targetProjectKey: string;
    readonly placement: RealmProjectDropPlacement;
  }) => {
    setDragPayload(null);
    const patch = patchReorderProject(
      {
        ...folderScope,
        defaultProjectOrder: realmDefaultProjectOrder,
        visibleRootProjectKeys,
      },
      input,
    );
    if (patch === null) return;
    if (input.targetFolderId !== null) {
      setRealmSectionCollapsed(`folder:${input.targetFolderId}`, false);
    }
    updateRealmData(patch);
  };

  const handleDropFolderOnRoot = (folderId: string) => {
    setDragPayload(null);
    updateRealmData(
      patchScopedFolders(folderScope, (folders) => moveFolderInList(folders, folderId, null)),
    );
  };

  const handleDropFolderOnFolder = (input: {
    readonly folderId: string;
    readonly targetFolderId: string;
    readonly placement: RealmFolderDropPlacement;
  }) => {
    setDragPayload(null);
    if (input.placement === "inside") {
      setRealmSectionCollapsed(`folder:${input.targetFolderId}`, false);
    }
    updateRealmData(
      patchScopedFolders(folderScope, (folders) => placeFolderInList(folders, input)),
    );
  };

  const handleDropThreadOnFolder = (threadKey: string, folderId: string | null) => {
    setDragPayload(null);
    if (folderId !== null) setRealmSectionCollapsed(`folder:${folderId}`, false);
    updateRealmData(
      patchThreadFolderOverride(
        {
          activeRealmId: activeRealm?.id ?? null,
          realms,
          defaultThreadOverrides: realmDefaultThreadOverrides,
        },
        threadKey,
        folderId,
      ),
    );
  };

  const handleDropThreadOnThread = (input: {
    readonly threadKey: string;
    readonly targetThreadKey: string;
    readonly sourceFolderId: string | null;
    readonly targetFolderId: string | null;
    readonly placement: RealmProjectDropPlacement;
    readonly visibleSiblingThreadKeys: ReadonlyArray<string>;
  }) => {
    setDragPayload(null);
    const patch = patchReorderThread(
      {
        activeRealmId: activeRealm?.id ?? null,
        realms,
        defaultThreadOrder: realmDefaultThreadOrder,
        defaultThreadOverrides: realmDefaultThreadOverrides,
      },
      {
        threadKey: input.threadKey,
        targetThreadKey: input.targetThreadKey,
        placement: input.placement,
        visibleSiblingThreadKeys: input.visibleSiblingThreadKeys,
        ...(input.sourceFolderId !== input.targetFolderId
          ? { targetFolderOverride: input.targetFolderId }
          : {}),
      },
    );
    if (patch !== null) updateRealmData(patch);
  };

  const handleFolderContextMenu = useStableCallback(
    (
      folder: RealmHierarchyFolderNode<SidebarProjectSnapshot, EnvironmentThreadShell>,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      const folderConfig = activeFolders.find((entry) => entry.id === folder.id);
      const isNested = Boolean(folderConfig?.parentFolderId);
      const existingKeys = new Set(folderConfig?.projectKeys ?? []);
      const candidateProjects = props.projectGroups.filter(
        (group) =>
          !group.archived &&
          !existingKeys.has(group.projectKey) &&
          (activeRealm === null || activeRealm.projectKeys.includes(group.projectKey)),
      );
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-subfolder", label: gt`New subfolder`, icon: "folder-plus" },
              ...(candidateProjects.length > 0
                ? [
                    {
                      id: "add-project-group",
                      label: gt`Add project`,
                      icon: "folder",
                      children: candidateProjects.map((group) => ({
                        id: `add-project:${group.projectKey}`,
                        label: group.displayName,
                      })),
                    },
                  ]
                : []),
              { id: "edit", label: gt`Edit folder`, icon: "pencil" },
              ...(isNested
                ? [{ id: "move-to-root", label: gt`Move to root`, icon: "folder-tree" }]
                : []),
              {
                id: "delete",
                label: gt`Delete folder`,
                icon: "trash",
                destructive: true,
                separatorBefore: true,
              },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (clicked.value.startsWith("add-project:")) {
          handleDropProjectOnFolder(clicked.value.slice("add-project:".length), folder.id);
          return;
        }
        if (clicked.value === "new-subfolder") {
          setFolderDialog({
            open: true,
            mode: "create",
            parentFolderId: folder.id,
            folderId: null,
            initialName: "",
            initialIcon: null,
            initialColor: null,
          });
        } else if (clicked.value === "edit") {
          setFolderDialog({
            open: true,
            mode: "edit",
            parentFolderId: null,
            folderId: folder.id,
            initialName: folder.name,
            initialIcon: folder.icon ?? null,
            initialColor: folder.color ?? null,
          });
        } else if (clicked.value === "move-to-root") {
          handleDropFolderOnRoot(folder.id);
        } else if (clicked.value === "delete") {
          updateRealmData(
            patchDeleteScopedFolder(
              { ...folderScope, defaultThreadOverrides: realmDefaultThreadOverrides },
              folder.id,
            ),
          );
        }
      })();
    },
  );

  const handleProjectContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const currentFolderId =
        activeFolders.find((folder) => folder.projectKeys.includes(group.projectKey))?.id ?? null;
      const moveItems: ContextMenuItem[] =
        activeFolders.length > 0
          ? [
              {
                id: "move-to-folder-menu",
                label: gt`Move to folder`,
                icon: "folder",
                children: [
                  {
                    id: "move-folder:root",
                    label: gt`Root (no folder)`,
                    checked: currentFolderId === null,
                  },
                  ...activeFolders.map((folder) => ({
                    id: `move-folder:${folder.id}`,
                    label: folder.name,
                    checked: currentFolderId === folder.id,
                  })),
                ],
              },
            ]
          : [];
      props.onProjectContextMenu(group, position, source, moveItems, (actionId) => {
        if (!actionId.startsWith("move-folder:")) return false;
        const target = actionId.slice("move-folder:".length);
        handleDropProjectOnFolder(group.projectKey, target === "root" ? null : target);
        return true;
      });
    },
  );

  const realmsCollapsed = Boolean(realmCollapsedSections["realms"]);
  const pinnedCollapsed = Boolean(realmCollapsedSections["pinned"]);
  const foldersCollapsed = Boolean(realmCollapsedSections["projects"]);
  const activityCollapsed = Boolean(realmCollapsedSections["activity"]);

  return (
    <>
      <div
        ref={containerRef}
        data-testid="sidebar-realms-panes"
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {props.showRealmsPane ? (
          <>
            <div
              ref={realmsPaneRef}
              style={
                !realmsCollapsed && realmPaneHeights["realms"]
                  ? { height: `${realmPaneHeights["realms"]}px` }
                  : undefined
              }
              className={cn(
                "flex min-h-0 shrink-0 flex-col px-2",
                !realmsCollapsed && !realmPaneHeights["realms"] && "max-h-44",
              )}
            >
              <SidebarRealmsSection
                realms={realms}
                activeRealm={activeRealm}
                collapsed={realmsCollapsed}
                activityByRealmId={switcher.inactiveRealmActivity}
                dragPayload={dragPayload}
                onToggleCollapsed={() => toggleRealmSectionCollapsed("realms")}
                onSelectRealm={switcher.handleSelectRealm}
                onCreateRealm={() => switcher.setEditorState({ open: true, editingRealm: null })}
                onEditRealm={(realm) =>
                  switcher.setEditorState({ open: true, editingRealm: realm })
                }
                onDropProjectOnRealm={handleDropProjectOnRealm}
                onRealmContextMenu={switcher.handleRealmContextMenu}
              />
            </div>
            {!realmsCollapsed ? (
              <RealmPaneResizeHandle
                targetRef={realmsPaneRef}
                containerRef={containerRef}
                direction="down"
                minHeight={64}
                testId="realm-resize-realms"
                label={gt`Resize Realms section`}
                onCommit={(height) => setRealmPaneHeight("realms", height)}
                onReset={() => setRealmPaneHeight("realms", null)}
              />
            ) : (
              <div className="h-px shrink-0 bg-sidebar-border/60" />
            )}
          </>
        ) : null}

        {props.pinnedThreads.length > 0 ? (
          <>
            <div
              ref={pinnedPaneRef}
              style={
                !pinnedCollapsed && realmPaneHeights["pinned"]
                  ? { height: `${realmPaneHeights["pinned"]}px` }
                  : undefined
              }
              className={cn(
                "flex min-h-0 shrink-0 flex-col px-2",
                !pinnedCollapsed && !realmPaneHeights["pinned"] && "max-h-40",
              )}
            >
              <div
                data-testid="sidebar-realm-pinned-section"
                className="flex min-h-0 flex-1 flex-col"
              >
                <div className="shrink-0">
                  <CollapsibleSectionHeader
                    expanded={!pinnedCollapsed}
                    onClick={() => toggleRealmSectionCollapsed("pinned")}
                    accessory={
                      pinnedCollapsed ? (
                        <span className="shrink-0 tabular-nums">{props.pinnedThreads.length}</span>
                      ) : undefined
                    }
                  >
                    {gt({ context: "sidebar section" })`Pinned`}
                  </CollapsibleSectionHeader>
                </div>
                {!pinnedCollapsed ? (
                  <ScrollArea
                    hideScrollbars
                    scrollFade
                    scrollFadePadding={false}
                    viewportTabIndex={-1}
                    className="h-auto min-h-0 flex-1 [&>[data-slot=scroll-area-viewport]]:[--fade-size:0.75rem]"
                  >
                    <ul className="flex flex-col gap-px pb-1">
                      {props.pinnedThreads.map((thread) => props.renderThreadRow(thread, "pinned"))}
                    </ul>
                  </ScrollArea>
                ) : null}
              </div>
            </div>
            {!pinnedCollapsed ? (
              <RealmPaneResizeHandle
                targetRef={pinnedPaneRef}
                containerRef={containerRef}
                direction="down"
                minHeight={64}
                testId="realm-resize-pinned"
                label={gt`Resize Pinned section`}
                onCommit={(height) => setRealmPaneHeight("pinned", height)}
                onReset={() => setRealmPaneHeight("pinned", null)}
              />
            ) : (
              <div className="h-px shrink-0 bg-sidebar-border/60" />
            )}
          </>
        ) : null}

        <div
          className={cn(
            "flex flex-col overflow-hidden px-2",
            foldersCollapsed ? "shrink-0" : "min-h-[112px] flex-1",
          )}
        >
          <SidebarFoldersHierarchySection
            tree={hierarchyTree}
            hasActiveRealm={activeRealm !== null}
            collapsed={foldersCollapsed}
            collapsedMap={realmCollapsedSections}
            lastVisitedAtById={localLastVisitedAtById}
            revealedThreadKey={revealedThreadKey}
            dragPayload={dragPayload}
            draftsSlot={props.draftsSlot}
            onToggleCollapsed={() => toggleRealmSectionCollapsed("projects")}
            onToggleNode={(nodeKey) => toggleRealmSectionCollapsed(nodeKey)}
            onAddFolder={(parentFolderId) =>
              setFolderDialog({
                open: true,
                mode: "create",
                parentFolderId,
                folderId: null,
                initialName: "",
                initialIcon: null,
                initialColor: null,
              })
            }
            onDragStartPayload={setDragPayload}
            onDragEndPayload={() => setDragPayload(null)}
            onDropProjectOnFolder={handleDropProjectOnFolder}
            onDropProjectOnProject={handleDropProjectOnProject}
            onDropFolderOnRoot={handleDropFolderOnRoot}
            onDropFolderOnFolder={handleDropFolderOnFolder}
            onDropThreadOnFolder={handleDropThreadOnFolder}
            onDropThreadOnThread={handleDropThreadOnThread}
            onFolderContextMenu={handleFolderContextMenu}
            onProjectContextMenu={handleProjectContextMenu}
            onNewThreadInProject={props.onNewThreadInProject}
            renderThreadRow={(thread, section, parentRowId) =>
              props.renderThreadRow(thread, section, parentRowId)
            }
          />
        </div>

        {!activityCollapsed && !foldersCollapsed ? (
          <RealmPaneResizeHandle
            targetRef={activityPaneRef}
            containerRef={containerRef}
            direction="up"
            minHeight={80}
            testId="realm-resize-activity"
            label={gt`Resize Activity section`}
            onCommit={(height) => setRealmPaneHeight("activity", height)}
            onReset={() => setRealmPaneHeight("activity", null)}
          />
        ) : (
          <div
            className={cn(
              "h-px shrink-0 bg-sidebar-border/60",
              foldersCollapsed && activityCollapsed && "mt-auto",
            )}
          />
        )}

        <div
          ref={activityPaneRef}
          style={
            !activityCollapsed && !foldersCollapsed
              ? { height: `${realmPaneHeights["activity"] ?? 172}px` }
              : undefined
          }
          className={cn(
            "flex min-h-0 flex-col bg-sidebar px-2",
            activityCollapsed ? "shrink-0" : foldersCollapsed ? "flex-1" : "shrink-0",
          )}
        >
          <SidebarRealmActivitySection
            buckets={activityBuckets}
            settledCount={props.settledCount}
            hiddenSettledCount={props.hiddenSettledCount}
            olderSettledLoading={props.olderSettledLoading}
            olderSettledFailed={props.olderSettledFailed}
            onShowMoreSettled={props.onShowMoreSettled}
            collapsed={activityCollapsed}
            collapsedMap={realmCollapsedSections}
            onToggleCollapsed={() => toggleRealmSectionCollapsed("activity")}
            onToggleSubSection={(sectionKey, defaultCollapsed) =>
              toggleRealmSectionCollapsed(sectionKey, defaultCollapsed)
            }
            onShowInFolders={revealThreadInFolders}
            renderThreadRow={(thread, section) => props.renderThreadRow(thread, section)}
          />
        </div>
      </div>

      {props.showRealmsPane ? (
        <RealmEditorDialog
          open={switcher.editorState.open}
          editingRealm={switcher.editorState.editingRealm}
          realms={realms}
          initialProjectKeys={props.projectScopeKeys}
          projectGroups={props.projectGroups}
          onOpenChange={(open) => switcher.setEditorState((current) => ({ ...current, open }))}
          onSave={switcher.handleSaveRealm}
          onDelete={switcher.handleDeleteRealm}
        />
      ) : null}

      <RealmFolderDialog
        open={folderDialog.open}
        mode={folderDialog.mode}
        initialName={folderDialog.initialName}
        initialIcon={folderDialog.initialIcon}
        initialColor={folderDialog.initialColor}
        onOpenChange={(open) => setFolderDialog((current) => ({ ...current, open }))}
        onSubmit={({ name, icon, color }) => {
          if (folderDialog.mode === "create" && folderDialog.parentFolderId) {
            setRealmSectionCollapsed(`folder:${folderDialog.parentFolderId}`, false);
          }
          updateRealmData(
            patchScopedFolders(folderScope, (folders) =>
              folderDialog.mode === "edit" && folderDialog.folderId
                ? updateFolderInList(folders, folderDialog.folderId, { name, icon, color })
                : addFolderToList(folders, {
                    name,
                    parentFolderId: folderDialog.parentFolderId,
                    icon,
                    color,
                  }),
            ),
          );
        }}
      />
    </>
  );
}
