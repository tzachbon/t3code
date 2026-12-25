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
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { create } from "zustand";

import { isElectron } from "../env";
import { newMessageId, randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { chooseRecordingMicrophone } from "../speech/browserMicrophones";
import { requestMicrophone } from "../speech/requestMicrophone";
import { usePrimaryEnvironmentId } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { terminalEnvironment } from "../state/terminal";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import {
  CONNECTING_CALL,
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

async function openRelay(
  environmentId: EnvironmentId,
  providerInstanceId: ProviderInstanceId,
): Promise<VoiceRelay> {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  if (!config || !readEnvironmentScope(environmentId, AuthTerminalOperateScope))
    throw new Error("This connection cannot start programs on this PC.");
  const settings = config.settings.providerInstances[providerInstanceId]?.config as
    | { readonly binaryPath?: unknown }
    | undefined;
  const terminal = { threadId: VOICE_THREAD_ID, terminalId: `voice-${randomUUID()}` };
  const key = randomUUID();
  const close = () =>
    void run(terminalEnvironment.close, environmentId, {
      ...terminal,
      deleteHistory: true,
    }).catch(() => {});
  try {
    await run(terminalEnvironment.open, environmentId, {
      ...terminal,
      cwd: config.cwd,
      cols: 200,
      providerInstanceId,
      env: {
        T3_VOICE_KEY: key,
        T3_VOICE_ORIGIN: window.location.origin,
        T3_VOICE_RELAY: relaySource,
        ...(typeof settings?.binaryPath === "string" && settings.binaryPath
          ? { T3_VOICE_CODEX: settings.binaryPath }
          : {}),
      },
    });
    const port = new Promise<string>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        // The first value can arrive inside `subscribe`, before it returns.
        queueMicrotask(() => unsubscribe());
      };
      const timer = setTimeout(() => {
        stop();
        reject(new Error("Codex did not start. Voice needs Node.js and Codex on this PC."));
      }, RELAY_TIMEOUT_MS);
      const unsubscribe = appAtomRegistry.subscribe(
        terminalEnvironment.observe({ environmentId, input: terminal }),
        (result) => {
          const buffer = AsyncResult.getOrElse(result, () => null);
          if (!buffer) return;
          const found = /T3VOICEPORT=(\d+);/.exec(terminalOutputText(buffer.output));
          if (found?.[1]) {
            stop();
            resolve(found[1]);
          } else if (buffer.status === "exited" || buffer.status === "error") {
            stop();
            reject(new Error("Codex did not start. Voice needs Node.js and Codex on this PC."));
          }
        },
        { immediate: true },
      );
    });
    await run(terminalEnvironment.write, environmentId, {
      ...terminal,
      data: 'node -e "eval(process.env.T3_VOICE_RELAY)"\rexit\r',
    });
    return {
      url: `ws://127.0.0.1:${await port}/${key}`,
      close: () => void setTimeout(close, RELAY_EXIT_MS),
    };
  } catch (cause) {
    close();
    throw cause;
  }
}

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
  readonly providerInstanceId: ProviderInstanceId;
}

/** Where a call can run: this PC, with Codex. The chat itself may live on another machine. */
export function useVoiceHost(): VoiceHost | null {
  const environmentId = usePrimaryEnvironmentId();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const allowed = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const local = isElectron || ["127.0.0.1", "localhost"].includes(window.location.hostname);
  const codex = config?.providers.find(
    (provider) => provider.driver === "codex" && provider.enabled && provider.installed,
  );
  return environmentId !== null && allowed && local && codex
    ? { environmentId, providerInstanceId: codex.instanceId }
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
  const call = startVoiceCall({
    chat: chatFor(ref, title),
    openMicrophone: async () => requestMicrophone(await chooseRecordingMicrophone()),
    openRelay: () => openRelay(host.environmentId, host.providerInstanceId),
    onState: (state) => {
      if (useVoiceSession.getState().active?.call === call) useVoiceSession.setState({ state });
    },
  });
  useVoiceSession.setState({ active: { ref, title, host, call }, state: CONNECTING_CALL });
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
