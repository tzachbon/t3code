/* oxlint-disable t3code/no-untranslated-copy -- every sentence here is a prompt for the voice model, not UI copy */
/**
 * A voice that runs on this PC instead of in Codex: LFM3-Audio behind llama.cpp's `/v1/realtime`.
 * It takes turns and leaves it to the client to say when one ends, so this file listens for
 * speech, plays the answers, and stops them when the user talks over them.
 */
import workletUrl from "../speech/pcmWorklet.ts?worker&url";
import { describeState, meter, problem, TOOLS, type VoiceEngine } from "./voiceCall";

const INPUT_RATE = 16_000;
const OUTPUT_RATE = 24_000;
/** The microphone worklet hands over 100 ms at a time. */
const STARTS_AFTER_CHUNKS = 3;
const ENDS_AFTER_CHUNKS = 7;
const LEAD_IN_CHUNKS = 3;
const LONGEST_TURN_CHUNKS = 300;
/** A small model loses the thread in a long transcript. The newest messages are at the end. */
const TOOL_CHARS = 3_000;

// The first sentence is the one the model was trained to combine tools and speech with.
const INSTRUCTIONS = `Respond with function calls, and interleaved text and audio.

You are the friendly voice of one chat in a coding app. A separate coding agent does all the work.
- When the user is only talking, such as a greeting, thanks, a comment, thinking aloud or a goodbye, call just_talk.
- When the user wants work, a change or a check, call send_to_chat once. It passes on the user's own words, so you never write the message.
- When the user asks what happened or how it is going, call read_chat.
- When the user asks to stop the work, call stop_chat.
- After a function result, say only what it says. Never guess.
Answer in one short spoken sentence, in English.`;

const noArguments = { type: "object", properties: {}, additionalProperties: false };
/**
 * This model calls a function on nearly every turn and makes up what it writes in one. So small
 * talk has a function of its own, and `send_to_chat` takes no message: the user's words are sent.
 */
const LOCAL_TOOLS = [
  {
    type: "function",
    name: "just_talk",
    description:
      "Use this when the user is only talking: a greeting, thanks, praise, a comment, thinking aloud, speaking to someone else, or saying goodbye. Nothing is sent or looked up.",
    parameters: noArguments,
  },
  ...TOOLS.map(({ type, name, description, inputSchema }) =>
    name === "send_to_chat"
      ? {
          type,
          name,
          description:
            "Pass the user's latest request on to this chat's agent, word for word. The agent can see the code and does the work. Only when the user asks for work, a change or a check, or has something to ask or tell the agent.",
          parameters: noArguments,
        }
      : { type, name, description, parameters: inputSchema },
  ),
];
const TRANSCRIPT_TIMEOUT_MS = 15_000;
/** Going on this soon after a turn ended means it was only a pause for breath. */
const SAME_TURN_MS = 1_500;

export type Heard = "quiet" | "start" | "speech" | "end";

/**
 * Finds where the user's turns start and end from the loudness of each chunk.
 * ponytail: a loudness gate over the browser's own noise suppression. Steady loud noise, like
 * music, can still count as speech. A speech model such as Silero is the upgrade.
 */
export function createTurnListener() {
  let floor = 0.004;
  let loud = 0;
  let quiet = 0;
  let length = 0;
  let talking = false;
  return (level: number): Heard => {
    const speech = level > Math.max(0.012, floor * 3.5);
    if (!speech) floor += (level - floor) * (level < floor ? 0.3 : 0.05);
    if (!talking) {
      loud = speech ? loud + 1 : 0;
      if (loud < STARTS_AFTER_CHUNKS) return "quiet";
      talking = true;
      quiet = length = 0;
      return "start";
    }
    length += 1;
    quiet = speech ? 0 : quiet + 1;
    if (quiet < ENDS_AFTER_CHUNKS && length < LONGEST_TURN_CHUNKS) return "speech";
    talking = false;
    loud = 0;
    return "end";
  };
}

const loudness = (chunk: Float32Array) => {
  let energy = 0;
  for (const sample of chunk) energy += sample * sample;
  return Math.sqrt(energy / Math.max(1, chunk.length));
};

const toBase64 = (chunk: Float32Array) => {
  const pcm = new DataView(new ArrayBuffer(chunk.length * 2));
  chunk.forEach((sample, index) =>
    pcm.setInt16(index * 2, Math.max(-1, Math.min(1, sample)) * 32_767, true),
  );
  let text = "";
  for (const byte of new Uint8Array(pcm.buffer)) text += String.fromCharCode(byte);
  return btoa(text);
};

const fromBase64 = (text: string) => {
  const bytes = Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
  const pcm = new DataView(bytes.buffer);
  return Float32Array.from(
    { length: bytes.length >> 1 },
    (_, index) => pcm.getInt16(index * 2, true) / 32_768,
  );
};

interface ServerEvent {
  readonly type: string;
  readonly delta?: string;
  readonly transcript?: string;
  readonly name?: string;
  readonly call_id?: string;
  readonly error?: { readonly message?: string };
}

/** Writes down one turn of speech, in a session of its own beside the conversation. */
const writeDown = (url: string, turn: ReadonlyArray<string>) =>
  new Promise<string>((done, failed) => {
    const socket = new WebSocket(url);
    const post = (message: object) => socket.send(JSON.stringify(message));
    const giveUp = () => {
      failed(new Error("the words could not be made out"));
      socket.close();
    };
    const timer = setTimeout(giveUp, TRANSCRIPT_TIMEOUT_MS);
    socket.addEventListener("close", () => {
      clearTimeout(timer);
      giveUp();
    });
    socket.addEventListener("message", (message) => {
      const event: ServerEvent = JSON.parse(message.data as string);
      if (event.type === "session.created")
        post({
          type: "session.update",
          session: {
            type: "transcription",
            audio: {
              input: { format: { rate: INPUT_RATE }, transcription: { language: "en" } },
            },
          },
        });
      else if (event.type === "session.updated") {
        for (const audio of turn) post({ type: "input_audio_buffer.append", audio });
        post({ type: "input_audio_buffer.commit" });
      } else if (event.type === "conversation.item.input_audio_transcription.completed") {
        done(event.transcript?.trim() ?? "");
        socket.close();
      } else if (event.type === "error") giveUp();
    });
  });

/** One thing the user said, from the first word to the pause after the last. */
interface Turn {
  readonly audio: string[];
  endedAt: number;
  /** It has done something in the chat, so it can no longer grow. */
  acted: boolean;
  /** The user went on after a short pause, and a longer turn took its place. */
  replaced: boolean;
}

export const connectLocalVoice: VoiceEngine = async (session) => {
  const { socket, microphone, fail, onEnd } = session;
  const turnUrl = `${socket.url}/turn`;

  const context = new AudioContext();
  onEnd(() => void context.close());
  const voice = context.createGain();
  const speaker = context.createGain();
  speaker.gain.value = session.silenced() ? 0 : 1;
  voice.connect(speaker).connect(context.destination);
  const playing = new Set<AudioBufferSourceNode>();
  let playUntil = 0;
  const play = (samples: Float32Array<ArrayBuffer>) => {
    if (samples.length === 0) return;
    const buffer = context.createBuffer(1, samples.length, OUTPUT_RATE);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(voice);
    playUntil = Math.max(playUntil, context.currentTime + 0.05);
    source.start(playUntil);
    playUntil += buffer.duration;
    playing.add(source);
    source.addEventListener("ended", () => {
      playing.delete(source);
      next();
    });
  };
  const hush = () => {
    for (const source of playing) source.stop();
    playing.clear();
    playUntil = 0;
  };

  /**
   * Every exchange gets a session of its own. In one long session this model starts to answer from
   * memory instead of looking, and to send small talk to the chat.
   */
  let line: { readonly socket: WebSocket; ready: boolean } | null = null;
  let answering = false;
  let turn: Turn | null = null;
  let userTalking = false;
  /** The turn is over and waits for its answer. */
  let due = false;
  /** How much of the turn the line has been given. */
  let given = 0;
  let caption = "";
  let calls: ServerEvent[] = [];
  const news: string[] = [];

  const post = (message: object) => line?.socket.send(JSON.stringify(message));
  const closeLine = () => {
    const closing = line;
    line = null;
    answering = false;
    closing?.socket.close();
  };
  onEnd(closeLine);
  const openLine = () => {
    closeLine();
    const opening = { socket: new WebSocket(turnUrl), ready: false };
    line = opening;
    given = 0;
    opening.socket.addEventListener("message", (message) => {
      if (line === opening) receive(JSON.parse(message.data as string));
    });
    opening.socket.addEventListener("close", () => {
      if (line === opening) fail(problem("local"));
    });
  };

  /** With `none` it must speak. Left to choose, this model can start another call instead. */
  const respond = (tools: "auto" | "none") => {
    answering = true;
    caption = "";
    calls = [];
    post({
      type: "response.create",
      response: {
        tool_choice: tools,
        ...(tools === "none" ? { output_modalities: ["text", "audio"] } : {}),
      },
    });
  };
  /** Does what is due: the user's turn first, then news. */
  const next = () => {
    if (answering || socket.readyState !== WebSocket.OPEN) return;
    const listening = turn !== null && (userTalking || due);
    if (!listening && (playing.size > 0 || news.length === 0)) return;
    if (line === null) return openLine();
    if (!line.ready) return;
    if (listening) {
      for (; given < turn!.audio.length; given += 1)
        post({ type: "input_audio_buffer.append", audio: turn!.audio[given] });
      if (!due) return;
      due = false;
      post({ type: "input_audio_buffer.commit" });
      respond("auto");
    } else {
      const text = news.shift();
      post({
        type: "conversation.item.create",
        item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
      });
      respond("none");
    }
  };

  const runCall = async (name: string, asked: Turn) => {
    if (name === "just_talk")
      return { success: true, text: "Nothing was sent. Just answer the user now, briefly." };
    if (name !== "send_to_chat") {
      asked.acted = name === "stop_chat";
      return session.runTool(name, {});
    }
    // Half a request can mean the opposite of all of it, so the user gets time to go on.
    const [message] = await Promise.all([
      writeDown(turnUrl, asked.audio).catch(() => ""),
      new Promise((done) => setTimeout(done, asked.endedAt + SAME_TURN_MS - performance.now())),
    ]);
    if (asked.replaced || socket.readyState !== WebSocket.OPEN) return null;
    asked.acted = true;
    if (!message)
      return {
        success: false,
        text: "Nothing was sent: you did not catch that. Ask the user to repeat it.",
      };
    session.showLine({ role: "user", text: message });
    return session.runTool(name, { message });
  };
  const answerCalls = async () => {
    // One request per turn: this small model tends to send the same request again.
    const [call, ...extra] = calls;
    const asked = turn;
    const askedOn = line;
    if (!call || !asked) return;
    const result = await runCall(call.name ?? "", asked);
    if (result === null) return;
    if (line !== askedOn) {
      // The user is on to something else. Only a failure is worth coming back to.
      if (!result.success) news.push(`${result.text} Tell the user briefly.`);
      return next();
    }
    const text =
      result.text.length > TOOL_CHARS
        ? `${result.text.split("\n", 1)[0]}\n\n[older text cut off]${result.text.slice(-TOOL_CHARS)}`
        : result.text;
    const output = (id: string | undefined, value: string) =>
      post({
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: id, output: value },
      });
    output(call.call_id, text);
    for (const other of extra) output(other.call_id, "Not done: one action at a time.");
    respond("none");
  };

  const greeted = Promise.withResolvers<void>();
  const receive = (event: ServerEvent) => {
    switch (event.type) {
      case "session.created": {
        const chat = session.read();
        post({
          type: "session.update",
          session: {
            type: "realtime",
            instructions: `${INSTRUCTIONS}\n\nThe chat is called "${chat.title}". ${describeState(chat)}`,
            audio: { input: { format: { rate: INPUT_RATE } } },
            tools: LOCAL_TOOLS,
          },
        });
        return;
      }
      case "session.updated":
        if (line) line.ready = true;
        return next();
      case "response.output_text.delta":
      case "response.output_audio_transcript.delta":
        caption += event.delta ?? "";
        return session.showLine({ role: "assistant", text: caption });
      case "response.output_audio.delta":
        greeted.resolve();
        return play(fromBase64(event.delta ?? ""));
      case "response.function_call_arguments.done":
        calls.push(event);
        return;
      case "response.done":
        greeted.resolve();
        if (calls.length > 0) return void answerCalls().catch(fail);
        closeLine();
        return next();
      case "error":
        fail(problem("local", event.error?.message ?? null));
    }
  };

  await context.audioWorklet.addModule(workletUrl);
  const source = context.createMediaStreamSource(microphone);
  const capture = new AudioWorkletNode(context, "t3-pcm-capture", { channelCount: 1 });
  onEnd(() => capture.port.close());
  source.connect(capture).connect(context.destination);
  const listen = createTurnListener();
  let leadIn: Float32Array[] = [];
  capture.port.addEventListener("message", ({ data }: MessageEvent<Float32Array | number>) => {
    if (typeof data === "number") return;
    const heard = listen(loudness(data));
    if (heard === "quiet") {
      leadIn = [...leadIn, data].slice(-(LEAD_IN_CHUNKS + STARTS_AFTER_CHUNKS));
      return;
    }
    if (heard === "start") {
      hush();
      const before = turn;
      const goesOn =
        before !== null &&
        !before.acted &&
        before.audio.length < LONGEST_TURN_CHUNKS &&
        (due || performance.now() - before.endedAt < SAME_TURN_MS);
      if (goesOn) before.replaced = true;
      turn = {
        audio: [...(goesOn ? before.audio : []), ...leadIn.map(toBase64)],
        endedAt: Infinity,
        acted: false,
        replaced: false,
      };
      leadIn = [];
      userTalking = true;
      due = false;
      openLine();
    }
    turn?.audio.push(toBase64(data));
    if (heard === "end" && turn) {
      turn.endedAt = performance.now();
      userTalking = false;
      due = true;
    }
    next();
  });
  capture.port.start();
  await context.resume();
  session.begin();
  // The first answer after a start can take seconds, so the call opens with the greeting's sound.
  news.push("Hello!");
  next();
  await greeted.promise;
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
  capture.port.postMessage("start");

  return {
    heard: meter(context, source),
    spoken: meter(context, voice),
    setSilenced: (silenced) => (speaker.gain.value = silenced ? 0 : 1),
    tell: (text) => {
      news.push(text);
      next();
    },
    ready: Promise.resolve(),
    greeting: null,
  };
};
