/**
 * The downloadable voice: Liquid's LFM3-Audio-2B, run by llama.cpp on this PC. Every file is
 * pinned to one version and checked against its hash before use.
 */
// Runs under Node on this PC: downloads the files, or serves one call from them.
import programSource from "./localVoice.cjs.txt?raw";

const MODEL =
  "https://huggingface.co/LiquidAI/LFM3-Audio-2B-GGUF/resolve/16545e15b5d3a32fb419bc7a35a5874eff7ff830";
const ENGINE = "https://github.com/ggml-org/llama.cpp/releases/download/b13694";

const engine = (name: string, size: number, sha256: string) => ({
  tag: "b13694",
  name,
  size,
  sha256,
  url: `${ENGINE}/${name}`,
});

export const LOCAL_VOICE = {
  // The program reads these by position: the model, then its audio part.
  files: [
    {
      name: "LFM3-Audio-2B-Q4_K_M.gguf",
      size: 1_099_626_016,
      sha256: "9a773289bd321ed879cd3a76545f6aca506e403851a45fb315420aee45625be2",
      url: `${MODEL}/LFM3-Audio-2B-Q4_K_M.gguf`,
    },
    {
      name: "mmproj-LFM3-Audio-2B-Q8_0.gguf",
      size: 303_811_840,
      sha256: "2b6648b1fd48af16aa0877b0592b144d15070783673e038a379fdbc51d40e365",
      url: `${MODEL}/mmproj-LFM3-Audio-2B-Q8_0.gguf`,
    },
  ],
  bins: {
    "win32-x64": engine(
      "llama-b13694-bin-win-vulkan-x64.zip",
      31_169_780,
      "70edd73a7161430266ce77753bb68f24c297933e9f2e07d6909eedb1a4d14dae",
    ),
    "darwin-arm64": engine(
      "llama-b13694-bin-macos-arm64.tar.gz",
      17_911_225,
      "662c0ca2a218781b44702468a1e1dd8fc8059a814b3b5ba89c03bf9970837ab4",
    ),
    "linux-x64": engine(
      "llama-b13694-bin-ubuntu-vulkan-x64.tar.gz",
      29_510_916,
      "2a3e03ca060acb402e555055cdecf554f189ebf108c260ba3276b089209ea389",
    ),
  },
} as const;

/** What the settings page says it downloads. The engine adds about 30 MB. */
export const LOCAL_VOICE_BYTES = LOCAL_VOICE.files.reduce((sum, file) => sum + file.size, 0);

export const localVoiceProgram = (action: "status" | "install" | "remove" | "serve") => ({
  source: programSource,
  env: { T3_VOICE_ACTION: action, T3_VOICE_LOCAL: JSON.stringify(LOCAL_VOICE) },
});

export type LocalVoiceReport =
  | { readonly state: "installed" | "missing" | "unsupported" }
  | { readonly state: "progress"; readonly percent: number }
  | { readonly state: "error"; readonly reason: string };

/** The program's newest report in what it printed. A terminal may wrap or repeat lines. */
export function readLocalVoiceReport(text: string): LocalVoiceReport | null {
  const last = [...text.matchAll(/T3LOCAL=([a-z]+)(?::([^;]*))?;/g)].at(-1);
  switch (last?.[1]) {
    case "installed":
    case "missing":
    case "unsupported":
      return { state: last[1] };
    case "progress":
      return { state: "progress", percent: Number(last[2]) };
    case "error":
      return { state: "error", reason: last[2] ?? "" };
    default:
      return null;
  }
}

export function localVoiceFailure(text: string): string | null {
  const report = readLocalVoiceReport(text);
  return report?.state === "error" ? report.reason : null;
}

/** A product name, the same in every language. */
export const LOCAL_VOICE_NAME = "LFM3-Audio";
