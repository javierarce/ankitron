// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("loads and groups voices by code when WebKit lacks Intl.DisplayNames", async () => {
  vi.stubGlobal("Intl", Object.create(Intl, { DisplayNames: { value: undefined } }));
  const { VoiceOptions } = await import("./voice-options");

  render(
    <select>
      <VoiceOptions voices={[{ voiceId: "1", name: "Laia", languageCode: "ca" }]} />
    </select>
  );

  expect(screen.getByRole("group", { name: "ca" }).textContent).toBe("Laia");
});
