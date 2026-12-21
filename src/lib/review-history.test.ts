import { deferred } from "@/test/deferred";
import { afterEach, expect, it, vi } from "vitest";
import { ankiFetch, ankiMulti } from "./anki-fetch";
import { ownsReviewer } from "./anki-launch";
import { gradeCard, undoGrade } from "./review-history";
import { createReviewSession, nextCard } from "./review-session";

vi.mock("./anki-launch", () => ({ ownsReviewer: vi.fn(async () => true) }));

const card = { cardId: 7, deckName: "D", question: "Q", answer: "A", fields: {} };

function reviewer() {
  const calls: string[] = [];
  const state = {
    current: card,
    saved: { ...card, flags: 0 },
    rows: [{ id: 100, ease: 1 }],
    drop: false,
    record: true,
    undo: true,
    error: false,
    stalled: null as Promise<void> | null,
    failAfterUndo: false,
  };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body));
    calls.push(action);
    let result: unknown = true;
    if (action === "guiCurrentCard") result = state.current;
    if (action === "cardsInfo") result = [state.saved];
    if (action === "getReviewsOfCards") {
      if (state.failAfterUndo && calls.includes("guiUndo")) throw new Error("offline");
      if (calls.includes("guiAnswerCard") && state.stalled) await state.stalled;
      result = { 7: state.rows };
    }
    if (action === "guiAnswerCard") {
      if (state.record) state.rows.push({ id: 200, ease: 3 });
      if (state.drop) throw new Error("response lost");
    }
    if (action === "guiUndo" && state.undo) state.rows.pop();
    if (action === "multi") result = [{ result: null, error: null }];
    if (state.error) throw new Error("offline");
    return Response.json({ result, error: null });
  });
  return { calls, state };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("recognizes a lost response by the new row and undoes only the latest occurrence", async () => {
  const { calls, state } = reviewer();
  state.drop = true;
  const receipt = await gradeCard(card, 3);
  expect(receipt).toMatchObject({ previous: 100, reviewId: 200 });
  await undoGrade(receipt!, card);
  expect(state.rows).toEqual([{ id: 100, ease: 1 }]);
  expect(calls.filter((a) => a === "guiAnswerCard")).toHaveLength(1);
  await expect(undoGrade(receipt!, card)).rejects.toThrow();
  expect(calls.filter((a) => a === "guiUndo")).toHaveLength(1);
});

it("does not repeat an ambiguous grade when the history never changes", async () => {
  vi.useFakeTimers();
  const { calls, state } = reviewer();
  state.record = false;
  state.drop = true;
  const check = expect(gradeCard(card, 3)).rejects.toThrow(/verify whether/);
  await vi.runAllTimersAsync();
  await check;
  expect(calls.filter((a) => a === "guiAnswerCard")).toHaveLength(1);
});

it.each(["addNote", "updateNote", "setSpecificValueOfCard", "suspend", "sync", "multi"])(
  "blocks undo after %s", async (action) => {
    const { calls } = reviewer();
    const receipt = await gradeCard(card, 3);
    if (action === "multi") await ankiMulti([{ action: "addTags" }]);
    else await ankiFetch(action);
    await expect(undoGrade(receipt!, card)).rejects.toThrow();
    expect(calls).not.toContain("guiUndo");
  },
);

it("prevents undo during a write and after a lost write response", async () => {
  const { calls, state } = reviewer();
  const receipt = await gradeCard(card, 3);
  state.error = true;
  const pending = ankiFetch("updateNoteFields").catch(() => {});
  await expect(undoGrade(receipt!, card)).rejects.toThrow();
  await pending;
  state.error = false;
  await expect(undoGrade(receipt!, card)).rejects.toThrow();
  expect(calls).not.toContain("guiUndo");
});

it.each(["shared reviewer", "different card", "newer review", "changed flag", "changed fields"])(
  "cancels undo before the global write for a %s", async (change) => {
    const { calls, state } = reviewer();
    const receipt = await gradeCard(card, 3);
    if (change === "shared reviewer") vi.mocked(ownsReviewer).mockResolvedValueOnce(false);
    if (change === "different card") state.current = { ...card, cardId: 8 };
    if (change === "changed flag") state.saved.flags = 2;
    if (change === "changed fields") state.saved.fields = { Front: { value: "edited", order: 0 } };
    if (change === "newer review") state.rows.push({ id: 300, ease: 1 });
    await expect(undoGrade(receipt!, card)).rejects.toThrow();
    expect(calls).not.toContain("guiUndo");
  },
);

it.each([true, false])("verifies asynchronous undo by history (removed: %s)", async (removed) => {
  vi.useFakeTimers();
  const { calls, state } = reviewer();
  const receipt = await gradeCard(card, 3);
  state.undo = false;
  const result = undoGrade(receipt!, card);
  const check = removed
    ? expect(result).resolves.toBeUndefined()
    : expect(result).rejects.toThrow(/removal/);
  if (removed) setTimeout(() => state.rows.pop(), 500);
  await vi.runAllTimersAsync();
  await check;
  expect(calls.filter((a) => a === "guiUndo")).toHaveLength(1);
});

it("reports a foreign card still served after the single queue rebuild", async () => {
  const { calls, state } = reviewer();
  state.current = { ...card, deckName: "Different" };
  expect(await nextCard(createReviewSession(["D"]))).toMatchObject({ kind: "error" });
  expect(calls.filter((a) => a === "guiCurrentCard")).toHaveLength(2);
});

it("bounds verification of a lost grade even while the history read is stuck", async () => {
  vi.useFakeTimers();
  const { calls, state } = reviewer();
  const gate = deferred<void>();
  state.drop = true;
  state.stalled = gate.promise;
  const check = expect(gradeCard(card, 3)).rejects.toThrow(/verify whether/);
  await vi.advanceTimersByTimeAsync(4_000);
  await check;
  gate.resolve();
  await vi.runAllTimersAsync();
  expect(calls.filter((action) => action === "getReviewsOfCards")).toHaveLength(2);
  expect(calls.filter((action) => action === "guiAnswerCard")).toHaveLength(1);
});

it("stops polling when the first history read after undo fails", async () => {
  const { calls, state } = reviewer();
  const receipt = await gradeCard(card, 3);
  state.failAfterUndo = true;
  await expect(undoGrade(receipt!, card)).rejects.toThrow(/confirm removal/);
  expect(calls.slice(calls.indexOf("guiUndo"))).toEqual(["guiUndo", "getReviewsOfCards"]);
});
