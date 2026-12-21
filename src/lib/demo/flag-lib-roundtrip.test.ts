import { afterEach, describe, it, expect, vi } from "vitest";
import { mockAnki } from "./mock-anki";
import { setNoteFlag, fetchCardFlags } from "@/lib/flags";

describe("app-level flag write/read through the mock", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("persists flags set via setNoteFlag and reads them via fetchCardFlags", async () => {
    // Exercise the real transport, including multi response unwrapping.
    vi.stubEnv("VITE_DEMO", "1");
    const names = (await mockAnki("deckNames")) as string[];
    const noteIds = (await mockAnki("findNotes", {
      query: `deck:"${names[0]}"`,
    })) as number[];
    const cids: number[] = [];
    for (const nid of noteIds.slice(0, 6)) {
      const info = (await mockAnki("notesInfo", { notes: [nid] })) as {
        cards: number[];
      }[];
      cids.push(info[0].cards[0]);
    }

    // Flag them 1..N the way the app does (one setNoteFlag per note's cards).
    for (let i = 0; i < cids.length; i++) await setNoteFlag([cids[i]], i + 1);

    const flags = await fetchCardFlags(cids);
    expect(cids.map((c) => flags.get(c) ?? 0)).toEqual(
      cids.map((_, i) => i + 1),
    );

    const setItem = vi.fn();
    vi.stubGlobal("sessionStorage", { setItem });
    await setNoteFlag(cids, 5);
    await fetchCardFlags(cids);
    // One snapshot for the whole write batch and none for the read batch.
    expect(setItem).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(setItem.mock.calls[0][1]);
    for (const id of noteIds.slice(0, cids.length)) {
      expect(snapshot.notes.find((n: { noteId: number }) => n.noteId === id)?.flag).toBe(5);
    }

    // Clearing writes 0 and drops the flag back out of the search.
    await setNoteFlag([cids[0]], 0);
    const after = await fetchCardFlags(cids);
    expect(after.get(cids[0]) ?? 0).toBe(0);
  });
});
