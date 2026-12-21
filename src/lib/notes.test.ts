import { beforeEach, expect, it, vi } from "vitest";
import { ankiFetch } from "./anki-fetch";
import { replaceNote, saveNoteEdits } from "./notes";

vi.mock("./anki-fetch", () => ({ ankiFetch: vi.fn() }));
const send = vi.mocked(ankiFetch);
const note = {
  noteId: 1, cards: [10], tags: ["tag"], mod: 5, modelName: "Basic",
  fields: { Front: { value: "A", order: 0 }, Back: { value: "B", order: 1 } },
};
beforeEach(() => { send.mockReset(); });

it("leaves concurrent edits to other fields alone and returns authoritative cards", async () => {
  const live = { ...note, fields: { ...note.fields, Back: { value: "new", order: 1 } } };
  const saved = { ...live, mod: 8, cards: [10, 11], fields: { ...live.fields, Front: { value: "C", order: 0 } } };
  send.mockResolvedValueOnce([live]).mockResolvedValueOnce(null).mockResolvedValueOnce([saved]);
  expect(await saveNoteEdits(note, { Front: "C", Back: "B" }, note.tags)).toEqual(saved);
  expect(send).toHaveBeenNthCalledWith(2, "updateNote", { note: { id: 1, fields: { Front: "C" } } });
});

it.each([{}, { ...note, tags: [] }, { ...note, fields: {} }])("refuses a stale or missing note", async (live) => {
  send.mockResolvedValueOnce([live]);
  await expect(saveNoteEdits(note, { Front: "C" }, ["changed"])).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
});

it("keeps the original if a replacement cannot be verified", async () => {
  send.mockResolvedValueOnce([note]).mockResolvedValueOnce(2).mockResolvedValueOnce([{}]);
  await expect(replaceNote(note, {
    deckName: "D", modelName: "Cloze", fields: { Text: "{{c1::a}}" }, tags: [],
  })).rejects.toThrow(/incomplete/);
  expect(send.mock.calls.map(([action]) => action)).toEqual(["notesInfo", "addNote", "notesInfo"]);
});

it("scopes operator searches to the literal current deck and its descendants", async () => {
  const { findDeckNoteIds } = await import("./notes");
  send.mockResolvedValueOnce({ current: 1, "current::A": 2, other: 3 }).mockResolvedValueOnce([7]);
  expect(await findDeckNoteIds("current", "tag:a or tag:b")).toEqual([7]);
  expect(send).toHaveBeenLastCalledWith("findNotes", { query: "(did:1 OR did:2) (tag:a or tag:b)" });
});
