// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SyncProvider } from "@/components/sync-provider";
import { useSync } from "@/lib/sync-context";
import { StudyRoute } from "./study";

const { ankiFetch, syncCollection } = vi.hoisted(() => ({
  ankiFetch: vi.fn(),
  syncCollection: vi.fn(),
}));
vi.mock("@/lib/anki-fetch", () => ({
  ankiFetch, syncCollection,
  ankiMulti: async () => [],
  fetchAllDueCounts: async () => ({}),
}));

function SyncCount() {
  return <span data-testid="sync-count">{useSync().syncedAt}</span>;
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function openSession() {
  let served = false;
  ankiFetch.mockImplementation(async (action: string) => {
    switch (action) {
      case "guiCurrentCard":
        if (served) return null;
        served = true;
        return { cardId: 7, question: "Capital?", answer: "Paris", deckName: "D", fields: {} };
      case "guiDeckReview":
      case "guiStartCardTimer":
      case "guiShowAnswer":
      case "guiAnswerCard":
        return true;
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
