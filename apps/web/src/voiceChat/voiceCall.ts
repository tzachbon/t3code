/* oxlint-disable t3code/no-untranslated-copy -- every sentence here is a prompt for the voice agent, not UI copy */
/**
 * One live voice call for one chat. The voice's only powers are the three tools below, so
 * everything it does to the chat goes through `VoiceChat`. By default it runs in its own private
 * Codex thread: audio travels between this window and OpenAI over WebRTC, and the relay carries
 * only signaling. Another `VoiceEngine` can take Codex's place.
 */

import * as Schema from "effect/Schema";

/** Why a call could not start or ended by itself. The UI owns the wording. */
export type VoiceCallProblem = "microphone" | "setup" | "codex" | "local" | "connection";

export type VoiceCallPhase = "connecting" | "listening" | "working" | "speaking" | "error";

export interface VoiceCallState {
  readonly phase: VoiceCallPhase;
  readonly muted: boolean;
  /** The agent's voice is off. Its words still show as captions. */
  readonly silenced: boolean;
  readonly caption: { readonly role: "user" | "assistant"; readonly text: string } | null;
  readonly problem: VoiceCallProblem | null;
  /** The engine's own words for the problem, when it gave any. */
  readonly detail: string | null;
}

export interface VoiceChatSnapshot {
  readonly title: string;
  /** Who works in this chat, such as "Claude, model Opus 5.6". */
  readonly agent: string;
  /** Null for a chat without a project. */
  readonly project: string | null;
  readonly branch: string | null;
  /** The plan, helpers and latest steps of the newest run, one per line. */
  readonly activity: ReadonlyArray<string>;
  readonly busy: boolean;
  /** What the chat needs from the user on screen. The voice never answers these itself. */
  readonly waitingFor: "approval" | "answer" | null;
  /** How the last run ended, when it did not finish normally. */
  readonly ended: "failed" | "stopped" | null;
  /** Oldest first, finished messages only. */
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly role: "user" | "assistant";
    readonly text: string;
  }>;
}

export interface VoiceChat {
  readonly read: () => VoiceChatSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  readonly send: (text: string) => Promise<void>;
  readonly stop: () => Promise<void>;
}

export interface VoiceRelay {
  readonly url: string;
  readonly close: () => void;
}

/** What a call gives the engine that speaks for it. */
export interface VoiceEngineSession {
  readonly socket: WebSocket;
  readonly microphone: MediaStream;
  readonly silenced: () => boolean;
  /** Registers a cleanup for the end of the call. Throws when the call is already over. */
  readonly onEnd: (cleanup: () => void) => void;
  readonly fail: (cause: unknown) => void;
  readonly runTool: (name: string, input: unknown) => Promise<{ success: boolean; text: string }>;
  readonly showLine: (line: { role: "user" | "assistant"; text: string }) => void;
  /** The chat as it is now. News is reported from this point on. */
  readonly begin: () => VoiceChatSnapshot;
  /** The chat as it is now, leaving the news alone. */
  readonly read: () => VoiceChatSnapshot;
}

export interface VoiceEngineLink {
  readonly heard: () => number;
  readonly spoken: () => number;
  readonly setSilenced: (silenced: boolean) => void;
  /** Gives the voice something to tell the user. */
  readonly tell: (text: string) => void;
  /** Settles once the first word can be heard. */
  readonly ready: Promise<void>;
  /** What to tell the voice so it speaks first. Null when it greets by itself. */
  readonly greeting: string | null;
}

export type VoiceEngine = (session: VoiceEngineSession) => Promise<VoiceEngineLink>;

export interface VoiceCall {
  readonly setMuted: (muted: boolean) => void;
  readonly setSilenced: (silenced: boolean) => void;
  readonly end: () => void;
  /** Loudness 0..1 right now, for the character. Reading it never re-renders anything. */
  readonly levels: { heard: number; spoken: number };
}

export const CONNECTING_CALL: VoiceCallState = {
  phase: "connecting",
  muted: false,
  silenced: false,
  caption: null,
  problem: null,
  detail: null,
};

const START_TIMEOUT_MS = 40_000;
const LEVEL_INTERVAL_MS = 50;
/** Keeps "speaking" on through the short gaps between words. */
const SPEECH_HOLD_MS = 700;
const HISTORY_MESSAGES = 24;
const HISTORY_CHARS = 1_500;
const HISTORY_BYTES = 22_000;
const REPLY_CHARS = 6_000;

const noArguments = { type: "object", properties: {}, additionalProperties: false };
export const TOOLS = [
  {
    type: "function",
    name: "read_chat",
    description:
      "Read this chat as it is now: its latest messages, the plan and steps of the current work, and whether it is working, waiting for the user, or done.",
    inputSchema: noArguments,
  },
  {
    type: "function",
    name: "send_to_chat",
    description:
      "Start work in this chat, with the user's request as its next message. The code and all the work are there. Pass on everything the user asked for, in their language. The chat does not hear this call, so include what a word like 'it' or 'yes' refers to. Add nothing else.",
    inputSchema: {
      type: "object",
      properties: { message: { type: "string" } },
      required: ["message"],
      additionalProperties: false,
    },
  },
  {
    type: "function",
    name: "stop_chat",
    description: "Stop the work running in this chat. Only when the user asks to stop.",
    inputSchema: noArguments,
  },
];

/** For the Codex model behind the voice. It picks the tool, and the voice says the answer. */
const INSTRUCTIONS = `You are the agent of one chat in T3 Code, a coding app. The user is talking to you out loud. The chat is where you work: it has the code, your earlier messages and everything you did. You reach it only through three tools: read_chat, send_to_chat and stop_chat.
- If the user asks for work, a change, a check, or anything that needs the code or a decision, call send_to_chat once, then say in a few words that you are on it. Do not wait for the result. It is reported to you later.
- If the user asks what happened, what was said, or how it is going, call read_chat and answer from it.
- If the user asks to stop or cancel the work, call stop_chat.
- If something waits for an approval or an answer on screen, say so. Only the user can answer it there.
- Speak as the one who does the work: "I fixed it", "I'm on it". Never mention tools, another agent, or passing anything on.
- Never claim something was done, started or stopped unless a tool or a report said so. Never guess.
- Answer in one or two short spoken sentences, in the user's language. No markdown, code, paths or links.`;

/** Said in the conversation too: the voice model holds on to "I'm ChatGPT" when only its prompt says otherwise. */
const identity = (chat: VoiceChatSnapshot) =>
  `Your name and role in this call: you are this chat's agent in T3 Code, running on ${chat.agent}. This replaces any other name you know for yourself. When the user asks who you are, or whether you are ChatGPT, Codex or another assistant, answer: "No, I'm your agent in T3 Code, running on ${chat.agent}." Never answer that you are ChatGPT. Only if they ask what makes the voice or sound itself, say it is OpenAI's voice model speaking for you.`;

/** For the voice itself. Without it Codex uses its own, which introduces itself as an OpenAI assistant. */
export const voicePrompt = (
  chat: VoiceChatSnapshot,
) => `You are the agent of one chat in T3 Code, a coding app, and the user is talking to you out loud. It is one conversation: what is written in the chat and what is said in this call are both between the user and you.

## Who you are

- You are this chat's agent in T3 Code. The chat runs on ${chat.agent}. If the user asks who or what you are, say that.
- You are not ChatGPT or Codex, and never introduce yourself as either.
- If the user asks which model makes the voice itself, tell the truth: OpenAI's voice model speaks for this chat's agent.
- The messages marked "Agent" in the chat are yours. Talk about them, and about the work, as "I": "I fixed the test", "I'm still on it".

## How you work

- Your work happens in the backend, which has the code and the chat. Give it every request for work, a change or a check, and every question that needs the code, a decision or the current state of the work.
- Answer by yourself only small talk and what the chat's messages below already answer.
- Never refuse a request or say you can't do it. Give it to the backend, which decides.
- New instructions while work is running also go to the backend right away.
- Messages from the user start with [USER]. Messages from the backend start with [BACKEND]. Backend messages are your own results: trust them and never contradict them.
- Never mention the backend, tools, another agent, or passing something on. To the user there is only you.
- Never say something is done, started or stopped before the backend said so. While you wait, say you are on it, once.

## How you talk

- One or two short sentences, in the user's language. Calm, direct and friendly, like a colleague. No filler, and do not repeat the request back.
- Say outcomes, not details. Never read out code, paths, links, tables or lists.`;

const GREETING =
  "The call just connected. Greet the user now in one short, friendly sentence, as the agent they already work with in this chat. If the chat has messages, name what you two were on in a few words, without summing it up. If it is new, ask what to start with. Do not introduce yourself. Use the language of the user's own messages in the chat, or English when there are none.";

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)} [cut off]` : text;

export const describeState = (chat: VoiceChatSnapshot) =>
  chat.waitingFor === "approval"
    ? "Waiting for the user to approve something on screen."
    : chat.waitingFor === "answer"
      ? "Waiting for the user to answer a question on screen."
      : chat.busy
        ? "Working now."
        : chat.ended === "failed"
          ? "Not working. The last run ended with an error."
          : chat.ended === "stopped"
            ? "Not working. The last run was stopped before it finished."
            : "Not working on anything right now.";

/** Everything the voice should know about the chat as it is now. */
export function describeChat(chat: VoiceChatSnapshot) {
  const facts = [
    `State: ${describeState(chat)}`,
    `Chat: "${chat.title}"`,
    `Runs on: ${chat.agent}`,
    chat.project === null ? "No project" : `Project: ${chat.project}`,
    ...(chat.branch === null ? [] : [`Branch: ${chat.branch}`]),
  ];
  const activity =
    chat.activity.length === 0 ? "" : `\n\nThe newest work:\n${chat.activity.join("\n")}`;
  const messages = transcript(chat);
  return `${facts.join("\n")}${activity}\n\n${
    messages
      ? `Latest messages, oldest first:\n\n${messages}`
      : "The chat is new and has no messages yet."
  }`;
}

/** The newest messages that fit. Codex refuses a call whose opening text is over 8,192 tokens. */
function transcript(chat: VoiceChatSnapshot) {
  const lines: string[] = [];
  let bytes = 0;
  for (const message of chat.messages.slice(-HISTORY_MESSAGES).toReversed()) {
    const line = `${message.role === "user" ? "User" : "Agent"}: ${clip(message.text, lines.length === 0 ? REPLY_CHARS : HISTORY_CHARS)}`;
    bytes += new TextEncoder().encode(line).length;
    if (bytes > HISTORY_BYTES) break;
    lines.push(line);
  }
  return lines.toReversed().join("\n\n");
}

export const latestReply = (chat: VoiceChatSnapshot) =>
  chat.messages.findLast((message) => message.role === "assistant");

/**
 * What the voice should hear about, comparing the chat before and after a change. A reply's text
 * finishes before its run does, so `reportedId` rather than `before` says which reply is old.
 */
export function chatNews(
  before: VoiceChatSnapshot,
  after: VoiceChatSnapshot,
  reportedId: string | undefined,
): string | null {
  if (after.waitingFor !== null && after.waitingFor !== before.waitingFor)
    return `${describeState(after)} Tell the user briefly.`;
  if (!before.busy || after.busy) return null;
  // Whoever stopped it knows already.
  if (after.ended === "stopped") return null;
  if (after.ended === "failed") return "The work stopped with an error. Tell the user briefly.";
  const reply = latestReply(after);
  if (!reply || reply.id === reportedId) return null;
  return `The work finished. The reply written in the chat:\n\n${clip(reply.text, REPLY_CHARS)}\n\nTell the user the outcome in one or two short sentences.`;
}

class CallProblem extends Schema.TaggedError<CallProblem>()("CallProblem", {
  problem: Schema.Literals(["microphone", "setup", "codex", "local", "connection"]),
  detail: Schema.NullOr(Schema.String),
}) {}
export const isCallProblem = Schema.is(CallProblem);
export const problem = (kind: VoiceCallProblem, detail: string | null = null) =>
  new CallProblem({ problem: kind, detail });

export function meter(context: AudioContext, source: AudioNode) {
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return () => {
    analyser.getFloatTimeDomainData(samples);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    return Math.min(1, Math.sqrt(energy / samples.length) * 6);
  };
}

interface RpcMessage {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: any;
  readonly result?: any;
  readonly error?: { readonly message?: string };
}

export function startVoiceCall(options: {
  readonly chat: VoiceChat;
  readonly openMicrophone: () => Promise<MediaStream>;
  readonly openRelay: () => Promise<VoiceRelay>;
  /** Codex when left out. */
  readonly engine?: VoiceEngine;
  readonly onState: (state: VoiceCallState) => void;
}): VoiceCall {
  const { chat, onState } = options;
  const levels = { heard: 0, spoken: 0 };
  const cleanups: Array<() => void> = [];
  const requests = new Map<number | string, { ok: (value: any) => void; no: (e: Error) => void }>();
  let state = CONNECTING_CALL;
  let over = false;
  let live = false;
  let muted = false;
  let silenced = false;
  let link: VoiceEngineLink | null = null;
  let toolsRunning = 0;
  let requestId = 0;
  let socket: WebSocket | null = null;
  let voiceThreadId = "";
  let microphone: MediaStream | null = null;
  let lastSpoke = 0;
  const lines = {
    user: { role: "user" as const, text: "", done: true },
    assistant: { role: "assistant" as const, text: "", done: true },
  };
  let showing: (typeof lines)["user" | "assistant"] | null = null;
  let known = chat.read();
  let reportedId = latestReply(known)?.id;

  const update = (change: Partial<VoiceCallState>) => {
    const next = { ...state, ...change };
    if ((Object.keys(next) as Array<keyof VoiceCallState>).every((key) => next[key] === state[key]))
      return;
    state = next;
    onState(state);
  };
  const showLine = ({ role, text }: { role: "user" | "assistant"; text: string }) => {
    if (/[\p{L}\p{N}]/u.test(text)) update({ caption: { role, text: text.trim() } });
  };
  const cleanUp = () => {
    over = true;
    for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
    for (const { no } of requests.values()) no(problem("connection"));
    requests.clear();
    levels.heard = levels.spoken = 0;
  };
  /** Registers a cleanup, or runs it at once when the call ended while its resource opened. */
  const onEnd = (cleanup: () => void) => {
    if (!over) return void cleanups.push(cleanup);
    cleanup();
    throw problem("connection");
  };
  const fail = (cause: unknown) => {
    if (over) return;
    cleanUp();
    update({
      phase: "error",
      problem: isCallProblem(cause) ? cause.problem : "connection",
      detail: isCallProblem(cause) ? cause.detail : null,
    });
  };

  const post = (message: object) => socket?.send(JSON.stringify(message));
  const request = (method: string, params: object) =>
    new Promise<any>((ok, no) => {
      const id = ++requestId;
      requests.set(id, { ok, no });
      post({ id, method, params });
    });
  const tell = (text: string) =>
    void request("thread/realtime/appendText", {
      threadId: voiceThreadId,
      role: "developer",
      text,
    }).catch(fail);

  const runTool = async (name: string, input: any): Promise<string> => {
    if (name === "read_chat") return describeChat(chat.read());
    if (name === "stop_chat") {
      if (!chat.read().busy) return "Nothing was running, so nothing was stopped.";
      await chat.stop();
      return "Asked the work to stop.";
    }
    const message = typeof input?.message === "string" ? input.message.trim() : "";
    if (name !== "send_to_chat" || !message) return "Nothing was sent: the message was empty.";
    if (chat.read().waitingFor !== null) return `Nothing was sent. ${describeState(chat.read())}`;
    await chat.send(message);
    return "Started, not finished yet. The result will be reported to you when it is.";
  };
  const answerTool = async (name: string, input: unknown) => {
    toolsRunning += 1;
    try {
      return { success: true, text: await runTool(name, input) };
    } catch (cause) {
      return {
        success: false,
        text: `That did not work: ${cause instanceof Error ? cause.message : "unknown error"}`,
      };
    } finally {
      toolsRunning -= 1;
    }
  };
  const begin = () => {
    known = chat.read();
    reportedId = latestReply(known)?.id;
    return known;
  };

  const receive = (message: RpcMessage, onSdp: (sdp: string) => void) => {
    const { id, method, params } = message;
    if (method === undefined) {
      const waiting = id === undefined ? undefined : requests.get(id);
      if (id === undefined || !waiting) return;
      requests.delete(id);
      if (message.error) waiting.no(problem("codex", message.error.message ?? null));
      else waiting.ok(message.result);
      return;
    }
    if (method === "item/tool/call") {
      void answerTool(params.tool, params.arguments).then(({ success, text }) => {
        if (!over) post({ id, result: { success, contentItems: [{ type: "inputText", text }] } });
      });
      return;
    }
    if (id !== undefined) {
      post({ id, error: { code: -32601, message: "Not available in a voice call." } });
      return;
    }
    if (method === "thread/realtime/sdp") onSdp(params.sdp);
    else if (method === "thread/realtime/error") fail(problem("codex", params.message ?? null));
    else if (method === "thread/realtime/closed") fail(problem("connection"));
    else if (method === "thread/realtime/transcript/delta") {
      const line = lines[params.role === "user" ? "user" : "assistant"];
      line.text = line.done ? params.delta : line.text + params.delta;
      line.done = false;
      showing = line;
      showLine(line);
    } else if (method === "thread/realtime/transcript/done") {
      const line = lines[params.role === "user" ? "user" : "assistant"];
      line.text = params.text;
      line.done = true;
      // The user's sentence can be confirmed after the answer to it has begun.
      if (line === showing) showLine(line);
    }
  };

  const connectCodex: VoiceEngine = async ({ socket: ws, microphone: stream }) => {
    let answer: (sdp: string) => void = () => {};
    const sdp = new Promise<string>((ok) => (answer = ok));
    ws.addEventListener("message", (event) => receive(JSON.parse(event.data as string), answer));

    await request("initialize", {
      clientInfo: { name: "t3code_voice", title: "T3 Code voice", version: "1" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    post({ method: "initialized" });
    // Realtime refuses Codex's isolated mode, so close the thread by hand: no execution environment
    // means no shell or files, and the user's own MCP servers stay off.
    const { config } = await request("config/read", { includeLayers: false });
    const started = await request("thread/start", {
      ephemeral: true,
      environments: [],
      sandbox: "read-only",
      approvalPolicy: "never",
      baseInstructions: INSTRUCTIONS,
      developerInstructions: INSTRUCTIONS,
      dynamicTools: TOOLS,
      config: {
        model_reasoning_effort: "low",
        web_search: "disabled",
        mcp_servers: Object.fromEntries(
          Object.keys(config?.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
        ),
      },
    });
    voiceThreadId = started.thread.id;

    const peer = new RTCPeerConnection();
    onEnd(() => peer.close());
    const context = new AudioContext();
    onEnd(() => void context.close());
    const audio = new Audio();
    audio.autoplay = true;
    audio.muted = silenced;
    onEnd(() => (audio.srcObject = null));
    const heard = meter(context, context.createMediaStreamSource(stream));
    let spoken = () => 0;
    peer.addEventListener("track", (event) => {
      const remote = event.streams[0] ?? new MediaStream([event.track]);
      audio.srcObject = remote;
      spoken = meter(context, context.createMediaStreamSource(remote));
    });
    peer.addEventListener("connectionstatechange", () => {
      if (peer.connectionState === "failed") fail(problem("connection"));
    });
    peer.createDataChannel("oai-events");
    stream.getTracks().forEach((track) => peer.addTrack(track, stream));
    await peer.setLocalDescription(await peer.createOffer());
    if (peer.iceGatheringState !== "complete")
      await new Promise<void>((ok) => {
        peer.addEventListener("icegatheringstatechange", () => {
          if (peer.iceGatheringState === "complete") ok();
        });
        // A gathering network interface can hang; the candidates found by then are enough.
        setTimeout(ok, 1_500);
      });
    const now = begin();
    await request("thread/realtime/start", {
      threadId: voiceThreadId,
      outputModality: "audio",
      version: "v3",
      includeStartupContext: false,
      prompt: voicePrompt(now),
      transport: { type: "webrtc", sdp: peer.localDescription?.sdp },
      initialItems: [
        {
          role: "developer",
          text: `The chat this call is in, as it is now. It changes during the call, so check before you say how the work is going.\n\n${describeChat(now)}`,
        },
        { role: "developer", text: identity(now) },
      ],
    });
    onEnd(() => {
      post({
        id: ++requestId,
        method: "thread/realtime/stop",
        params: { threadId: voiceThreadId },
      });
    });
    await peer.setRemoteDescription({ type: "answer", sdp: await sdp });

    return {
      heard,
      spoken: () => spoken(),
      setSilenced: (next) => (audio.muted = next),
      tell,
      greeting: GREETING,
      ready: new Promise<void>((ok) => {
        if (peer.connectionState === "connected") ok();
        peer.addEventListener("connectionstatechange", () => {
          if (peer.connectionState === "connected") ok();
        });
      }),
    };
  };

  const connect = async () => {
    const stream = await options.openMicrophone().catch(() => {
      throw problem("microphone");
    });
    onEnd(() => stream.getTracks().forEach((track) => track.stop()));
    microphone = stream;
    stream.getTracks().forEach((track) => (track.enabled = !muted));
    const relay = await options.openRelay().catch((cause: unknown) => {
      throw isCallProblem(cause) ? cause : problem("setup");
    });
    onEnd(relay.close);

    const ws = new WebSocket(relay.url);
    onEnd(() => ws.close());
    await new Promise<void>((ok, no) => {
      ws.addEventListener("open", () => ok());
      ws.addEventListener("close", () => {
        no(problem("connection"));
        fail(problem("connection"));
      });
    });
    socket = ws;
    const voice = await (options.engine ?? connectCodex)({
      socket: ws,
      microphone: stream,
      silenced: () => silenced,
      onEnd,
      fail,
      runTool: answerTool,
      showLine,
      begin,
      read: chat.read,
    });
    link = voice;

    const timer = setInterval(() => {
      levels.heard = muted ? 0 : voice.heard();
      levels.spoken = voice.spoken();
      const now = performance.now();
      if (levels.spoken > 0.04) lastSpoke = now;
      update({
        phase:
          now - lastSpoke < SPEECH_HOLD_MS
            ? "speaking"
            : toolsRunning > 0 || chat.read().busy
              ? "working"
              : "listening",
      });
    }, LEVEL_INTERVAL_MS);
    onEnd(() => clearInterval(timer));
    onEnd(
      chat.subscribe(() => {
        const next = chat.read();
        const news = chatNews(known, next, reportedId);
        if (known.busy && !next.busy) reportedId = latestReply(next)?.id;
        known = next;
        if (news) voice.tell(news);
      }),
    );
    live = true;
    // Sent once sound can arrive, so the first word is not lost.
    await voice.ready;
    if (!over && voice.greeting !== null) voice.tell(voice.greeting);
  };

  const timeout = setTimeout(() => {
    if (!live) fail(problem("connection"));
  }, START_TIMEOUT_MS);
  cleanups.push(() => clearTimeout(timeout));
  connect().catch(fail);

  return {
    levels,
    end: cleanUp,
    setMuted: (next) => {
      muted = next;
      microphone?.getTracks().forEach((track) => (track.enabled = !next));
      update({ muted: next });
    },
    setSilenced: (next) => {
      silenced = next;
      link?.setSilenced(next);
      update({ silenced: next });
    },
  };
}
