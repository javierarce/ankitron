import { expect, it } from "vitest";
import { deckQuery } from "../deck";
import { addDemoNote } from "./fixtures";
import { mockAnki } from "./mock-anki";

it("decodes escaped paths in scoped forecast queries", async () => {
  const name = 'A_B::C"Q*';
  for (let i = 0; i < 50; i++) addDemoNote(name, String(i), "answer", "new", []);
  const ids = await mockAnki("findCards", { query: deckQuery(name) + " prop:due<=0" });
  expect(ids).not.toEqual([]);
});
