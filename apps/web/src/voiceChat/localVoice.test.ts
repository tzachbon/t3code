import { expect, it } from "vite-plus/test";

import { createTurnListener } from "./localVoice";
import { readLocalVoiceReport } from "./localVoiceModel";

const hear = (levels: ReadonlyArray<number>) => {
  const listen = createTurnListener();
  return levels.map(listen).filter((heard) => heard === "start" || heard === "end");
};
const chunks = (count: number, level: number) => Array.from({ length: count }, () => level);

it("takes a turn through a short pause, and ends it after a longer one", () => {
  const speech = chunks(8, 0.1);
  expect(
    hear([...chunks(10, 0.003), ...speech, ...chunks(4, 0.003), ...speech, ...chunks(9, 0.003)]),
  ).toEqual(["start", "end"]);
});

it("ignores a click and a steady fan", () => {
  expect(hear([...chunks(10, 0.003), 0.3, 0.3, ...chunks(20, 0.003)])).toEqual([]);
  expect(hear(chunks(60, 0.01))).toEqual([]);
});

it("reads the newest report from a terminal's output", () => {
  expect(readLocalVoiceReport("PS> node\r\nT3LOCAL=progress:4;\r\nT3LOCAL=progress:41;")).toEqual({
    state: "progress",
    percent: 41,
  });
  expect(readLocalVoiceReport("T3LOCAL=progress:99;\nT3LOCAL=installed;\n")).toEqual({
    state: "installed",
  });
  expect(readLocalVoiceReport("node: not found")).toBeNull();
});
