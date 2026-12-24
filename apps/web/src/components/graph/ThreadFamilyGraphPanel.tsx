import { useAtomValue } from "@effect/atom-react";
import {
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { formatModelSelectionEffort } from "@t3tools/client-runtime/state/thread-execution";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BotIcon,
  ChevronRightIcon,
  GitForkIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { cn } from "~/lib/utils";
import {
  useChildThreadFamily,
  useThreadProjection,
  useVisibleThreadShells,
} from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { sidebarProviderEntriesAtom } from "../Sidebar";
import type { SidebarProviderEntry } from "../sidebar/SidebarThreadRow";
import { ScrollArea } from "../ui/scroll-area";
import {
  buildThreadFamily,
  familySize,
  type FamilyKind,
  type FamilyNode,
} from "./threadFamilyLayout";

type NodeState = "working" | "needs-you" | "idle";

function nodeState(thread: EnvironmentThreadShell): NodeState {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput || thread.pendingSubagentRequest)
    return "needs-you";
  return isThreadWorking(thread) ? "working" : "idle";
}

const KIND_ICON: Record<FamilyKind, typeof BotIcon> = {
  root: MessageSquareIcon,
  fork: GitForkIcon,
  subagent: BotIcon,
  "side-chat": MessagesSquareIcon,
};

/** Provider entry, model name and reasoning level of a thread's current model. */
function describeModel(
  thread: EnvironmentThreadShell,
  entries: ReadonlyMap<string, SidebarProviderEntry> | undefined,
) {
  const selection = thread.modelSelection;
  const entry = entries?.get(thread.runtime?.providerInstanceId ?? selection.instanceId);
  const model = entry?.models.find((candidate) => candidate.slug === selection.model);
  return {
    entry,
    provider: thread.runtime?.providerName ?? entry?.displayName ?? selection.instanceId,
    model: model?.name ?? selection.model,
    effort: formatModelSelectionEffort(selection, entry?.models ?? []),
  };
}

/**
 * The open thread's family (its root and every fork, subagent and side chat) as an indented
 * tree of full-width rows, so it fits any panel width. Click a row to open that thread; the
 * chevron expands it to show model details and token usage.
 */
export function ThreadFamilyGraphPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  // The thread list leaves finished subagents out, so they come from the family.
  const children = useChildThreadFamily(threadRef);
  const childIds = new Set(children.map((child) => child.id));
  const others = useVisibleThreadShells().filter(
    (shell) => shell.environmentId === threadRef.environmentId && !childIds.has(shell.id),
  );
  const tree = buildThreadFamily([...others, ...children], threadRef.threadId);

  if (tree === null || tree.children.length === 0)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        {gt`This thread has no forks, subagents or side chats yet.`}
      </p>
    );

  return (
    <ScrollArea className="min-h-0 flex-1" observeContent>
      <div className="flex flex-col gap-3 p-3">
        <p className="text-xs text-muted-foreground">
          {gt`${{ count: familySize(tree) }} threads in this family`}
        </p>
        <ul role="tree" aria-label={gt`Thread family`} className="flex flex-col">
          <FamilyRow node={tree} threadRef={threadRef} />
        </ul>
      </div>
    </ScrollArea>
  );
}

function FamilyRow({
  node,
  threadRef,
}: {
  readonly node: FamilyNode<EnvironmentThreadShell>;
  readonly threadRef: ScopedThreadRef;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);
  const entries = useAtomValue(sidebarProviderEntriesAtom).get(threadRef.environmentId);
  const state = nodeState(node.thread);
  const current = node.thread.id === threadRef.threadId;
  const Icon = KIND_ICON[node.kind];
  const info = describeModel(node.thread, entries);
  const kindLabel = {
    root: gt`Root thread`,
    fork: gt`Fork`,
    subagent: gt`Subagent`,
    "side-chat": gt`Side chat`,
  }[node.kind];
  const muted = current ? "opacity-80" : "text-muted-foreground";
  const subagent = node.kind === "subagent";
  const sideChat = node.kind === "side-chat";
  // Under a settled thread everything is settled, and the user already opened it.
  const settled = node.settled ? [] : node.children.filter((child) => child.settled);
  const listed = node.settled ? node.children : node.children.filter((child) => !child.settled);
  return (
    <li role="treeitem" aria-current={current ? "true" : undefined} aria-expanded={expanded}>
      <div
        className={cn(
          "flex min-w-0 flex-col rounded-md border transition-colors",
          subagent ? "text-xs" : "text-sm",
          current
            ? "border-primary/60 bg-accent text-accent-foreground"
            : subagent
              ? "border-transparent text-muted-foreground"
              : "border-border bg-card",
        )}
      >
        <div className="flex min-w-0 items-start">
          <button
            type="button"
            className={cn(
              "flex min-w-0 flex-1 items-start gap-2 rounded-md ps-2.5 text-left hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring",
              subagent ? "py-1" : "py-2",
            )}
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(
                  scopeThreadRef(threadRef.environmentId, node.thread.id),
                ),
              })
            }
          >
            <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", !sideChat && muted)} />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className={cn("line-clamp-2 break-words", sideChat && "font-medium")}>
                {node.thread.title}
              </span>
              <span className={cn("flex min-w-0 items-center gap-1 text-2xs", muted)}>
                {info.entry ? (
                  <ProviderInstanceIcon
                    driverKind={info.entry.driverKind}
                    displayName={info.provider}
                    accentColor={info.entry.accentColor}
                    acpRegistryAgentId={info.entry.acpRegistryAgentId}
                    acpRegistryIconUrl={info.entry.acpRegistryIconUrl}
                    iconClassName="size-3 shrink-0"
                  />
                ) : null}
                <span className="min-w-0 truncate">
                  {[kindLabel, info.model, info.effort].filter(Boolean).join(" · ")}
                </span>
              </span>
            </span>
            {state === "idle" ? null : <StatePill state={state} />}
          </button>
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? gt`Hide details` : gt`Show details`}
            className="shrink-0 rounded-md p-2 hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => setExpanded((open) => !open)}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 transition-transform", muted, expanded && "rotate-90")}
            />
          </button>
        </div>
        {expanded ? (
          <ThreadDetails threadRef={scopeThreadRef(threadRef.environmentId, node.thread.id)}>
            <Detail label={gt`Provider`}>{info.provider}</Detail>
            <Detail label={gt`Model`}>{info.model}</Detail>
            <Detail label={gt`Reasoning`}>{info.effort ?? gt`Default`}</Detail>
          </ThreadDetails>
        ) : null}
      </div>
      {node.children.length > 0 ? (
        <ul role="group" className="ms-3 flex flex-col gap-1 border-s border-border ps-3 pt-1">
          {listed.map((child) => (
            <FamilyRow key={child.thread.id} node={child} threadRef={threadRef} />
          ))}
          {settled.length > 0 ? (
            <li role="treeitem" aria-expanded={settledOpen}>
              <button
                type="button"
                className="flex items-center gap-2 rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => setSettledOpen((open) => !open)}
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn("size-3.5 transition-transform", settledOpen && "rotate-90")}
                />
                {gt`${{ count: settled.length }} settled`}
              </button>
              {settledOpen ? (
                <ul role="group" className="flex flex-col gap-1">
                  {settled.map((child) => (
                    <FamilyRow key={child.thread.id} node={child} threadRef={threadRef} />
                  ))}
                </ul>
              ) : null}
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

function StatePill({ state }: { readonly state: Exclude<NodeState, "idle"> }) {
  const gt = useGT();
  return (
    <span
      className={cn(
        "mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-2xs",
        state === "working"
          ? "bg-primary/15 text-primary"
          : "bg-warning/15 text-warning-foreground",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          state === "working" ? "animate-pulse bg-primary" : "bg-warning",
        )}
      />
      {state === "working" ? gt`Working` : gt`Needs you`}
    </span>
  );
}

function Detail({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/**
 * Model details plus token usage. Usage lives in the thread's full projection, so it loads only
 * while a row is expanded.
 */
function ThreadDetails({
  threadRef,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const providerThread = projection?.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  const usage =
    projection === null
      ? null
      : latestProviderTurnTokenUsage(keptProviderTurns(projection), projection, providerThread);
  const tokens = (value: number | null | undefined) =>
    formatContextWindowTokens(value ?? null, locale);
  const max = usage?.maxTokens ?? null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-border px-2.5 py-2 text-xs">
      {children}
      {projection === null ? (
        <Detail label={gt`Usage`}>{gt`Loading…`}</Detail>
      ) : usage === null ? (
        <Detail label={gt`Usage`}>{gt`No usage reported yet`}</Detail>
      ) : (
        <>
          <Detail label={gt`Context`}>
            {max
              ? `${tokens(usage.usedTokens)} / ${tokens(max)} (${Math.round((usage.usedTokens / max) * 100)}%)`
              : tokens(usage.usedTokens)}
          </Detail>
          <Detail label={gt`Last call`}>
            {gt`${{ input: tokens(usage.inputTokens) }} in · ${{ cached: tokens(usage.cachedInputTokens) }} cached · ${{ output: tokens(usage.outputTokens) }} out`}
          </Detail>
        </>
      )}
    </dl>
  );
}
