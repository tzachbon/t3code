/** Whether this PC has the downloadable voice, and its download. Outlives the settings page. */
import type { EnvironmentId } from "@t3tools/contracts";
import { create } from "zustand";

import { localVoiceProgram, readLocalVoiceReport } from "./localVoiceModel";
import { chooseVoiceEngine, endVoice, runVoiceProgram, useVoiceSession } from "./voiceSession";

interface LocalVoiceInstall {
  readonly state: "checking" | "missing" | "unsupported" | "downloading" | "removing" | "installed";
  readonly percent: number;
  /** What went wrong. An empty text means the program could not run at all. */
  readonly error: string | null;
}

export const useLocalVoiceInstall = create<LocalVoiceInstall>(() => ({
  state: "checking",
  percent: 0,
  error: null,
}));
const set = useLocalVoiceInstall.setState;

let stopProgram: (() => void) | null = null;
let latest = 0;

async function perform(environmentId: EnvironmentId, action: "status" | "install" | "remove") {
  const turn = ++latest;
  let printed = "";
  const finish = () => {
    if (turn !== latest) return;
    latest += 1;
    stopProgram?.();
    stopProgram = null;
    const report = readLocalVoiceReport(printed);
    if (report === null || report.state === "error" || report.state === "progress")
      set({
        // A failed delete leaves the files in place.
        state: action === "remove" ? "installed" : "missing",
        error: report?.state === "error" ? report.reason : "",
      });
    else {
      set({ state: report.state, error: null });
      if (action === "install" && report.state === "installed") chooseVoiceEngine("local");
    }
  };
  try {
    const stop = await runVoiceProgram(environmentId, {
      ...localVoiceProgram(action),
      onOutput: (text) => {
        printed = text;
        const report = readLocalVoiceReport(text);
        if (report?.state === "progress") {
          if (turn === latest) set({ percent: report.percent });
        } else if (report !== null) queueMicrotask(finish);
      },
      onExit: () => queueMicrotask(finish),
    });
    // It can be over, or cancelled, before its terminal was handed back.
    if (turn === latest) stopProgram = stop;
    else stop();
  } catch {
    finish();
  }
}

export function checkLocalVoice(environmentId: EnvironmentId) {
  if (["downloading", "removing"].includes(useLocalVoiceInstall.getState().state)) return;
  void perform(environmentId, "status");
}

export function downloadLocalVoice(environmentId: EnvironmentId) {
  set({ state: "downloading", percent: 0, error: null });
  void perform(environmentId, "install");
}

export function cancelLocalVoiceDownload(environmentId: EnvironmentId) {
  stopProgram?.();
  stopProgram = null;
  set({ state: "missing", error: null });
  // Clears the unfinished file.
  void perform(environmentId, "status");
}

export function removeLocalVoice(environmentId: EnvironmentId) {
  // A call in progress keeps the files open.
  if (useVoiceSession.getState().active?.local) endVoice();
  chooseVoiceEngine("codex");
  set({ state: "removing", error: null });
  void perform(environmentId, "remove");
}
