// Anki deck I/O — the typed calls behind creating, deleting, and inspecting
// decks. Pure deck-name logic (the "::" hierarchy math and the rename/move
// emulation) lives in ./deck, which takes the transport as a parameter so it
// can run against the demo mock in tests; this module binds everything to the
// real transport and is what pages and components import.

import { ankiFetch } from "./anki-fetch";
import { isCardInDeck, renameDeck as renameDeckVia, type DeckRename } from "./deck";
import type { DeckStats } from "./types";

/** Every deck name in the collection (full "::" paths), in Anki's order. */
export async function fetchDeckNames(): Promise<string[]> {
  return ankiFetch<string[]>("deckNames");
}

/**
 * Create a deck (and any missing "::" ancestors); returns its deck id. Anki
 * dedupes by lowercased name, so creating an existing deck is a harmless
 * no-op that returns the existing deck.
 */
export async function createDeck(name: string): Promise<number> {
  return ankiFetch<number>("createDeck", { deck: name });
}

/** Capture the actual destructive target independently of cached list counts. */
export async function inspectDeckDeletion(name: string) {
  const names = await ankiFetch<Record<string, number>>("deckNamesAndIds");
  const decks = Object.entries(names)
    .filter(([path]) => isCardInDeck(path, name))
    .sort(([a], [b]) => a.localeCompare(b));
  if (!Object.hasOwn(names, name) || decks.some(([, id]) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error("Could not verify the deck.");
  }
  // Anki interprets even quoted "filtered" and "current" as operators.
  // did: is exact, so explicitly include every descendant. Bound query
  // depth on large trees and count notes with cards in several decks once.
  const ids = new Set<number>();
  for (let i = 0; i < decks.length; i += 100) {
    const query = decks.slice(i, i + 100).map(([, id]) => `did:${id}`).join(" OR ");
    const batch = await ankiFetch<number[]>("findNotes", { query });
    if (!Array.isArray(batch) || !batch.every((id) => Number.isSafeInteger(id) && id > 0)) {
      throw new Error("Could not verify the deck contents.");
    }
    for (const id of batch) ids.add(id);
  }
  const notes = [...ids];
  return {
    noteCount: notes.length,
    subdeckCount: decks.length - 1,
    signature: JSON.stringify([decks, notes.sort((a, b) => a - b)]),
  };
}

/**
 * Permanently delete decks and their subtrees. Since Anki 2.1.28 deleteDecks
 * always removes the contained cards too — `cardsToo: true` is AnkiConnect's
 * required acknowledgement of that, so the type demands it rather than
 * letting a caller believe a cards-preserving delete exists.
 */
export async function deleteDecks(
  names: string[],
  options: { cardsToo: true },
): Promise<void> {
  await ankiFetch("deleteDecks", { decks: names, cardsToo: options.cardsToo });
}

/**
 * Raw getDeckStats for `decks`, keyed by deck id with leaf-only names (see
 * DeckStats). Due counts include subdecks, total_in_deck counts direct cards.
 * Most callers want the friendlier
 * fetchDueCount/fetchAllDueCounts wrappers in ./anki-fetch instead; this is
 * for call sites that aggregate the stats themselves.
 */
export async function fetchDeckStats(
  decks: string[],
): Promise<Record<string, DeckStats>> {
  return ankiFetch<Record<string, DeckStats>>("getDeckStats", { decks });
}

/**
 * Rename or move a deck (and its subdecks), bound to the real transport.
 * Returns the from → to mapping so callers can record redirects and migrate
 * per-deck client state — see ./deck's renameDeck for the emulation details.
 */
export async function renameDeck(
  oldName: string,
  newName: string,
): Promise<DeckRename[]> {
  return renameDeckVia(oldName, newName, ankiFetch);
}
