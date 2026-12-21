import { collectionRevision } from "./anki-fetch";
import { ownsReviewer } from "./anki-launch";
import { fetchCardsInfo } from "./cards";
import { fetchReviewsOfCards } from "./note-stats";
import { answerCard, requireCurrentCard, undoReview } from "./review";
import { clearStatsCache } from "./stats/cache";
import type { CurrentCard, Ease } from "./types";

/** The session cannot safely account for this grade or resubmit it. */
export class UnconfirmedGradeError extends Error {}

export interface ReviewReceipt {
  card: CurrentCard;
  flag: number;
  previous: number;
  reviewId: number;
  revision: number;
}

async function latest(cardId: number) {
  const rows = (await fetchReviewsOfCards([cardId]))[cardId];
  if (!Array.isArray(rows)) throw new Error("Missing card history.");
  let last = { id: 0, ease: 0 };
  for (const row of rows) {
    if (!Number.isSafeInteger(row.id) || row.id <= 0) throw new Error("Invalid review ID.");
    if (row.id > last.id) last = row;
  }
  return last;
}

// Reviewer writes can finish asynchronously. Only repeat the history read.
async function waitForChange(cardId: number, previous: number) {
  for (const delay of [0, 60, 120, 240, 480, 600]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const row = await latest(cardId).catch(() => null);
    if (row && row.id !== previous) return row;
  }
  return null;
}

/** One grade attempt. Never resend a write whose response went missing. */
export async function gradeCard(
  card: CurrentCard,
  ease: Ease,
  flag = 0,
): Promise<ReviewReceipt | null> {
  const { cardId } = card;
  const [before] = await Promise.all([
    latest(cardId).catch(() => null),
    requireCurrentCard(card),
  ]);
  const revision = collectionRevision();
  const accepted = await answerCard(ease).catch(() => null);
  if (accepted === false) throw new Error("Anki declined this grade.");

  // An accepted grade can stand on its own when history isn't available,
  // but must never authorize an unverifiable global undo.
  const row = before && await waitForChange(cardId, before.id);
  if (!before || !row || row.id <= before.id || row.ease !== ease) {
    if (accepted !== true) {
      throw new UnconfirmedGradeError("Couldn’t verify whether Anki saved this grade. Check the card’s history before continuing.");
    }
    return null;
  }
  if (accepted !== true) clearStatsCache();
  if (revision === null || collectionRevision() !== revision + 1) return null;
  return { card, flag, previous: before.id, reviewId: row.id, revision: revision + 1 };
}

/** Consume this receipt once. The caller also checks which card Anki restores. */
export async function undoGrade(
  receipt: ReviewReceipt,
  current: CurrentCard,
  currentFlag = 0,
): Promise<void> {
  if (collectionRevision() !== receipt.revision || !(await ownsReviewer())) {
    throw new Error("Undo requires an unchanged review in Ankitron’s own Anki window.");
  }
  // An external edit can leave the reviewer's cached card untouched.
  // Check the collection's copies of both the graded and displayed cards.
  const { cardId } = receipt.card;
  const [last, cards] = await Promise.all([
    latest(cardId),
    fetchCardsInfo([...new Set([cardId, current.cardId])]),
    requireCurrentCard(current),
  ]);
  function unchanged(expected: CurrentCard, flag: number) {
    const live = cards.find((card) => card.cardId === expected.cardId);
    return live?.deckName === expected.deckName && live.queue !== -1 &&
      live.flags != null && (live.flags & 7) === flag &&
      JSON.stringify(live.fields) === JSON.stringify(expected.fields);
  }
  if (last.id !== receipt.reviewId || collectionRevision() !== receipt.revision ||
      !unchanged(receipt.card, receipt.flag) || !unchanged(current, currentFlag)) {
    throw new Error("The review changed. Undo was cancelled.");
  }
  // Even a true response means only that the window was asked to undo.
  await undoReview().catch(() => {});
  clearStatsCache();
  const restored = await waitForChange(cardId, receipt.reviewId);
  if (restored?.id !== receipt.previous) {
    throw new UnconfirmedGradeError("Anki didn’t confirm removal of the last grade. Check the card’s history before starting another session.");
  }
}
