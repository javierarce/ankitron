// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SyncProvider } from "@/components/sync-provider";
import { useSync } from "@/lib/sync-context";
import { StudyRoute } from "./study";

const { ankiFetch, ankiMulti, syncCollection, collectionRevision } = vi.hoisted(() => ({
  collectionRevision: vi.fn(),
  ankiMulti: vi.fn(async () => [] as unknown[]),
  ankiFetch: vi.fn(),
  syncCollection: vi.fn(),
}));
vi.mock("@/lib/anki-fetch", () => ({
  ankiFetch, syncCollection,
  collectionRevision,
  ankiMulti,
  fetchAllDueCounts: async () => ({}),
}));

vi.mock("@/lib/anki-launch", () => ({ ownsReviewer: async () => true }));
vi.mock("@/components/card-form", () => ({
  CardForm: ({ onSaved }: { onSaved: (note: object) => void }) => (
    <button onClick={() => onSaved({ noteId: 1 })}>Save edit</button>
  ),
}));

function SyncCount() {
  return <span data-testid="sync-count">{useSync().syncedAt}</span>;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function openSession(failure?: string) {
  let graded = false;
  let undone = false;
  let editing = false;
  const first = { cardId: 7, note: 1, question: "Capital?", answer: "Paris", deckName: "D", fields: {}, flags: 0 };
  const second = { ...first, cardId: 8, note: 2, question: "Next card" };
  collectionRevision.mockImplementation(() => graded ? 1 : 0);
  let revealed = false;
  ankiFetch.mockImplementation(async (action: string) => {
    switch (action) {
      case "cardsInfo":
        return editing ? [] : [first, second];
      case "notesInfo":
        editing = failure !== "second-flag";
        return [{ noteId: 1, cards: [7] }];
      case "guiUndo":
        undone = true;
        graded = false;
        return true;
      case "guiCurrentCard":
        if (editing || (graded && failure?.startsWith("undo")) ||
            (undone && failure === "undo-mismatch")) return second;
        if (graded) throw new Error("Gui review is not currently active.");
        return revealed && failure === "changed" ? second : first;
      case "guiReviewActive":
        return !graded;
      case "getReviewsOfCards":
        if (undone && failure === "undo-unknown") return { 7: [{ id: 101, ease: 1 }] };
        return { 7: graded ? [{ id: 100, ease: 1 }] : [] };
      case "guiDeckReview":
      case "guiStartCardTimer":
        return failure !== action;
      case "guiShowAnswer":
        revealed = failure !== action;
        return revealed;
      case "guiAnswerCard":
        graded = failure !== action;
        return graded;
      case "getDeckStats":
        return {};
      default:
        return [];
    }
  });
  render(
    <MemoryRouter initialEntries={["/decks/D/study"]}>
      <SyncProvider>
        <SyncCount />
        <Routes>
          <Route path="/decks/:deckName/study" element={<StudyRoute />} />
        </Routes>
      </SyncProvider>
    </MemoryRouter>,
  );
}

it("requires a fresh grade key and offers one retry after a delayed sync failure", async () => {
  let fail!: (reason: Error) => void;
  syncCollection.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce(undefined);
  openSession();
  await screen.findByText("Capital?");
  fireEvent.keyDown(document.body, { key: " " });
  await screen.findByText("Pass");
  fireEvent.keyDown(document.body, { key: " ", repeat: true });
  fireEvent.keyDown(document.body, { key: "1" });
  await waitFor(() => expect(syncCollection).toHaveBeenCalledTimes(1));
  expect(ankiFetch.mock.calls.filter(([action]) => action === "guiAnswerCard"))
    .toEqual([["guiAnswerCard", { ease: 1 }]]);
  await act(async () => fail(new Error("offline")));
  expect(screen.getByText(/check your internet connection/i)).toBeTruthy();
  fireEvent.click(screen.getByText("Retry sync"));
  await waitFor(() => expect(screen.getByTestId("sync-count").textContent).toBe("1"));
  expect(syncCollection).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Retry sync")).toBeNull();
});

it.each(["guiDeckReview", "guiStartCardTimer", "guiShowAnswer", "guiAnswerCard", "changed"])(
  "stops without claiming completion when the reviewer fails (%s)", async (failure) => {
    openSession(failure);
    if (!["guiDeckReview", "guiStartCardTimer"].includes(failure)) {
      await screen.findByText("Capital?");
      fireEvent.keyDown(document.body, { key: " " });
      if (failure !== "guiShowAnswer") {
        await screen.findByText("Pass");
        fireEvent.keyDown(document.body, { key: "1" });
      }
    }
    expect(await screen.findByText("Reload queue")).toBeTruthy();
    expect(screen.queryByText("Session complete!")).toBeNull();
    expect(screen.queryByText("Pass")).toBeNull();
    expect(syncCollection).not.toHaveBeenCalled();
    const actions = ankiFetch.mock.calls.map(([action]) => action);
    expect(actions.filter((action) => action === "guiAnswerCard"))
      .toHaveLength(failure === "guiAnswerCard" ? 1 : 0);
    if (failure === "guiDeckReview") expect(actions).not.toContain("getDeckStats");
  },
);

it.each(["undo", "undo-mismatch", "undo-unknown"])("checks the restored card before revealing (%s)", async (mode) => {
  openSession(mode);
  await screen.findByText("Capital?");
  fireEvent.keyDown(document.body, { key: " " });
  await screen.findByText("Pass");
  fireEvent.keyDown(document.body, { key: "1" });
  await screen.findByText("Next card");
  fireEvent.keyDown(document.body, { key: "z", metaKey: true });
  fireEvent.keyDown(document.body, { key: "z", metaKey: true });
  if (mode === "undo") {
    expect(await screen.findByText("Pass")).toBeTruthy();
    expect(screen.getByText("Capital?")).toBeTruthy();
  } else if (mode === "undo-unknown") {
    expect(await screen.findByText(/didn’t confirm removal/)).toBeTruthy();
    expect(screen.queryByText("Reload queue")).toBeNull();
    expect(screen.queryByText("Next card")).toBeNull();
    expect(syncCollection).not.toHaveBeenCalled();
  } else {
    expect(await screen.findByText(/didn’t restore the expected card/)).toBeTruthy();
    expect(screen.queryByText("Pass")).toBeNull();
  }
  const actions = ankiFetch.mock.calls.map(([action]) => action);
  expect(actions.filter((a) => a === "guiUndo")).toHaveLength(1);
  expect(actions.filter((a) => a === "guiShowAnswer")).toHaveLength(mode === "undo" ? 2 : 1);
});

it("keeps the replacement card face down after editing a revealed note", async () => {
  openSession();
  await screen.findByText("Capital?");
  fireEvent.keyDown(document.body, { key: " " });
  await screen.findByText("Pass");
  fireEvent.keyDown(document.body, { key: "e" });
  fireEvent.click(await screen.findByText("Save edit"));
  await screen.findByText("Next card");
  expect(screen.queryByText("Pass")).toBeNull();
  expect(ankiFetch.mock.calls.filter(([action]) => action === "guiShowAnswer")).toHaveLength(1);
});

it("reasserts the first successful flag when a later flag write fails", async () => {
  openSession("second-flag");
  await screen.findByText("Capital?");
  ankiMulti.mockResolvedValueOnce([{ ok: true, value: [true] }])
    .mockResolvedValueOnce([{ ok: true, value: [[false, "failed"]] }])
    .mockResolvedValueOnce([{ ok: true, value: [7] }])
    .mockResolvedValueOnce([{ ok: true, value: [true] }]);
  for (const key of ["1", "2"]) {
    await act(async () => { fireEvent.keyDown(document.body, { key, metaKey: true }); });
  }
  fireEvent.keyDown(document.body, { key: " " });
  await screen.findByText("Pass");
  fireEvent.keyDown(document.body, { key: "1" });
  await waitFor(() => expect(ankiMulti).toHaveBeenCalledTimes(4));
  expect(ankiMulti).toHaveBeenLastCalledWith([{
    action: "setSpecificValueOfCard", params: { card: 7, keys: ["flags"], newValues: [1] },
  }]);
});
