import { expect, it, vi } from "vitest";
import { inspectDeckDeletion } from "./decks";
import { ankiFetch } from "./anki-fetch";

vi.mock("./anki-fetch", () => ({ ankiFetch: vi.fn() }));

it.each(["filtered", "current"])("uses exact IDs for %s and every descendant", async (name) => {
  const decks = { [name]: 2, [name + "::A"]: 3, unrelated: 4 };
  const send = vi.mocked(ankiFetch);
  send.mockResolvedValueOnce(decks).mockResolvedValueOnce([7, 8])
    .mockResolvedValueOnce(decks).mockResolvedValueOnce([7, 9]);
  const before = await inspectDeckDeletion(name);
  const after = await inspectDeckDeletion(name);
  expect(send).toHaveBeenLastCalledWith("findNotes", { query: "did:2 OR did:3" });
  expect(before).toMatchObject({ noteCount: 2, subdeckCount: 1 });
  expect(after.signature).not.toEqual(before.signature);
});
