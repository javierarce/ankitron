// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TtsDialog } from "./tts-dialog";
import { getCachedVoices, getModelId, ttsFilename } from "@/lib/elevenlabs";

const invoke = vi.hoisted(() => {
  // The ElevenLabs module detects Tauri at import time.
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  return vi.fn(async (command: string) => {
    if (command === "elevenlabs_voices") {
      return {
        voices: [
          {
            voice_id: "roger", name: "Roger", category: "premade",
            labels: { language: "en" },
            verified_languages: [{ language: "en" }, { language: "es" }, { language: "de" }],
          },
          {
            voice_id: "voice-1", name: "Laia", labels: { language: "ca" },
            verified_languages: [{ language: "es" }, { language: "ca" }],
          },
          { voice_id: "multi", verified_languages: [{ language: "it" }, { language: "es" }] },
          { voice_id: "single", verified_languages: [{ language: "ca-ES" }, { language: "ca" }] },
          { voice_id: "shared", sharing: { labels: { language: "IT" } } },
          { voice_id: "unsupported", labels: { language: "xx" } },
        ],
      };
    }
    if (command === "elevenlabs_tts") return "bXAz";
    throw new Error(command);
  });
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@/lib/audio", () => ({
  storeAudioBytes: async (_data: string, name: string) => name,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("derives the language from the selected voice without a language picker", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  vi.stubGlobal("URL", { createObjectURL: () => "blob:clip", revokeObjectURL: vi.fn() });
  const user = userEvent.setup();
  const onInsert = vi.fn();
  const text = "Bon dia";
  const dialog = <TtsDialog text={text} deckName="Català" onInsert={onInsert} onClose={vi.fn()} />;
  render(dialog);

  const voice = await screen.findByLabelText("Voice");
  expect(screen.getAllByRole("combobox")).toHaveLength(1);
  const groups = screen.getAllByRole("group");
  expect(groups.map((group) => group.getAttribute("label"))).toEqual([
    "Catalan", "Italian", "Auto-detect",
  ]);
  const names = groups.map((group) =>
    Array.from(group.children, (option) => option.textContent)
  );
  expect(names).toEqual([
    ["Laia", "single"], ["shared"], ["multi", "Roger", "unsupported"],
  ]);
  expect(getCachedVoices().map((v) => v.languageCode)).toEqual([
    "", "ca", "", "ca", "it", "",
  ]);
  await user.click(screen.getByText("Generate"));
  await screen.findByText("Play", { exact: false });
  expect(invoke).toHaveBeenCalledWith("elevenlabs_tts", {
    text, voiceId: "roger", modelId: "eleven_multilingual_v2", languageCode: null,
  });

  await user.selectOptions(voice, "Laia");
  expect(screen.queryByText(/Using Eleven v3/)).toBeNull();
  expect(screen.queryByText(/Play/)).toBeNull();
  await user.click(screen.getByText("Generate"));
  await screen.findByText(/Play/);
  expect(invoke).toHaveBeenCalledWith("elevenlabs_tts", {
    text, voiceId: "voice-1", modelId: "eleven_v3", languageCode: "ca",
  });
  await user.click(screen.getByText("Insert"));
  await waitFor(() => expect(onInsert).toHaveBeenCalledWith(
    ttsFilename(text, "voice-1", "eleven_v3", "ca")
  ));
  expect(getModelId()).toBe("eleven_multilingual_v2");
});
