import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  MessageCircleQuestionIcon,
  MessagesSquareIcon,
  Undo2Icon,
  UnplugIcon,
} from "lucide-react";
import { useState } from "react";

import { useLocalStorage, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { useChildThreadFamily } from "~/state/entities";
import { useThreadPopout } from "~/threadPopoutStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Settles or un-settles a side chat. Absent while its server cannot. */
type SetSettled = ((threadRef: ScopedThreadRef, settled: boolean) => void) | undefined;

// ponytail: fixed cap of 3 subagents, like @nathanclark's design; make it a setting if asked.
const VISIBLE = 3;
/** Rows an opened list shows at first and adds per "Show more": one session can have hundreds. */
const PAGE = 20;

const AGENT_TREES_KEY = "t3code:sidebar:agent-trees";
const MAX_SAVED_AGENT_TREES = 200;
/**
 * Which threads list their children, by thread key. `all` is the last Expand all or Collapse all
 * and covers threads without their own choice.
 */
const AgentTrees = Schema.Struct({
  all: Schema.NullOr(Schema.Boolean),
  byKey: Schema.Record(Schema.String, Schema.Boolean),
});
type AgentTrees = typeof AgentTrees.Type;
const DEFAULT_AGENT_TREES: AgentTrees = { all: null, byKey: {} };

export function setAllAgentTreesExpanded(expanded: boolean) {
  writeLocalStorageValue(
    AGENT_TREES_KEY,
    { all: expanded, byKey: {} },
    DEFAULT_AGENT_TREES,
    AgentTrees,
  );
}

interface ChildNode<T> {
  readonly shell: T;
  readonly children: ReadonlyArray<ChildNode<T>>;
  /** It and everything under it is settled, so lists keep it behind their settled row. */
  readonly settled: boolean;
}

/** The side chats and subagents under a thread, nested: side chats first, each kind newest first. */
export function childThreadTree<
  T extends Pick<EnvironmentThreadShell, "id" | "createdAt" | "settledOverride" | "lineage">,
>(rootId: string, shells: ReadonlyArray<T>): ReadonlyArray<ChildNode<T>> {
  const byParent = new Map<string | null, T[]>();
  for (const shell of shells) {
    const siblings = byParent.get(shell.lineage.parentThreadId);
    if (siblings) siblings.push(shell);
    else byParent.set(shell.lineage.parentThreadId, [shell]);
  }
  const nodesUnder = (parentId: string): ReadonlyArray<ChildNode<T>> =>
    (byParent.get(parentId) ?? [])
      .toSorted(
        (a, b) =>
          Number(b.lineage.sideChat === true) - Number(a.lineage.sideChat === true) ||
          Date.parse(b.createdAt) - Date.parse(a.createdAt),
      )
      .map((shell) => {
        const children = nodesUnder(shell.id);
        return {
          shell,
          children,
          settled: shell.settledOverride === "settled" && children.every((child) => child.settled),
        };
      });
  return nodesUnder(rootId);
}

/** The side chats under a thread, at any depth, that are not settled yet. */
export function openSideChatsUnder<
  T extends Pick<EnvironmentThreadShell, "id" | "createdAt" | "settledOverride" | "lineage">,
>(rootId: string, shells: ReadonlyArray<T>): ReadonlyArray<T> {
  const collect = (nodes: ReadonlyArray<ChildNode<T>>): ReadonlyArray<T> =>
    nodes.flatMap(({ shell, children }) => [
      ...(shell.lineage.sideChat === true && shell.settledOverride !== "settled" ? [shell] : []),
      ...collect(children),
    ]);
  return collect(childThreadTree(rootId, shells));
}

function useAgentTrees() {
  const [trees, setTrees] = useLocalStorage(AGENT_TREES_KEY, DEFAULT_AGENT_TREES, AgentTrees);
  return {
    /** Until the user chooses, a list is open while it has something that is not settled. */
    isOpen: (key: string, nodes: ReadonlyArray<ChildNode<unknown>>) =>
      trees.byKey[key] ?? (trees.all !== false && nodes.some((node) => !node.settled)),
    /** The user opened this list, so it shows more than the first few subagents. */
    isChosen: (key: string) => (trees.byKey[key] ?? trees.all) === true,
    setExpanded: (key: string, expanded: boolean) =>
      setTrees((current) => {
        const rest = Object.entries(current.byKey).filter(([other]) => other !== key);
        const saved = rest.slice(1 - MAX_SAVED_AGENT_TREES);
        return { ...current, byKey: Object.fromEntries([...saved, [key, expanded]]) };
      }),
  };
}

/** Sits in the gutter before a row's icon, out of the flow, so titles line up with or without it. */
function ChildrenToggle(props: {
  readonly rowId: string;
  readonly title: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-sidebar-disclosure-for={props.rowId}
      aria-expanded={props.expanded}
      aria-label={gt`Side chats and subagents of ${{ title: props.title }}`}
      onClick={(event) => {
        // Inside a session row, a click would also open the session.
        event.stopPropagation();
        props.onToggle();
      }}
      className={cn(
        "absolute inset-y-0 start-0 z-20 flex w-4 cursor-pointer items-center rounded-md text-icon-muted outline-none hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.className,
      )}
    >
      <ChevronDownIcon aria-hidden className={cn("size-3", !props.expanded && "-rotate-90")} />
    </button>
  );
}

/** The chevron on a session row. Sessions without side chats or subagents have none. */
export function SidebarSubagentsToggle({
  threadRef,
  title,
  className,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly title: string;
  readonly className?: string | undefined;
}) {
  const { isOpen, setExpanded } = useAgentTrees();
  const nodes = childThreadTree(threadRef.threadId, useChildThreadFamily(threadRef));
  if (nodes.length === 0) return null;
  const threadKey = scopedThreadKey(threadRef);
  const expanded = isOpen(threadKey, nodes);
  return (
    <ChildrenToggle
      rowId={threadKey}
      title={title}
      expanded={expanded}
      onToggle={() => setExpanded(threadKey, !expanded)}
      className={className}
    />
  );
}

/**
 * A session's side chats and subagents, listed under its row. Settled ones wait behind a count.
 * Design after @nathanclark (x.com/nathanclark/status/2130445090837704962).
 */
export function SidebarNestedSubagents({
  threadRef,
  onSetSettled,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onSetSettled: SetSettled;
}) {
  const { isOpen } = useAgentTrees();
  const nodes = childThreadTree(threadRef.threadId, useChildThreadFamily(threadRef));
  const threadKey = scopedThreadKey(threadRef);
  if (nodes.length === 0 || !isOpen(threadKey, nodes)) return null;
  return (
    <ChildList
      nodes={nodes}
      ownerKey={threadKey}
      parentRow={threadKey}
      inSettled={false}
      onSetSettled={onSetSettled}
    />
  );
}

interface ChildListProps {
  readonly nodes: ReadonlyArray<ChildNode<EnvironmentThreadShell>>;
  /** The key of the thread whose children these are. */
  readonly ownerKey: string;
  /** The sidebar row these rows sit under, for arrow keys. */
  readonly parentRow: string;
  /** The user already opened the settled row above, so nothing here hides again. */
  readonly inSettled: boolean;
  readonly onSetSettled: SetSettled;
}

function ChildList({ nodes, ownerKey, parentRow, inSettled, onSetSettled }: ChildListProps) {
  const gt = useGT();
  const { isChosen } = useAgentTrees();
  const [settledOpen, setSettledOpen] = useState(false);
  const current = inSettled ? nodes : nodes.filter((node) => !node.settled);
  const settled = inSettled ? [] : nodes.filter((node) => node.settled);
  const sideChats = current.filter((node) => node.shell.lineage.sideChat === true).length;
  const settledRow = `${parentRow}:settled`;
  return (
    <ul className="flex flex-col gap-0.5 ps-4 pt-0.5" aria-label={gt`Subagents and side chats`}>
      <ChildRows
        nodes={current}
        first={isChosen(ownerKey) ? PAGE : sideChats + VISIBLE}
        parentRow={parentRow}
        inSettled={inSettled}
        onSetSettled={onSetSettled}
      />
      {settled.length > 0 ? (
        <li>
          <button
            type="button"
            data-sidebar-row={settledRow}
            data-sidebar-parent={parentRow}
            aria-expanded={settledOpen}
            onClick={() => setSettledOpen(!settledOpen)}
            className="flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md ps-4 pe-1 text-left text-xs text-secondary-label outline-none hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span className="flex size-4 shrink-0 items-center justify-center">
              <ChevronDownIcon aria-hidden className={cn("size-3", !settledOpen && "-rotate-90")} />
            </span>
            <span>{gt`${{ count: settled.length }} settled`}</span>
          </button>
          {settledOpen ? (
            <ul className="flex flex-col gap-0.5 pt-0.5">
              <ChildRows
                nodes={settled}
                first={PAGE}
                parentRow={settledRow}
                inSettled
                onSetSettled={onSetSettled}
              />
            </ul>
          ) : null}
        </li>
      ) : null}
    </ul>
  );
}

function ChildRows(props: {
  readonly nodes: ReadonlyArray<ChildNode<EnvironmentThreadShell>>;
  /** Rows shown before the user asks for more. */
  readonly first: number;
  readonly parentRow: string;
  readonly inSettled: boolean;
  readonly onSetSettled: SetSettled;
}) {
  const gt = useGT();
  const [extra, setExtra] = useState(0);
  const shown = props.nodes.slice(0, props.first + extra);
  const hidden = props.nodes.length - shown.length;
  return (
    <>
      {shown.map((node) => (
        <ChildRow
          key={node.shell.id}
          node={node}
          parentRow={props.parentRow}
          inSettled={props.inSettled}
          onSetSettled={props.onSetSettled}
        />
      ))}
      {hidden > 0 ? (
        <li>
          <button
            type="button"
            data-sidebar-row={`${props.parentRow}:more`}
            data-sidebar-parent={props.parentRow}
            className="h-6 cursor-pointer rounded-md ps-9.5 pe-2 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => setExtra(extra + PAGE)}
          >
            {gt`Show ${{ count: Math.min(hidden, PAGE) }} more`}
          </button>
        </li>
      ) : null}
    </>
  );
}

/** Whether the thread is on screen: as the main chat, or in the tab open beside it. */
function useIsThreadOnScreen(ref: ScopedThreadRef): boolean {
  const route = useThreadRouteTarget();
  const mainRef = route?.kind === "server" ? route.threadRef : null;
  // A chat in its own window leaves no side conversation in this one.
  const poppedOut = useThreadPopout(mainRef) !== undefined;
  const besideMain = useRightPanelStore((state) => {
    const surface = selectActiveRightPanelSurface(state.byThreadKey, mainRef);
    return surface?.kind === "thread" && surface.threadId === ref.threadId;
  });
  if (mainRef?.environmentId !== ref.environmentId) return false;
  return mainRef.threadId === ref.threadId || (besideMain && !poppedOut);
}

function ChildRow({
  node: { shell, children },
  parentRow,
  inSettled,
  onSetSettled,
}: {
  readonly node: ChildNode<EnvironmentThreadShell>;
  readonly parentRow: string;
  readonly inSettled: boolean;
  readonly onSetSettled: SetSettled;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isOpen, setExpanded } = useAgentTrees();
  const ref = scopeThreadRef(shell.environmentId, shell.id);
  const key = scopedThreadKey(ref);
  const rowId = `agent:${key}`;
  const onScreen = useIsThreadOnScreen(ref);
  const expanded = isOpen(key, children);
  const count = inSettled ? children.length : children.filter((child) => !child.settled).length;
  const sideChat = shell.lineage.sideChat === true;
  const isSettled = shell.settledOverride === "settled";
  const settleLabel = isSettled ? gt`Un-settle thread` : gt`Settle thread`;
  const status = inSettled ? null : <ChildStatus shell={shell} threadKey={key} />;
  // A side chat is a conversation, so it reads like a session row. A subagent stays in the back.
  const icon = sideChat ? (
    <MessagesSquareIcon aria-hidden className="size-3.5 shrink-0 text-sidebar-foreground/75" />
  ) : (
    <BotIcon aria-hidden className="size-3 shrink-0 opacity-60" />
  );
  return (
    <li>
      <div
        className={cn(
          "group/child-row relative flex min-w-0 items-center",
          sideChat ? "text-sm text-sidebar-foreground" : "text-xs text-muted-foreground",
        )}
      >
        {children.length > 0 ? (
          <ChildrenToggle
            rowId={rowId}
            title={shell.title}
            expanded={expanded}
            onToggle={() => setExpanded(key, !expanded)}
          />
        ) : null}
        <button
          type="button"
          data-sidebar-row={rowId}
          data-sidebar-parent={parentRow}
          aria-current={onScreen ? "true" : undefined}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md ps-4 pe-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            sideChat ? "h-7" : "h-6",
            // The same mark as the open session's row.
            onScreen
              ? "bg-sidebar-row-active text-sidebar-foreground not-focus-visible:light:ring-1 not-focus-visible:light:ring-inset not-focus-visible:light:ring-sidebar-border/70 forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2"
              : "hover:bg-sidebar-row-hover hover:text-foreground",
          )}
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              // A side chat opens as a tab beside its parent, like everywhere else.
              params: buildThreadRouteParams(resolveThreadOpenRoute(ref, shell.source, false)),
            })
          }
        >
          <span className="flex size-4 shrink-0 items-center justify-center">{icon}</span>
          <span className="min-w-0 flex-1 truncate">{shell.title}</span>
          {count > 0 && !expanded ? (
            <span className="shrink-0 text-xs tabular-nums">{count}</span>
          ) : null}
          {sideChat && onSetSettled ? (
            // Always the width of a status icon, so the title keeps its room when Settle shows.
            <span className="flex w-3.5 shrink-0 group-any-hover/child-row:opacity-0 group-has-[[data-settle]:focus-visible]/child-row:opacity-0">
              {status}
            </span>
          ) : (
            status
          )}
        </button>
        {sideChat && onSetSettled ? (
          <SharedTooltipTrigger
            side="right"
            label={settleLabel}
            render={
              <button
                type="button"
                data-settle
                aria-label={settleLabel}
                onClick={() => onSetSettled(ref, !isSettled)}
                className="pointer-events-none absolute inset-y-0 end-0 flex cursor-pointer items-center rounded-md ps-1.5 pe-2.5 text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-any-hover/child-row:pointer-events-auto group-any-hover/child-row:opacity-100"
              />
            }
          >
            {isSettled ? <Undo2Icon className="size-3.5" /> : <CheckIcon className="size-3.5" />}
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {children.length > 0 && expanded ? (
        <ChildList
          nodes={children}
          ownerKey={key}
          parentRow={rowId}
          inSettled={inSettled}
          onSetSettled={onSetSettled}
        />
      ) : null}
    </li>
  );
}

/** The status icons of session rows: a dashed ring at work, a check for a result not opened yet. */
function ChildStatus({
  shell,
  threadKey,
}: {
  readonly shell: EnvironmentThreadShell;
  readonly threadKey: string;
}) {
  const gt = useGT();
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[threadKey]);
  const thread = {
    ...shell,
    lastVisitedAt: resolveThreadLastVisitedAt(shell.lastVisitedAt, localLastVisitedAt),
  };
  const [Icon, label, className] = (() => {
    switch (resolveThreadListRowStatus(thread)) {
      case "preparing":
      case "working":
        return [
          CircleDashedIcon,
          gt({ context: "thread status" })`Working`,
          "text-info-foreground",
        ] as const;
      case "waiting":
        return [
          CircleDotDashedIcon,
          gt({ context: "thread status" })`Waiting`,
          "text-muted-foreground",
        ] as const;
      case "approval":
      case "input":
      case "action":
      case "request":
        return [MessageCircleQuestionIcon, gt`Needs you`, "text-warning-foreground"] as const;
      case "connecting":
      case "reconnecting":
      case "offline":
        return [UnplugIcon, gt`Offline`, "text-muted-foreground"] as const;
      case "limited":
      case "failed":
        return [
          CircleAlertIcon,
          gt({ context: "thread status" })`Failed`,
          "text-error-foreground",
        ] as const;
      case "ready":
        return hasUnseenCompletion(thread)
          ? ([
              CircleCheckIcon,
              gt({ context: "thread status" })`Done`,
              "text-success-foreground",
            ] as const)
          : [null, "", ""];
    }
  })();
  return Icon === null ? null : (
    <Icon role="img" aria-label={label} className={cn("size-3.5 shrink-0", className)} />
  );
}
