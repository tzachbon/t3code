// oxlint-disable effecttsgo/node-builtin-import -- drives the relay as the plain Node program it is.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import { expect, it } from "vite-plus/test";

const relay = NodeFS.readFileSync(new URL("./voiceRelay.cjs.txt", import.meta.url), "utf8");

/** Whether a fresh relay for the desktop app's page lets this caller in. */
const opens = (origin: string | null, key: string) =>
  new Promise<boolean>((resolve) => {
    const child = NodeChildProcess.spawn(
      process.execPath,
      ["-e", "eval(process.env.T3_VOICE_RELAY)"],
      {
        env: {
          ...process.env,
          T3_VOICE_RELAY: relay,
          T3_VOICE_KEY: "key",
          T3_VOICE_ORIGIN: "t3code://app",
          T3_VOICE_CODEX: process.execPath,
        },
      },
    );
    const done = (open: boolean) => {
      child.kill();
      resolve(open);
    };
    child.stdout.once("data", (line) => {
      const call = NodeHttp.request({
        host: "127.0.0.1",
        port: /T3VOICEPORT=(\d+)/.exec(String(line))?.[1],
        path: `/${key}`,
        headers: {
          ...(origin === null ? {} : { Origin: origin }),
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version": "13",
        },
      });
      call.on("error", () => done(false));
      call.on("upgrade", (_response, socket) => {
        socket.on("error", () => {});
        done(true);
      });
      call.end();
    });
  });

it("lets in the desktop app, which strips its own Origin, and no other website", async () => {
  expect(
    await Promise.all([
      opens(null, "key"),
      opens("t3code://app", "key"),
      opens("https://example.com", "key"),
      opens(null, "wrong"),
    ]),
  ).toEqual([true, true, false, false]);
});
