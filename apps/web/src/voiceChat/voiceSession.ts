/**
 * The app's one live voice call and what connects it to T3: the relay started in a hidden
 * terminal, and the chat it talks about.
 */
import { terminalOutputText } from "@t3tools/client-runtime/state/terminal";
import {
  runAtomCommand,
  squashAtomCommandFailure,
  type AtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  isOrchestrationV2WorkActive,
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type ProjectId,
  type ProviderInstanceId,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { create } from "zustand";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { isElectron } from "../env";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";
import { newMessageId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { chooseRecordingMicrophone } from "../speech/browserMicrophones";
import { requestMicrophone } from "../speech/requestMicrophone";
import { readProject } from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../state/threads";
import { connectLocalVoice } from "./localVoice";
import { localVoiceFailure, localVoiceProgram } from "./localVoiceModel";
import {
  CONNECTING_CALL,
  isCallProblem,
  problem,
  startVoiceCall,
  type VoiceCall,
  type VoiceCallState,
  type VoiceChat,
  type VoiceChatSnapshot,
  type VoiceRelay,
} from "./voiceCall";
// Runs under Node on this PC: hands one WebSocket from this window to a private Codex process.
// A missing Origin is let in with the key: the desktop app strips its own, and no website can.
import relaySource from "./voiceRelay.cjs.txt?raw";

const VOICE_THREAD_ID = ThreadId.make("voice-call");
const RELAY_TIMEOUT_MS = 25_000;
/** The relay and its shell exit by themselves once the call's socket closes. */
const RELAY_EXIT_MS = 3_000;
const ACTIVE_RUN = new Set(["preparing", "queued", "starting", "running", "waiting"]);
const STOPPED_RUN = new Set(["interrupted", "cancelled"]);
const NOT_AN_APPROVAL = new Set(["dynamic_tool_call", "user_input", "auth_refresh"]);

async function run<A, E>(
  command: AtomCommand<{ readonly environmentId: EnvironmentId; readonly input: any }, A, E>,
  environmentId: EnvironmentId,
  input: unknown,
): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId, input },
    { reportFailure: false },
  );
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
}

const SHELL_COMMAND = 'node -e "eval(process.env.T3_VOICE_RELAY)"\rexit\r';

/**
 * Runs one of the voice's own Node programs in a hidden terminal on this PC. `onOutput` gets
 * everything it printed so far, and `onExit` runs when it ended by itself.
 */
export async function runVoiceProgram(
  environmentId: EnvironmentId,
  options: {
    readonly source: string;
    readonly env: Record<string, string>;
    readonly providerInstanceId?: ProviderInstanceId;
    readonly onOutput: (text: string) => void;
    readonly onExit: () => void;
  },
): Promise<() => void> {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  if (!config || !readEnvironmentScope(environmentId, AuthTerminalOperateScope))
    throw new Error("This connection cannot start programs on this PC.");
  const terminal = { threadId: VOICE_THREAD_ID, terminalId: `voice-${randomUUID()}` };
  let unsubscribe = () => {};
  const close = () => {
    unsubscribe();
    void run(terminalEnvironment.close, environmentId, { ...terminal, deleteHistory: true }).catch(
      () => {},
    );
  };
  try {
    await run(terminalEnvironment.open, environmentId, {
      ...terminal,
      cwd: config.cwd,
      cols: 200,
      ...(options.providerInstanceId ? { providerInstanceId: options.providerInstanceId } : {}),
      env: { ...options.env, T3_VOICE_RELAY: options.source },
    });
    unsubscribe = appAtomRegistry.subscribe(
      terminalEnvironment.observe({ environmentId, input: terminal }),
      (result) => {
        const buffer = AsyncResult.getOrElse(result, () => null);
        if (!buffer) return;
        options.onOutput(terminalOutputText(buffer.output));
        if (buffer.status === "exited" || buffer.status === "error") options.onExit();
      },
      { immediate: true },
    );
    await run(terminalEnvironment.write, environmentId, { ...terminal, data: SHELL_COMMAND });
    return close;
  } catch (cause) {
    close();
    throw cause;
  }
}

/** Starts a program that opens a port for this call, and waits for that port. */
async function openRelay(
  environmentId: EnvironmentId,
  program: {
    readonly source: string;
    readonly env: Record<string, string>;
    readonly providerInstanceId?: ProviderInstanceId;
  },
  /** The program's own report of why it can't start. */
  readFailure: (text: string) => Error | null,
): Promise<VoiceRelay> {
  const key = randomUUID();
  const port = Promise.withResolvers<string>();
  const timer = setTimeout(() => port.reject(new Error("No answer")), RELAY_TIMEOUT_MS);
  let printed = "";
  let close = () => {};
  // Rejected before anyone waits for it when the program ends at once.
  port.promise.catch(() => {});
  try {
    close = await runVoiceProgram(environmentId, {
      ...program,
      env: { ...program.env, T3_VOICE_KEY: key, T3_VOICE_ORIGIN: window.location.origin },
      onOutput: (text) => {
        printed = text;
        const found = /T3VOICEPORT=(\d+);/.exec(text)?.[1];
        const failure = readFailure(text);
        if (found) port.resolve(found);
        else if (failure) port.reject(failure);
      },
      onExit: () => port.reject(readFailure(printed) ?? new Error("The program ended")),
    });
    return {
      url: `ws://127.0.0.1:${await port.promise}/${key}`,
      close: () => void setTimeout(close, RELAY_EXIT_MS),
    };
  } catch (cause) {
    close();
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}

function openCodexRelay({ environmentId, codexInstanceId }: VoiceHost): Promise<VoiceRelay> {
  if (codexInstanceId === null) return Promise.reject(problem("setup"));
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  const settings = config?.settings.providerInstances[codexInstanceId]?.config as
    | { readonly binaryPath?: unknown }
    | undefined;
  return openRelay(
    environmentId,
    {
      source: relaySource,
      providerInstanceId: codexInstanceId,
      env:
        typeof settings?.binaryPath === "string" && settings.binaryPath
          ? { T3_VOICE_CODEX: settings.binaryPath }
          : {},
    },
    () => null,
  );
}

const openLocalRelay = ({ environmentId }: VoiceHost): Promise<VoiceRelay> =>
  openRelay(environmentId, localVoiceProgram("serve"), (text) => {
    const reason = localVoiceFailure(text);
    return reason === null ? null : problem("local", reason);
  }).catch((cause: unknown) => {
    throw isCallProblem(cause) ? cause : problem("local", "Voice needs Node.js on this PC.");
  });

/** The chat a call is started in. */
export interface VoiceTarget {
  readonly ref: ScopedThreadRef;
  readonly title: string;
  /** Set for a new chat, which has no thread until its first message. */
  readonly draftId: DraftId | null;
}

/** What only the open message box of a new chat knows. */
interface VoiceDraft {
  /** Sends the chat's first message, the way its Send button does. Text already typed stays. */
  readonly start: (text: string) => Promise<void>;
  readonly model: () => ModelSelection | null;
}

const drafts = new Map<DraftId, VoiceDraft>();

export function registerVoiceDraft(draftId: DraftId, draft: VoiceDraft) {
  drafts.set(draftId, draft);
  return () => {
    if (drafts.get(draftId) === draft) drafts.delete(draftId);
  };
}

function describeAgent(environmentId: EnvironmentId, selection: ModelSelection | null) {
  const provider =
    selection &&
    appAtomRegistry
      .get(serverEnvironment.configValueAtom(environmentId))
      ?.providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (!selection || !provider) return "the agent chosen in the message box";
  const model = provider.models.find((candidate) => candidate.slug === selection.model);
  return `${resolveProviderInstanceDisplayName(provider)}, model ${model?.name ?? selection.model}`;
}

function projectTitle(environmentId: EnvironmentId, projectId: ProjectId) {
  const project = readProject(scopeProjectRef(environmentId, projectId));
  return project === null || project.isScratch ? null : project.title;
}

const ACTIVITY_STEPS = 6;
const shorten = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
};

/** The newest run in a few lines. Leaves out command lines, which can hold secrets. */
export function describeActivity(
  chat: Pick<
    OrchestrationV2ThreadProjection,
    "runs" | "plans" | "subagents" | "turnItems" | "runtimeRequests"
  >,
): ReadonlyArray<string> {
  const runId = chat.runs.at(-1)?.id;
  if (runId === undefined) return [];
  const waiting = new Set(
    chat.runtimeRequests.flatMap(({ id, status }) => (status === "pending" ? [id] : [])),
  );
  const plan = chat.plans.findLast(
    (entry) => entry.kind === "todo_list" && (entry.reportedByRunId ?? entry.runId) === runId,
  );
  const steps = chat.turnItems.flatMap((item) => {
    if (item.runId !== runId) return [];
    switch (item.type) {
      case "file_change":
        return [`Edited ${item.fileName}`];
      case "command_execution":
        return [
          `Ran ${item.description ?? `a command (${item.input.trim().split(/\s/, 1)[0]?.slice(0, 40)})`}${isOrchestrationV2WorkActive(item.status) ? ", still running" : item.status === "failed" ? ", which failed" : ""}`,
        ];
      default:
        return [];
    }
  });
  return [
    ...chat.turnItems.flatMap((item) =>
      item.type === "user_input_request" && waiting.has(item.requestId)
        ? item.questions.map(({ question }) => `Question on screen: ${question}`)
        : [],
    ),
    ...(plan?.kind === "todo_list"
      ? plan.steps.slice(0, 12).map((step) => `Plan, ${step.status}: ${step.text}`)
      : []),
    ...chat.subagents
      .filter((agent) => isOrchestrationV2WorkActive(agent.status))
      .slice(0, 6)
      .map((agent) => `Helper at work: ${agent.title ?? agent.prompt}`),
    ...steps.slice(-ACTIVITY_STEPS),
  ].map(shorten);
}

function chatFor({ ref: startRef, title, draftId }: VoiceTarget) {
  const draftSession = () =>
    draftId === null ? null : useComposerDraftStore.getState().getDraftSession(draftId);
  let ref = startRef;
  /** A new chat keeps its draft until the first message, and can change machine before that. */
  const currentRef = () => {
    if (draftId === null) return ref;
    const session = draftSession();
    const next = session
      ? scopeThreadRef(session.environmentId, session.threadId)
      : (useComposerDraftStore.getState().getPromotedDraftRedirect(draftId) ?? ref);
    if (scopedThreadKey(next) !== scopedThreadKey(ref)) ref = next;
    return ref;
  };
  const refAtom = Atom.make((get) => {
    if (draftId !== null)
      get.addFinalizer(useComposerDraftStore.subscribe(() => get.setSelf(currentRef())));
    return currentRef();
  });
  const atom = Atom.make((get) => {
    const target = get(refAtom);
    // Asking the server for a thread it does not have yet would fail for good.
    if (draftId !== null && get(environmentThreadShells.threadShellAtom(target)) === null)
      return null;
    return Option.getOrNull(get(environmentThreadDetails.stateAtom(target)).data);
  });
  const thread = () => appAtomRegistry.get(atom);
  const listeners = new Set<() => void>();
  let starting = false;
  const setStarting = (next: boolean) => {
    starting = next;
    listeners.forEach((listener) => listener());
  };
  let source: ReturnType<typeof thread> = null;
  let snapshot: VoiceChatSnapshot | null = null;
  const readDraft = (): VoiceChatSnapshot => {
    const session = draftSession();
    return {
      title,
      agent: describeAgent(
        currentRef().environmentId,
        (draftId === null ? null : drafts.get(draftId)?.model()) ?? null,
      ),
      project: session ? projectTitle(session.environmentId, session.projectId) : null,
      branch: session?.branch ?? null,
      activity: [],
      busy: starting,
      waitingFor: null,
      ended: null,
      messages: [],
    };
  };
  const read = () => {
    const current = thread();
    // A reconnect can empty the state for a moment; the last known chat stands meanwhile.
    if (current === null) return snapshot ?? readDraft();
    // The first run can land a moment after its thread, and the work has already begun.
    if (starting && current.runs.length === 0) return readDraft();
    starting = false;
    if (current === source && snapshot !== null) return snapshot;
    source = current;
    const pending = current.runtimeRequests.filter(
      (request) => request.status === "pending" && request.responseCapability.type === "live",
    );
    const lastRun = current.runs.at(-1)?.status;
    const { environmentId } = currentRef();
    snapshot = {
      title: current.thread.title || title,
      agent: describeAgent(environmentId, current.thread.modelSelection),
      project: projectTitle(environmentId, current.thread.projectId),
      branch: current.thread.branch,
      activity: describeActivity(current),
      busy: current.runs.some((entry) => ACTIVE_RUN.has(entry.status)),
      waitingFor: pending.some((request) => request.kind === "user_input")
        ? "answer"
        : pending.some((request) => !NOT_AN_APPROVAL.has(request.kind))
          ? "approval"
          : null,
      ended: lastRun === "failed" ? "failed" : STOPPED_RUN.has(lastRun ?? "") ? "stopped" : null,
      messages: current.messages.flatMap((message) =>
        message.role === "system" || message.streaming || !message.text.trim()
          ? []
          : [{ id: message.id, role: message.role, text: message.text }],
      ),
    };
    return snapshot;
  };
  /** Settles once the new chat has its thread. */
  const startDraft = async (id: DraftId, text: string) => {
    if (starting) throw new Error("the chat is still starting, try again in a moment");
    // ponytail: the first message needs the new chat on screen; send it detached if that annoys.
    const draft = drafts.get(id);
    if (!draft) throw new Error("the user must open the new chat again first");
    setStarting(true);
    const appeared = Promise.withResolvers<void>();
    const stopWaiting = appAtomRegistry.subscribe(atom, (state) => {
      if (state !== null) appeared.resolve();
    });
    const sent = draft.start(text).catch((cause: unknown) => {
      setStarting(false);
      throw cause;
    });
    await Promise.race([sent, appeared.promise]).finally(stopWaiting);
    // Its thread is there, so a later problem shows in the chat.
    sent.catch(() => {});
  };
  const chat: VoiceChat = {
    read,
    subscribe: (listener) => {
      listeners.add(listener);
      const stop = appAtomRegistry.subscribe(atom, listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
    send: async (text) => {
      const current = thread();
      if (current === null && draftId !== null && draftSession() !== null)
        return startDraft(draftId, text);
      if (current === null) throw new Error("the chat is not connected right now");
      const target = currentRef();
      await run(threadEnvironment.startTurn, target.environmentId, {
        threadId: target.threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: current.thread.runtimeMode,
        interactionMode: current.thread.interactionMode,
      });
    },
    stop: () => {
      const target = currentRef();
      return run(threadEnvironment.interruptTurn, target.environmentId, {
        threadId: target.threadId,
      });
    },
  };
  return { chat, refAtom, atom };
}

interface VoiceSessionStore {
  readonly active: {
    readonly ref: ScopedThreadRef;
    readonly title: string;
    /** The new chat the call started in. It becomes the thread `ref` with its first message. */
    readonly draftId: DraftId | null;
    readonly host: VoiceHost;
    /** Speaks through the downloaded model, not Codex. */
    readonly local: boolean;
    readonly call: VoiceCall;
    readonly unfollow: () => void;
  } | null;
  readonly state: VoiceCallState;
  /** Chats on screen with a voice button. Side chats sit beside the main one. */
  readonly docks: ReadonlyArray<VoiceDockEntry>;
  /** Where the user dragged the call, from the chat area's right and bottom edges. */
  readonly spot: { readonly right: number; readonly bottom: number } | null;
}

export const useVoiceSession = create<VoiceSessionStore>(() => ({
  active: null,
  state: CONNECTING_CALL,
  docks: [],
  spot: null,
}));

export interface VoiceDockEntry {
  readonly key: string;
  readonly main: boolean;
}

export function mountVoiceDock(entry: VoiceDockEntry) {
  useVoiceSession.setState(({ docks }) => ({ docks: [...docks, entry] }));
  return () =>
    useVoiceSession.setState(({ docks }) => ({ docks: docks.filter((dock) => dock !== entry) }));
}

export const useVoiceIsHere = (key: string) =>
  useVoiceSession(({ active }) => active !== null && scopedThreadKey(active.ref) === key);

/** Who shows a call whose own chat is not on screen: the open chat, or the app when there is none. */
export const useVoiceIsAway = (from: "chat" | "app") =>
  useVoiceSession(
    ({ active, docks }) =>
      active !== null &&
      !docks.some((dock) => dock.key === scopedThreadKey(active.ref)) &&
      docks.some((dock) => dock.main) === (from === "chat"),
  );

export interface VoiceHost {
  readonly environmentId: EnvironmentId;
  /** Null when this PC has no working Codex. */
  readonly codexInstanceId: ProviderInstanceId | null;
}

const VoiceEngineChoice = Schema.Literals(["codex", "local"]);
export type VoiceEngineChoice = typeof VoiceEngineChoice.Type;
const ENGINE_KEY = "t3code:voice-engine:v1";

/** Which voice this device's calls use. */
export const useVoiceEngine = () =>
  useLocalStorage<VoiceEngineChoice, VoiceEngineChoice>(ENGINE_KEY, "codex", VoiceEngineChoice);

export const chooseVoiceEngine = (engine: VoiceEngineChoice) =>
  writeLocalStorageValue(ENGINE_KEY, engine, "codex", VoiceEngineChoice);

/** Where a call can run: this PC. The chat itself may live on another machine. */
export function useVoiceHost(): VoiceHost | null {
  const environmentId = usePrimaryEnvironmentId();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const local = isElectron || ["127.0.0.1", "localhost"].includes(window.location.hostname);
  const codex = config?.providers.find(
    (provider) => provider.driver === "codex" && provider.enabled && provider.installed,
  );
  return environmentId !== null && allowed && local && config
    ? { environmentId, codexInstanceId: codex?.instanceId ?? null }
    : null;
}

/** The button a call was started from, until the call's bubble has flown out of it. */
export interface VoiceLaunch {
  readonly from: DOMRect;
  readonly byKeyboard: boolean;
}

let pendingLaunch: VoiceLaunch | null = null;

/** Hands the launch to the first bubble that asks, so coming back to the chat does not replay it. */
export function takeVoiceLaunch() {
  const launch = pendingLaunch;
  pendingLaunch = null;
  return launch;
}

export function startVoice(
  target: VoiceTarget,
  host: VoiceHost,
  launch: VoiceLaunch | null = null,
) {
  endVoice();
  pendingLaunch = launch;
  const local =
    readLocalStorageValue(ENGINE_KEY, "codex" as VoiceEngineChoice, VoiceEngineChoice) === "local";
  const { chat, refAtom, atom } = chatFor(target);
  const call = startVoiceCall({
    chat,
    openMicrophone: async () => requestMicrophone(await chooseRecordingMicrophone()),
    openRelay: () => (local ? openLocalRelay(host) : openCodexRelay(host)),
    ...(local ? { engine: connectLocalVoice } : {}),
    onState: (state) => {
      if (useVoiceSession.getState().active?.call === call) useVoiceSession.setState({ state });
    },
  });
  const ref = () => appAtomRegistry.get(refAtom);
  // Follows a new chat into its thread, and keeps both atoms live for the whole call.
  const follow = () =>
    useVoiceSession.setState((session) => {
      const { active } = session;
      const { title } = chat.read();
      if (active?.call !== call || (active.ref === ref() && active.title === title)) return session;
      return { active: { ...active, ref: ref(), title } };
    });
  const unfollows = [
    appAtomRegistry.subscribe(refAtom, follow),
    appAtomRegistry.subscribe(atom, follow),
  ];
  const unfollow = () => unfollows.forEach((stop) => stop());
  useVoiceSession.setState({
    active: { ...target, ref: ref(), host, local, call, unfollow },
    state: CONNECTING_CALL,
  });
}

export function endVoice() {
  const { active } = useVoiceSession.getState();
  active?.call.end();
  active?.unfollow();
  useVoiceSession.setState({ active: null, state: CONNECTING_CALL });
}

export function retryVoice() {
  const { active } = useVoiceSession.getState();
  if (active) startVoice(active, active.host);
}

/** The agent's voice, not the microphone. */
export function toggleVoiceSilence() {
  const { active, state } = useVoiceSession.getState();
  active?.call.setSilenced(!state.silenced);
}

export function toggleVoiceMute() {
  const { active, state } = useVoiceSession.getState();
  active?.call.setMuted(!state.muted);
}
