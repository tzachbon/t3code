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
import {
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { create } from "zustand";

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
import { usePrimaryEnvironmentId } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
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

function chatFor(ref: ScopedThreadRef, title: string): VoiceChat {
  const atom = environmentThreadDetails.stateAtom(ref);
  const thread = () => Option.getOrNull(appAtomRegistry.get(atom).data);
  let source: ReturnType<typeof thread> = null;
  let snapshot: VoiceChatSnapshot = {
    title,
    busy: false,
    waitingFor: null,
    ended: null,
    messages: [],
  };
  const read = () => {
    const current = thread();
    // A reconnect can empty the state for a moment; the last known chat stands meanwhile.
    if (current === null || current === source) return snapshot;
    source = current;
    const pending = current.runtimeRequests.filter(
      (request) => request.status === "pending" && request.responseCapability.type === "live",
    );
    const lastRun = current.runs.at(-1)?.status;
    snapshot = {
      title: current.thread.title || title,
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
  return {
    read,
    subscribe: (listener) => appAtomRegistry.subscribe(atom, listener),
    send: async (text) => {
      const current = thread();
      if (current === null) throw new Error("the chat is not connected right now");
      await run(threadEnvironment.startTurn, ref.environmentId, {
        threadId: ref.threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: current.thread.runtimeMode,
        interactionMode: current.thread.interactionMode,
      });
    },
    stop: () => run(threadEnvironment.interruptTurn, ref.environmentId, { threadId: ref.threadId }),
  };
}

interface VoiceSessionStore {
  readonly active: {
    readonly ref: ScopedThreadRef;
    readonly title: string;
    readonly host: VoiceHost;
    /** Speaks through the downloaded model, not Codex. */
    readonly local: boolean;
    readonly call: VoiceCall;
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
  ref: ScopedThreadRef,
  title: string,
  host: VoiceHost,
  launch: VoiceLaunch | null = null,
) {
  endVoice();
  pendingLaunch = launch;
  const local =
    readLocalStorageValue(ENGINE_KEY, "codex" as VoiceEngineChoice, VoiceEngineChoice) === "local";
  const call = startVoiceCall({
    chat: chatFor(ref, title),
    openMicrophone: async () => requestMicrophone(await chooseRecordingMicrophone()),
    openRelay: () => (local ? openLocalRelay(host) : openCodexRelay(host)),
    ...(local ? { engine: connectLocalVoice } : {}),
    onState: (state) => {
      if (useVoiceSession.getState().active?.call === call) useVoiceSession.setState({ state });
    },
  });
  useVoiceSession.setState({ active: { ref, title, host, local, call }, state: CONNECTING_CALL });
}

export function endVoice() {
  useVoiceSession.getState().active?.call.end();
  useVoiceSession.setState({ active: null, state: CONNECTING_CALL });
}

export function retryVoice() {
  const { active } = useVoiceSession.getState();
  if (active) startVoice(active.ref, active.title, active.host);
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
