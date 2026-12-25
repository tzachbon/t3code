import { workflowReferenceThreadId } from "@t3tools/client-runtime/workflows";
import { resolveWorkspaceFilePath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useLocale } from "gt-react";
import { ChevronRightIcon, SearchIcon } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import { useProjects, useThreadShells, useVisibleThreadShells } from "~/state/entities";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { WorkflowGraph, duration } from "./WorkflowGraph";
import {
  fromT3Run,
  parseSwarmRun,
  swarmFolders,
  type FlowRun,
  type SwarmFolder,
} from "./workflowFlow";

const SWARM_REFRESH_MS = 5_000;
const FOLDER_BATCH = 8;

function useProjectRoots() {
  const projects = useProjects();
  return new Map(
    projects
      .filter((project) => !project.isScratch)
      .map((project) => [`${project.environmentId}:${project.id}`, project.workspaceRoot]),
  );
}

export function WorkflowPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  // A thread the tag filter hides still shares its folder.
  const shells = useThreadShells();
  const projectRoots = useProjectRoots();
  const { environmentId, threadId } = threadRef;
  const local = shells.filter((shell) => shell.environmentId === environmentId);
  const chat = local.find((shell) => shell.id === threadId);
  const origin = chat?.workflowRun;
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const related =
    live.data?.runs.filter(
      (run) => run.subject && workflowReferenceThreadId(run.subject) === threadId,
    ) ?? [];
  const linked = useEnvironmentQuery(
    origin &&
      !(origin.environmentId === environmentId && related.some((run) => run.runId === origin.runId))
      ? serverEnvironment.workflowRun({
          environmentId: origin.environmentId,
          input: { runId: origin.runId },
        })
      : null,
  );
  const rootOf = (shell: (typeof local)[number]) =>
    shell.worktreePath ?? projectRoots.get(`${environmentId}:${shell.projectId}`);
  const root = chat && rootOf(chat);
  // Srulik logs have no chat ID. Exclude other worktrees even when nested under this one.
  let shared = false;
  const nested: string[] = [];
  if (root) {
    for (const other of local) {
      if (other.id === threadId) continue;
      const path = rootOf(other);
      if (!path) continue;
      const relative = workspaceRelativeFilePath(path, root);
      if (relative === null) continue;
      if (relative !== ".") nested.push(path);
      else if (
        (other.lineage.relationshipToParent !== "subagent" && !other.lineage.sideChat) ||
        other.lineage.rootThreadId !== threadId
      ) {
        shared = true;
        break;
      }
    }
  }
  return (
    <ScrollArea
      key={JSON.stringify([environmentId, threadId])}
      className="min-h-0 flex-1"
      observeContent
      aria-label={gt`Workflows for this chat`}
    >
      <div className="flex flex-col gap-2 p-3">
        {origin && linked.data && (
          <RunCard
            run={fromT3Run(linked.data.run, linked.data)}
            environmentId={origin.environmentId}
            defaultOpen
          />
        )}
        {related.map((run) => (
          <RunCard
            key={run.runId}
            run={fromT3Run(run, null)}
            environmentId={environmentId}
            defaultOpen
          />
        ))}
        {chat && root && !shared && (
          <SwarmFolderRuns
            folder={{ environmentId, root, threadTitle: chat.title }}
            nested={nested}
          />
        )}
        {live.error && <QueryNotice query={live} />}
        {linked.error && (
          <p role="alert" className="text-xs text-destructive">
            {linked.error}
          </p>
        )}
        <p className="hidden text-xs text-muted-foreground only:block">
          {live.isPending || linked.isPending
            ? gt`Looking for workflows…`
            : gt`No workflows linked to this chat.`}
        </p>
        {shared && (
          <p className="text-xs text-muted-foreground">{gt`Runs in this shared folder appear in Workflow overview.`}</p>
        )}
      </div>
    </ScrollArea>
  );
}

export function WorkflowOverview({
  environmentIds,
}: {
  readonly environmentIds: readonly EnvironmentId[];
}) {
  const folders = swarmFolders(useVisibleThreadShells(), useProjectRoots());
  const [limit, setLimit] = useState(FOLDER_BATCH);
  const scanning = limit < folders.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stagger project index requests while the panel is mounted.
  useEffect(() => {
    if (!scanning) return;
    const timer = setTimeout(() => setLimit(limit + FOLDER_BATCH), 500);
    return () => clearTimeout(timer);
  }, [limit, scanning]);
  return (
    <OverviewList scanning={scanning}>
      {environmentIds.map((id) => (
        <T3Runs key={id} environmentId={id} />
      ))}
      {folders.slice(0, limit).map((folder) => (
        <SwarmFolderRuns
          key={JSON.stringify([folder.environmentId, folder.root])}
          folder={folder}
          folders={folders}
        />
      ))}
    </OverviewList>
  );
}

type RunEntry = {
  run: FlowRun;
  environmentId: EnvironmentId;
  origin?: string;
  truncated?: boolean;
};
const RegisterRun = createContext<((id: string, entry: RunEntry) => () => void) | null>(null);

function useRunLabels() {
  const gt = useGT();
  return {
    running: gt`Working`,
    waiting: gt`Needs you`,
    done: gt`Done`,
    failed: gt`Failed`,
    stopped: gt`Stopped`,
  };
}

function OverviewList({ children, scanning }: { children: ReactNode; scanning: boolean }) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [entries, setEntries] = useState(new Map<string, RunEntry>());
  const [register] = useState(() => (id: string, entry: RunEntry) => {
    setEntries((prev) => new Map(prev).set(id, entry));
    return () =>
      setEntries((prev) => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
  });
  const labels = useRunLabels();
  const query = search.trim().toLowerCase();
  const matches = Array.from(entries)
    .filter(([, entry]) =>
      [
        entry.run.title,
        entry.origin,
        entry.run.source,
        entry.run.status,
        labels[entry.run.status],
        entry.run.source === "t3" ? gt`T3 workflow` : gt`Srulik`,
        entry.truncated ? gt`Partial log` : null,
      ].some((value) => value?.toLowerCase().includes(query)),
    )
    .sort(([, a], [, b]) => (b.run.updatedAt ?? 0) - (a.run.updatedAt ?? 0));
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-3 px-4 pt-4 pb-2">
        <SearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-32 flex-1">
          <Input
            type="search"
            aria-label={gt`Search workflows`}
            placeholder={gt`Search workflows`}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </div>
        <span className="shrink-0 text-xs text-muted-foreground">{gt`Recent activity`}</span>
      </div>
      <ScrollArea className="min-h-0 flex-1" observeContent aria-label={gt`Workflows`}>
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-2 px-4 pt-1 pb-4">
          <RegisterRun.Provider value={register}>{children}</RegisterRun.Provider>
          {matches.map(([id, entry]) => (
            <RunCard key={id} {...entry} defaultOpen={false} overview />
          ))}
          <p
            role="status"
            data-workflow-loading={scanning ? true : undefined}
            className={cn("text-sm text-muted-foreground", !scanning && "hidden only:block")}
          >
            {scanning
              ? gt`Looking for workflows…`
              : query
                ? gt`No matching workflows`
                : gt`No T3 or Srulik runs found in accessible thread folders.`}
          </p>
        </div>
      </ScrollArea>
    </div>
  );
}

function DiscoveredRun({ entry }: { entry: RunEntry }) {
  const register = useContext(RegisterRun);
  const { run, environmentId } = entry;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the sorted overview in sync with independently mounted file and server queries.
  useLayoutEffect(
    () => register?.(JSON.stringify([environmentId, run.source, run.id]), entry),
    [register, entry, environmentId, run],
  );
  return register ? null : (
    <RunCard {...entry} defaultOpen={run.status === "running" || run.status === "waiting"} />
  );
}

function QueryNotice({
  query,
}: {
  query: { data: unknown; isPending: boolean; error: string | null; refresh: () => void };
}) {
  const gt = useGT();
  if (query.error)
    return (
      <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
        <span className="min-w-0 break-words">{query.error}</span>
        <Button size="sm" variant="outline" onClick={() => query.refresh()}>{gt`Retry`}</Button>
      </div>
    );
  return !query.data && query.isPending ? (
    <p
      role="status"
      data-workflow-loading
      className="text-sm text-muted-foreground [&:has(~[data-workflow-loading])]:hidden"
    >{gt`Looking for workflows…`}</p>
  ) : null;
}

function T3Runs({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  return (
    <>
      <QueryNotice query={live} />
      {live.data?.runs.map((run) => (
        <DiscoveredRun key={run.runId} entry={{ run: fromT3Run(run, null), environmentId }} />
      ))}
    </>
  );
}

/** srulik graph run logs in one thread folder, as that folder's file index finds them. */
function SwarmFolderRuns({
  folder,
  nested,
  folders,
}: {
  readonly folder: SwarmFolder;
  readonly nested?: readonly string[];
  readonly folders?: readonly SwarmFolder[];
}) {
  const access = useFilesystemReadAccess(folder.environmentId);
  const search = useEnvironmentQuery(
    access.canReadFiles
      ? projectEnvironment.searchEntries({
          environmentId: folder.environmentId,
          input: { cwd: folder.root, query: "run.jsonl", limit: 200, kind: "file" },
        })
      : null,
  );
  const paths = (search.data?.entries ?? [])
    .map((entry) => entry.path.replaceAll("\\", "/"))
    // Test fixtures in cloned repos are not runs.
    .filter(
      (path) =>
        (path === "run.jsonl" || path.endsWith("/run.jsonl")) && !path.split("/").includes("tests"),
    );
  return (
    <>
      <QueryNotice query={search} />
      {paths.map((path) => {
        const absolute = resolveWorkspaceFilePath(path, folder.root);
        if (
          nested?.some((root) => workspaceRelativeFilePath(absolute, root) !== null) ||
          folders?.some(
            (other) =>
              other.environmentId === folder.environmentId &&
              other !== folder &&
              workspaceRelativeFilePath(absolute, other.root) !== null &&
              workspaceRelativeFilePath(other.root, folder.root) !== null,
          )
        )
          return null;
        return <SwarmRunCard key={path} folder={folder} path={path} />;
      })}
    </>
  );
}

/** One srulik run card, re-reading its log while mounted since the graph keeps appending to it. */
function SwarmRunCard({ folder, path }: { readonly folder: SwarmFolder; readonly path: string }) {
  const read = useEnvironmentQuery(
    projectEnvironment.readFile({
      environmentId: folder.environmentId,
      input: { cwd: folder.root, relativePath: path },
    }),
  );
  const run = read.data
    ? parseSwarmRun(resolveWorkspaceFilePath(path, folder.root), read.data.contents)
    : null;
  const live =
    run !== null && run.stages.length > 0 && run.endedAt === null && !read.data?.truncated;
  const refresh = useEffectEvent(() => {
    // A finished run's log no longer changes.
    if (!read.isPending) read.refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interval re-reading a run log another process appends to
  useEffect(() => {
    if (!live) return;
    const id = setInterval(refresh, SWARM_REFRESH_MS);
    return () => clearInterval(id);
  }, [live]);

  return (
    <>
      <QueryNotice query={read} />
      {run && run.stages.length > 0 && (
        <DiscoveredRun
          entry={{
            run,
            origin: folder.threadTitle,
            truncated: read.data?.truncated === true,
            environmentId: folder.environmentId,
          }}
        />
      )}
    </>
  );
}

function RunCard({
  run,
  origin,
  environmentId,
  defaultOpen,
  truncated,
  overview,
}: {
  readonly overview?: boolean;
  readonly run: FlowRun;
  /** The thread whose folder holds the run, for runs found on disk. */
  readonly origin?: string;
  readonly environmentId: EnvironmentId;
  readonly defaultOpen: boolean;
  readonly truncated?: boolean;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(defaultOpen);
  // A T3 run's steps load only while its card is open.
  const detail = useEnvironmentQuery(
    open && run.source === "t3"
      ? serverEnvironment.workflowRun({ environmentId, input: { runId: run.id } })
      : null,
  );
  const shown = run.source === "t3" && detail.data ? fromT3Run(detail.data.run, detail.data) : run;
  const done = shown.steps.filter((step) => step.status === "done").length;
  const statusWord = useRunLabels()[shown.status];
  const locale = useLocale();
  return (
    <section className="min-w-0 overflow-hidden rounded-lg border border-border bg-card text-sm">
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full min-w-0 flex-wrap items-start gap-2 rounded-md px-2.5 py-2 text-left hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "mt-0.5 size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform",
            open && "rotate-90",
          )}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 font-medium break-words">{shown.title}</span>
          {origin ? <span className="truncate text-xs text-muted-foreground">{origin}</span> : null}
          <span className="text-xs text-muted-foreground">
            {[
              shown.source === "srulik" ? gt`Srulik` : gt`T3 workflow`,
              truncated ? gt`Partial log` : statusWord,
              shown.steps.length > 0
                ? gt`${{ done }}/${{ total: shown.steps.length }} steps`
                : null,
              duration(shown.startedAt, shown.endedAt),
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        {overview && shown.updatedAt !== null && (
          <time
            className="shrink-0 text-xs text-muted-foreground"
            dateTime={new Date(shown.updatedAt).toISOString()}
          >
            {new Date(shown.updatedAt).toLocaleString(locale, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </time>
        )}
      </button>
      {open &&
        (shown.steps.length === 0 ? (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {detail.error ?? (detail.isPending ? gt`Loading…` : gt`No steps yet`)}
          </p>
        ) : (
          <WorkflowGraph run={shown} environmentId={environmentId} />
        ))}
    </section>
  );
}
