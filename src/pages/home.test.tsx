// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fetchAllDueCounts, isCollectionEmpty } from "@/lib/anki-fetch";
import { HomePage } from "./home";

vi.mock("@/lib/decks", () => ({ fetchDeckNames: async () => ["Default"] }));
vi.mock("@/lib/anki-fetch", () => ({
  fetchAllDueCounts: vi.fn(),
  isCollectionEmpty: vi.fn(),
}));
vi.mock("@/lib/stats/today", () => ({ fetchTodayStudyStats: async () => null }));
vi.mock("@/components/deck-list", () => ({ DeckList: () => <div>Study list</div> }));
vi.mock("@/components/empty-collection", () => ({ EmptyCollection: () => <div>Welcome</div> }));
afterEach(cleanup);

it("distinguishes unavailable counts, caught up and a newly emptied collection", async () => {
  vi.mocked(fetchAllDueCounts)
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue({ Default: { new: 0, learn: 0, review: 0 } });
  vi.mocked(isCollectionEmpty).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const view = render(<HomePage />);
  fireEvent.click(await screen.findByText("Retry"));
  expect(await screen.findByText("Study list")).toBeTruthy();
  view.unmount();
  render(<HomePage />);
  expect(await screen.findByText("Welcome")).toBeTruthy();
});
