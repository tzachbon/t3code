/** What the tree needs from a thread shell. */
export interface FamilyThread {
  readonly id: string;
  readonly title: string;
  /** ISO time of the thread's last activity. */
  readonly updatedAt: string;
  readonly settledOverride: "settled" | "active" | null;
  readonly lineage: {
    readonly parentThreadId: string | null;
    readonly relationshipToParent: "fork" | "subagent" | null;
    readonly rootThreadId: string;
    readonly sideChat?: boolean | undefined;
  };
}

export type FamilyKind = "root" | "fork" | "subagent" | "side-chat";

export interface FamilyNode<T extends FamilyThread> {
  readonly thread: T;
  readonly kind: FamilyKind;
  readonly children: ReadonlyArray<FamilyNode<T>>;
  /** A side chat or subagent that is settled, with nothing unsettled or open under it. */
  readonly settled: boolean;
}

/** Side chats are conversations, so they lead. Subagents come last. */
const KIND_ORDER: Record<FamilyKind, number> = { root: 0, "side-chat": 1, fork: 2, subagent: 3 };

const kindOf = (thread: FamilyThread): FamilyKind =>
  thread.lineage.sideChat === true
    ? "side-chat"
    : thread.lineage.relationshipToParent === "subagent"
      ? "subagent"
      : "fork";

/**
 * The family of `focusId` (every thread sharing its root) as a tree. Siblings are sorted by kind,
 * then by most recent activity anywhere in their subtree, so busy branches rise to the top.
 * A thread whose parent is missing from `threads` hangs under the root, so nothing is dropped.
 * Null when `focusId` is unknown.
 */
export function buildThreadFamily<T extends FamilyThread>(
  threads: ReadonlyArray<T>,
  focusId: string,
): FamilyNode<T> | null {
  const focus = threads.find((thread) => thread.id === focusId);
  if (focus === undefined) return null;
  const rootId = focus.lineage.rootThreadId;
  const family = threads.filter(
    (thread) => thread.id === rootId || thread.lineage.rootThreadId === rootId,
  );
  const byId = new Map(family.map((thread) => [thread.id, thread]));
  const root = byId.get(rootId) ?? focus;
  const childrenOf = new Map<string, T[]>();
  for (const thread of family) {
    if (thread.id === root.id) continue;
    const declared = thread.lineage.parentThreadId;
    const parent = declared !== null && byId.has(declared) ? declared : root.id;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), thread]);
  }
  const seen = new Set<string>();
  const build = (thread: T, kind: FamilyKind): { node: FamilyNode<T>; latest: number } => {
    seen.add(thread.id);
    const built = (childrenOf.get(thread.id) ?? [])
      .filter((child) => !seen.has(child.id))
      .map((child) => build(child, kindOf(child)))
      .toSorted((a, b) => KIND_ORDER[a.node.kind] - KIND_ORDER[b.node.kind] || b.latest - a.latest);
    const own = Date.parse(thread.updatedAt) || 0;
    return {
      node: {
        thread,
        kind,
        children: built.map((child) => child.node),
        settled:
          (kind === "subagent" || kind === "side-chat") &&
          thread.settledOverride === "settled" &&
          thread.id !== focusId &&
          built.every((child) => child.node.settled),
      },
      latest: Math.max(own, ...built.map((child) => child.latest)),
    };
  };
  return build(root, "root").node;
}

/** How many threads the tree holds. */
export function familySize(node: FamilyNode<FamilyThread>): number {
  return node.children.reduce((sum, child) => sum + familySize(child), 1);
}
