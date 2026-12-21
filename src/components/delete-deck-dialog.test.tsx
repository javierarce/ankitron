// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { deleteDecks, inspectDeckDeletion } from "@/lib/decks";
import { DeleteDeckDialog } from "./delete-deck-dialog";

vi.mock("@/lib/decks", () => ({
  inspectDeckDeletion: vi.fn(),
  deleteDecks: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const initial = { noteCount: 1, subdeckCount: 0, signature: "A" };

it("requires fresh counts and a new confirmation when the target changes", async () => {
  vi.mocked(inspectDeckDeletion)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(initial)
    .mockResolvedValue({ ...initial, signature: "B" });
  vi.mocked(deleteDecks).mockRejectedValueOnce(new Error("timeout"));
  const onDeleted = vi.fn();
  render(<DeleteDeckDialog deckName="D" onCancel={vi.fn()} onDeleted={onDeleted} />);
  const button = screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(await screen.findByText("Retry"));
  await screen.findByText(/removes 1 note/);
  fireEvent.click(button);
  await screen.findByText(/deck changed/);
  expect(deleteDecks).not.toHaveBeenCalled();
  fireEvent.click(button);
  await screen.findByText(/confirm deletion/);
  expect(onDeleted).not.toHaveBeenCalled();
  expect(button.disabled).toBe(true);
  fireEvent.click(screen.getByText("Retry"));
  await screen.findByText(/removes 1 note/);
  expect(deleteDecks).toHaveBeenCalledTimes(1);
});

it("disables removing notes from an actually empty Default deck", async () => {
  vi.mocked(inspectDeckDeletion).mockResolvedValue({ ...initial, noteCount: 0 });
  render(<DeleteDeckDialog deckName="Default" onCancel={vi.fn()} onDeleted={vi.fn()} />);
  await screen.findByText(/no notes to remove/);
  expect((screen.getByText("Remove Notes") as HTMLButtonElement).disabled).toBe(true);
});
