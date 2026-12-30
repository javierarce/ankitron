import type { ElevenLabsVoice } from "@/lib/elevenlabs";

const languageNames = typeof Intl.DisplayNames === "function"
  ? new Intl.DisplayNames("en", { type: "language" })
  : undefined;

export function VoiceOptions({ voices }: { voices: ElevenLabsVoice[] }) {
  const groups = new Map<string, ElevenLabsVoice[]>();
  const autoDetect: ElevenLabsVoice[] = [];

  for (const voice of voices) {
    if (!voice.languageCode) {
      autoDetect.push(voice);
      continue;
    }
    const label = languageNames?.of(voice.languageCode) ?? voice.languageCode;
    const group = groups.get(label);
    if (group) group.push(voice);
    else groups.set(label, [voice]);
  }

  const sorted = [...groups].sort(([a], [b]) => a.localeCompare(b, "en"));
  if (autoDetect.length) sorted.push(["Auto-detect", autoDetect]);

  return sorted.map(([label, group]) => (
    <optgroup key={label} label={label}>
      {group
        .sort((a, b) => a.name.localeCompare(b.name, "en"))
        .map((voice) => (
          <option key={voice.voiceId} value={voice.voiceId}>
            {voice.name}
          </option>
        ))}
    </optgroup>
  ));
}
