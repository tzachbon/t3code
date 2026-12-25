import { RegistryContext } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type WorkflowRun,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { environmentProjects, projectEnvironment } from "~/state/projects";
import { serverEnvironment } from "~/state/server";
import { environmentSession } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { makeThreadFixture, type ThreadFixtureOverrides } from "~/test-fixtures";
import { render } from "../../../test/render";
import { WorkflowGraph } from "./WorkflowGraph";
import { WorkflowOverview, WorkflowPanel } from "./WorkflowPanel";
import { parseSwarmRun } from "./workflowFlow";

const env = EnvironmentId.make("local");
const remoteEnv = EnvironmentId.make("remote");
const shell = (id: string, worktreePath: string, extra: ThreadFixtureOverrides = {}) =>
  makeThreadFixture({
    environmentId: env,
    id: ThreadId.make(id),
    projectId: ProjectId.make("p"),
    title: id,
    worktreePath,
    ...extra,
  });
const shells = [
  shell("a", "C:/a", {
    workflowRun: { environmentId: remoteEnv, runId: "origin", workflow: "release", step: "plan" },
  }),
  shell("a-side", "C:/a", {
    lineage: {
      rootThreadId: ThreadId.make("a"),
      parentThreadId: ThreadId.make("a"),
      relationshipToParent: "fork",
      sideChat: true,
    },
  }),
  shell("b", "C:/b"),
  shell("nested", "C:/a/other-chat"),
  shell("c", "C:/shared"),
  shell("d", "c:\\shared\\"),
];
const run = (runId: string, title: string, threadId?: string): WorkflowRun => ({
  runId,
  workflow: "release",
  version: 1,
  title,
  status: runId === "4" ? "waiting" : "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: new Date(0).toISOString(),
  updatedAt: new Date(runId === "4" ? 8000 : 1000).toISOString(),
  endedAt: runId === "4" ? null : new Date(1000).toISOString(),
  ...(threadId
    ? { subject: { kind: "thread", key: threadId, address: { threadId }, title: "", url: null } }
    : {}),
});
const runs = new Map([
  [
    env,
    [
      run("1", "Local A", "a"),
      run("2", "Local B", "b"),
      run("origin", "Wrong server"),
      run("3", "Unrelated"),
    ],
  ],
  [remoteEnv, [run("origin", "Remote origin"), run("4", "Remote A", "a")]],
]);
const swarmLog = (name: string) =>
  [
    { type: "spec", t: 1, name, nodes: ["plan"] },
    { type: "end", t: 2, state: "done" },
  ]
    .map((event) => JSON.stringify(event))
    .join("\n");

/** Everything the panels read, answered. `folders` answers every folder search the same way. */
function workflowRegistry(folders?: AsyncResult.AsyncResult<never, Error>) {
  const atoms: Array<Atom.Atom<unknown>> = [];
  const seed = <A,>(atom: Atom.Atom<A>, value: A) => {
    atoms.push(atom);
    return Atom.initialValue(atom, value);
  };
  const registry = AtomRegistry.make({
    initialValues: [
      seed(environmentThreadShells.visibleThreadShellsAtom, shells),
      seed(environmentProjects.projectsAtom, []),
      seed(
        environmentSession.sessionStateAtom(env),
        AsyncResult.success({
          authenticated: true,
          auth: {
            policy: "loopback-browser",
            bootstrapMethods: [],
            sessionMethods: [],
            sessionCookieName: "t3_session",
          },
          scopes: [AuthFilesystemReadScope],
        }),
      ),
      ...[...runs].flatMap(([environmentId, list]) => [
        seed(
          serverEnvironment.workflowsLive({ environmentId, input: {} }),
          AsyncResult.success({ workflows: [], runs: list, questions: [] }),
        ),
        ...list.map((entry) =>
          seed(
            serverEnvironment.workflowRun({ environmentId, input: { runId: entry.runId } }),
            AsyncResult.success({ run: entry, steps: [], references: [] }),
          ),
        ),
      ]),
      ...shells.flatMap(({ worktreePath }) => {
        const cwd = worktreePath!;
        // The parent folder's index also finds the run inside the nested chat's folder.
        const paths = ["run/run.jsonl", ...(cwd === "C:/a" ? ["other-chat/run/run.jsonl"] : [])];
        return [
          seed(
            projectEnvironment.searchEntries({
              environmentId: env,
              input: { cwd, query: "run.jsonl", limit: 200, kind: "file" },
            }),
            folders ??
              AsyncResult.success({
                entries: paths.map((path) => ({ path, kind: "file" as const })),
                truncated: false,
              }),
          ),
          ...paths.map((relativePath) => {
            const contents = swarmLog(
              relativePath.startsWith("other-chat/") ? "Nested leak" : `Graph ${cwd}`,
            );
            return seed(
              projectEnvironment.readFile({ environmentId: env, input: { cwd, relativePath } }),
              AsyncResult.success({
                relativePath,
                contents,
                byteLength: contents.length,
                truncated: false,
              }),
            );
          }),
        ];
      }),
    ],
  });
  for (const atom of atoms) registry.mount(atom);
  return registry;
}

async function renderWorkflows(ui: ReactNode, registry = workflowRegistry()) {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  const wrap = (children: ReactNode) => (
    <RegistryContext value={registry}>{children}</RegistryContext>
  );
  const screen = stack.use(await render(wrap(ui)));
  const disposables = stack.move();
  return {
    screen,
    rerender: (next: ReactNode) => screen.rerender(wrap(next)),
    [Symbol.asyncDispose]: () => disposables.disposeAsync(),
  };
}

const panel = (id: string) => (
  <WorkflowPanel threadRef={{ environmentId: env, threadId: ThreadId.make(id) }} />
);
const overview = () => <WorkflowOverview environmentIds={[env, remoteEnv]} />;

it("keeps only this chat's workflows when switching chats, including on a shared project", async () => {
  await using app = await renderWorkflows(panel("a"));
  const { screen, rerender } = app;
  const text = () => screen.container.textContent;
  expect(text()).toContain("Local A");
  expect(text()).toContain("Remote origin");
  expect(text()).not.toMatch(/Local B|Unrelated|Wrong server|Remote A|Nested leak|Graph C:\/(?!a)/);
  expect(text()).toContain("Graph C:/a");
  await rerender(panel("b"));
  expect(text()).toContain("Local B");
  expect(text()).toContain("Graph C:/b");
  expect(text()).not.toMatch(/Local A|Remote origin|Graph C:\/a/);
  await rerender(panel("c"));
  expect(text()).not.toMatch(/Graph |Local A|Local B|Unrelated/);
  await rerender(overview());
  for (const name of [
    "Local A",
    "Local B",
    "Remote A",
    "Remote origin",
    "Unrelated",
    "Graph C:/shared",
  ]) {
    expect(text()).toContain(name);
  }
});

it("keeps a parallel round together and follows the selected step into the graph and back", async () => {
  const events = [
    {
      type: "spec",
      name: "Release",
      nodes: ["plan", "review", "ship"],
      edges: { review: ["plan"], ship: ["plan", "review"] },
      loops: { checks: { nodes: ["review"], max_rounds: 3 } },
    },
    { type: "result", node: "plan" },
    ...[0, 1, 2].flatMap((index) => [
      { type: "dispatch", node: "review", index, item: "Check " + index },
      { type: "pick", node: "review", index, model: "claude-opus-5-5", effort: "high" },
      { type: "result", node: "review", index, t: 63000 },
    ]),
    { type: "dispatch", node: "ship" },
  ];
  const flow = parseSwarmRun(
    "test",
    events.map((e) => JSON.stringify({ t: 1000, ...e })).join("\n"),
  );
  await using screen = await render(
    <div style={{ width: 320 }}>
      <WorkflowGraph run={flow} environmentId={env} />
    </div>,
  );
  const round = screen.getByRole("button", { name: /Round 1/ });
  await round.click();
  expect(screen.container.textContent).not.toContain("Check 2");
  await round.click();
  const third = screen.getByRole("button", { name: /Check 2/ });
  expect(third.element().textContent).toContain("1m 2s");
  await third.click();
  await screen.getByRole("button", { name: "Expand graph" }).click();
  const dialog = page.getByRole("dialog");
  await expect
    .element(dialog.getByRole("button", { name: /Check 2/ }))
    .toHaveAttribute("aria-pressed", "true");
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Close details" }).click();
  await expect.element(third).toHaveFocus();
});

it("searches runs across chats in activity order without duplicating nested folders", async () => {
  await using app = await renderWorkflows(overview());
  const { screen } = app;
  expect(screen.container.querySelector("section")?.textContent).toContain("Remote A");
  expect(screen.container.textContent).not.toContain("Nested leak");
  await screen.getByRole("searchbox").fill("needs you");
  expect(screen.container.textContent).toContain("Remote A");
  await screen.getByRole("searchbox").fill("LOCAL B");
  expect(screen.container.textContent).toContain("Local B");
  expect(screen.container.textContent).not.toMatch(/Remote A|Graph C:|Local A/);
});

it("distinguishes folder loading and failure from an empty chat", async () => {
  for (const [folders, message] of [
    [AsyncResult.initial<never, Error>(true), "Looking for workflows"],
    [
      AsyncResult.failure<never, Error>(Cause.fail(new Error("Folder unavailable"))),
      "Folder unavailable",
    ],
  ] as const) {
    await using app = await renderWorkflows(panel("nested"), workflowRegistry(folders));
    expect(app.screen.container.innerText).toContain(message);
    expect(app.screen.container.innerText).not.toContain("No workflows linked");
  }
});

it("shows no duration for a finished step whose log has a malformed time", async () => {
  const lines = [
    { type: "spec", t: 0, name: "g", nodes: ["badstart", "badend", "fine"] },
    { type: "dispatch", t: "soon", node: "badstart" },
    { type: "result", t: 5000, node: "badstart" },
    { type: "dispatch", t: 1000, node: "badend" },
    { type: "result", t: 1e20, node: "badend" },
    { type: "dispatch", t: 1000, node: "fine" },
    { type: "result", t: 4000, node: "fine" },
  ];
  const parsed = parseSwarmRun("bad", lines.map((line) => JSON.stringify(line)).join("\n"));
  await using screen = await render(<WorkflowGraph run={parsed} environmentId={env} />);
  const card = (name: string) =>
    [...screen.container.querySelectorAll("[data-step]")].find((node) =>
      node.textContent?.includes(name),
    )?.textContent;
  expect(card("fine")).toMatch(/3s/);
  expect(card("badstart")).not.toMatch(/NaN|\d+[smh]\b/);
  expect(card("badend")).not.toMatch(/NaN|\d+[smh]\b/);
});
