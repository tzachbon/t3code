import { T, useGT } from "gt-react";
import { CheckIcon, DownloadIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { useSpeechModelSizeFormatter } from "~/components/settings/SpeechModelComparison";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import {
  cancelLocalVoiceDownload,
  checkLocalVoice,
  downloadLocalVoice,
  removeLocalVoice,
  useLocalVoiceInstall,
} from "./localVoiceInstall";
import { LOCAL_VOICE_BYTES, LOCAL_VOICE_NAME } from "./localVoiceModel";
import { useVoiceEngine, useVoiceHost } from "./voiceSession";

function UseButton(props: {
  readonly name: string;
  readonly selected: boolean;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  return props.selected ? (
    <Button size="sm" variant="secondary" disabled>
      <CheckIcon />
      <T>Selected</T>
    </Button>
  ) : (
    <Button
      size="sm"
      variant="outline"
      disabled={props.disabled}
      aria-label={gt`Use ${{ name: props.name }} for voice calls`}
      onClick={props.onSelect}
    >
      <T>Use</T>
    </Button>
  );
}

/** Which voice answers when you talk to a chat: Codex, or a model downloaded to this PC. */
export function VoiceCallSettingsSection() {
  const gt = useGT();
  const formatSize = useSpeechModelSizeFormatter();
  const host = useVoiceHost();
  const environmentId = host?.environmentId;
  const [engine, setEngine] = useVoiceEngine();
  const install = useLocalVoiceInstall();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks this PC which files it has when the page opens.
  useEffect(() => {
    if (environmentId) checkLocalVoice(environmentId);
  }, [environmentId]);
  if (!host) return null;
  const { state, percent, error } = install;
  const codexMissing = host.codexInstanceId === null;
  return (
    <SettingsSection
      id="voice-calls"
      title={gt`Voice calls`}
      description={gt`Who answers when you talk to a chat. A change counts from the next call.`}
    >
      <SettingsRow
        devicePreference
        title="Codex"
        description={
          codexMissing
            ? gt`Codex isn’t set up on this PC.`
            : gt`GPT Live through your ChatGPT account. The smarter voice, in many languages.`
        }
        control={
          <UseButton
            name="Codex"
            selected={engine === "codex" && !codexMissing}
            disabled={codexMissing}
            onSelect={() => setEngine("codex")}
          />
        }
      />
      <SettingsRow
        devicePreference
        title={LOCAL_VOICE_NAME}
        description={gt`Runs on this PC, so your voice never leaves it. English only, and it can misunderstand more often. ${{ size: formatSize(LOCAL_VOICE_BYTES) }}. Not licensed for companies that earn $10 million or more a year.`}
        status={
          error !== null ? (
            <span role="alert" className="text-destructive">
              {error || gt`Voice needs Node.js on this PC.`}
            </span>
          ) : state === "unsupported" ? (
            gt`Not available for this kind of computer.`
          ) : state === "downloading" ? (
            <span role="status">{gt`${{ percent }}% downloaded`}</span>
          ) : null
        }
        control={
          state === "installed" ? (
            <div className="flex items-center gap-1.5">
              <UseButton
                name={LOCAL_VOICE_NAME}
                selected={engine === "local"}
                onSelect={() => setEngine("local")}
              />
              <SharedTooltipTrigger
                label={gt`Delete ${{ name: LOCAL_VOICE_NAME }}`}
                render={
                  <Button
                    size="icon-sm"
                    variant="outline"
                    aria-label={gt`Delete ${{ name: LOCAL_VOICE_NAME }}`}
                    onClick={() => removeLocalVoice(host.environmentId)}
                  />
                }
              >
                <Trash2Icon />
              </SharedTooltipTrigger>
            </div>
          ) : state === "downloading" ? (
            <Button
              size="icon-sm"
              variant="outline"
              aria-label={gt`Cancel ${{ name: LOCAL_VOICE_NAME }} download`}
              onClick={() => cancelLocalVoiceDownload(host.environmentId)}
            >
              <XIcon />
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={state !== "missing"}
              onClick={() => downloadLocalVoice(host.environmentId)}
            >
              <DownloadIcon />
              <T>Download</T>
            </Button>
          )
        }
      />
    </SettingsSection>
  );
}
