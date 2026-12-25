import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { WorkflowGraph } from "./WorkflowGraph";
import { parseSwarmRun } from "./workflowFlow";
import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowPanel, WorkflowOverview } from "./WorkflowPanel";

const env = EnvironmentId.make("local");
const shells = [
  { id: "a", worktreePath: "C:/a", workflowRun: { environmentId: "remote", runId: "origin" } },
  { id: "a-side", worktreePath: "C:/a", lineage: { rootThreadId: "a", sideChat: true } },
  { id: "b", worktreePath: "C:/b" },
  { id: "nested", worktreePath: "C:/a/other-chat" },
  { id: "c", worktreePath: "C:/shared" },
  { id: "d", worktreePath: "c:\\shared\\" },
].map((s) => ({
  environmentId: env,
  title: s.id,
  projectId: "p",
  updatedAt: "2026-01-01",
  lineage: { parentThreadId: null },
  ...s,
}));
const run = (runId: string, title: string, threadId?: string) => ({
  runId,
  title,
  status: runId === "4" ? "waiting" : "completed",
  updatedAt: new Date(runId === "4" ? 8000 : 1000).toISOString(),
  startedAt: null,
  endedAt: null,
  ...(threadId ? { subject: { kind: "thread", address: { threadId } } } : {}),
});
const local = [
  run("1", "Local A", "a"),
  run("2", "Local B", "b"),
  run("origin", "Wrong server"),
  run("3", "Unrelated"),
];
const remote = [run("origin", "Remote origin"), run("4", "Remote A", "a")];
const searches: string[] = [];
let folderState: "pending" | "error" | undefined;
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the panel reads live connections
vi.mock("../../state/entities", () => ({
  useProjects: () => [],
  useThreadShells: () => shells,
  useVisibleThreadShells: () => shells,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the panel reads live connections
vi.mock("../../state/filesystem", () => ({
  useFilesystemReadAccess: () => ({ canReadFiles: true }),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the panel reads live connections
vi.mock("../../state/projects", () => ({
  projectEnvironment: {
    searchEntries: ({ input }: { input: { cwd: string } }) => {
      searches.push(input.cwd);
      if (folderState) return { folderState };
      return {
        entries: [
          { path: "run/run.jsonl" },
          ...(input.cwd === "C:/a" ? [{ path: "other-chat/run/run.jsonl" }] : []),
        ],
      };
    },
    readFile: ({ input }: { input: { cwd: string; relativePath: string } }) => ({
      contents: [
        {
          type: "spec",
          t: 1,
          name: input.relativePath.startsWith("other-chat/") ? "Nested leak" : "Graph " + input.cwd,
          nodes: ["plan"],
        },
        { type: "end", t: 2, state: "done" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n"),
    }),
  },
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the panel reads live connections
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    workflowsLive: ({ environmentId }: { environmentId: string }) => ({
      runs: environmentId === env ? local : remote,
    }),
    workflowRun: ({
      environmentId,
      input,
    }: {
      environmentId: string;
      input: { runId: string };
    }) => ({
      run: (environmentId === env ? local : remote).find((r) => r.runId === input.runId),
      steps: [],
    }),
  },
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the panel reads live connections
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: (data: unknown) =>
    data && typeof data === "object" && "folderState" in data
      ? {
          data: null,
          isPending: data.folderState === "pending",
          error: data.folderState === "error" ? "Folder unavailable" : null,
          refresh: vi.fn(),
        }
      : { data, isPending: false, refresh: vi.fn() },
}));
const panel = (id: string) => (
  <WorkflowPanel threadRef={{ environmentId: env, threadId: ThreadId.make(id) }} />
);
it("keeps only this chat's workflows when switching chats, including on a shared project", async () => {
  await using screen = await render(panel("a"));
  const text = () => screen.container.textContent;
  expect(text()).toContain("Local A");
  expect(text()).toContain("Remote origin");
  expect(text()).not.toMatch(/Local B|Unrelated|Wrong server|Remote A|Nested leak/);
  expect(text()).toContain("Graph C:/a");
  expect([...new Set(searches)]).toEqual(["C:/a"]);
  await screen.rerender(panel("b"));
  expect(text()).toContain("Local B");
  expect(text()).toContain("Graph C:/b");
  expect(text()).not.toMatch(/Local A|Remote origin|Graph C:\/a/);
  await screen.rerender(panel("c"));
  expect(text()).not.toMatch(/Graph |Local A|Local B|Unrelated/);
  await screen.rerender(<WorkflowOverview environmentIds={[env, EnvironmentId.make("remote")]} />);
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
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Close details" }).click();
  await expect.element(third).toHaveFocus();
});

it("searches runs across chats in activity order without duplicating nested folders", async () => {
  await using screen = await render(
    <WorkflowOverview environmentIds={[env, EnvironmentId.make("remote")]} />,
  );
  expect(screen.container.querySelector("section")?.textContent).toContain("Remote A");
  expect(screen.container.textContent).not.toContain("Nested leak");
  await screen.getByRole("searchbox").fill("needs you");
  expect(screen.container.textContent).toContain("Remote A");
  await screen.getByRole("searchbox").fill("LOCAL B");
  expect(screen.container.textContent).toContain("Local B");
  expect(screen.container.textContent).not.toMatch(/Remote A|Graph C:|Local A/);
});
it("distinguishes folder loading and failure from an empty chat", async () => {
  try {
    for (const state of ["pending", "error"] as const) {
      folderState = state;
      await using screen = await render(panel("nested"));
      expect(screen.container.innerText).toContain(
        state === "pending" ? "Looking for workflows" : "Folder unavailable",
      );
      expect(screen.container.innerText).not.toContain("No workflows linked");
    }
  } finally {
    folderState = undefined;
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
