// Anki note I/O. Notes are the user-facing unit — what the list shows and the
// forms edit; their cards (see ./cards) are the scheduling unit underneath.

import { ankiFetch } from "./anki-fetch";
import { deckScope } from "./deck";
import { findCardIds } from "./cards";
import type { Note } from "./types";

/** Note ids matching an Anki search query. `deck:"X"` matches descendants,
 * so a deck query already spans its subdecks. */
export async function findDeckNoteIds(deckName: string, filter?: string): Promise<number[]> {
  const scope = await deckScope(deckName, ankiFetch);
  const query = filter ? `${scope} (${filter})` : scope;
  return ankiFetch<number[]>("findNotes", { query });
}

/** Full notesInfo rows for `noteIds`. Skips the round trip for an empty list
 * — a common case right after findDeckNoteIds — and just returns []. */
export async function fetchNotes(noteIds: number[]): Promise<Note[]> {
  if (noteIds.length === 0) return [];
  const rows = await ankiFetch<Note[]>("notesInfo", { notes: noteIds });
  // Anki returns {} for an ID deleted between findNotes and notesInfo.
  return rows.filter((row) => Number.isSafeInteger(row?.noteId) && row.fields);
}

/** The payload addNote sends: where the note goes and what it holds. */
export interface NewNote {
  deckName: string;
  modelName: string;
  fields: Record<string, string>;
  tags: string[];
}

/** Create a note (its cards land in `deckName`); returns the new note id.
 * Throws on a duplicate — AnkiConnect rejects those rather than adding. */
export async function addNote(note: NewNote): Promise<number> {
  return ankiFetch<number>("addNote", { note });
}

/** An updateNote payload: only the parts being written. */
export interface NoteUpdate {
  id: number;
  fields?: Record<string, string>;
  tags?: string[];
}

/**
 * Write a note's fields and/or tags in one call. Tags are replaced wholesale
 * when present — a removeTags-per-tag loop plus addTags would take N+1
 * requests and could fail midway, leaving the note stripped of all its tags.
 */
export async function updateNote(note: NoteUpdate): Promise<void> {
  await ankiFetch("updateNote", { note });
}

/** Permanently delete notes (and all of their cards). */
export async function deleteNotes(noteIds: number[]): Promise<void> {
  await ankiFetch("deleteNotes", { notes: noteIds });
}

/**
 * Add tags to every listed note. addTags only adds a tag a note lacks, so
 * this is a no-op where it doesn't apply — no client-side dedup needed.
 * (AnkiConnect takes tags as one space-separated string, which also means a
 * tag itself can never contain a space.)
 */
export async function addTagsToNotes(
  noteIds: number[],
  tags: string[],
): Promise<void> {
  await ankiFetch("addTags", { notes: noteIds, tags: tags.join(" ") });
}

/** Remove tags from every listed note; a no-op for notes that lack the tag.
 * Same space-separated contract as addTagsToNotes. */
export async function removeTagsFromNotes(
  noteIds: number[],
  tags: string[],
): Promise<void> {
  await ankiFetch("removeTags", { notes: noteIds, tags: tags.join(" ") });
}

/** Every tag defined in the collection, in Anki's order. */
export async function fetchAllTags(): Promise<string[]> {
  return ankiFetch<string[]>("getTags");
}

/**
 * Move every card of `notes` into `targetDeck` — the one Anki-write sequence
 * behind drag-moves, the Move dialog, and the edit form's deck change.
 * View-state concerns (skipping notes already in the target, selection
 * bookkeeping, refreshes) stay with the callers; this throws on failure so
 * each can surface it its own way.
 */
export async function moveNotesToDeck(
  notes: Note[],
  targetDeck: string,
): Promise<void> {
  let cardIds = notes.flatMap((n) => n.cards ?? []);
  if (cardIds.length === 0) {
    cardIds = await findCardIds(notes.map((n) => `nid:${n.noteId}`).join(" OR "));
  }
  if (cardIds.length === 0) {
    throw new Error(
      notes.length === 1
        ? "Could not find the note to move."
        : "Could not find the notes to move.",
    );
  }
  await ankiFetch("changeDeck", { cards: cardIds, deck: targetDeck });
  // changeDeck writes raw SQL; rebuild Anki's scheduler queues so an active
  // reviewer doesn't keep serving the moved card. Kept as a raw call rather
  // than the reloadCollection helper: component tests mock @/lib/anki-fetch
  // with ankiFetch-only factories, and Vitest rejects reads of exports a mock
  // factory doesn't define.
  await ankiFetch("reloadCollection").catch(() => {});
}

// Anki stores NFC text and reuses the spelling of an existing tag. Compare
// tag membership independently of case, ordering and duplicates.
function sameTags(a: string[], b: string[]) {
  const canonical = (tags: string[]) => new Set(
    tags.flatMap((tag) => tag.split(/\s+/)).filter(Boolean)
      .map((tag) => tag.normalize().toLowerCase()),
  );
  const left = canonical(a);
  const right = canonical(b);
  return left.size === right.size && [...left].every((tag) => right.has(tag));
}

function matchesFields(note: Note, expected: [string, string][]) {
  return expected.every(([key, value]) => note.fields[key]?.value.normalize() === value.normalize());
}

async function currentNote(id: number): Promise<Note> {
  const [note] = await fetchNotes([id]);
  if (note?.noteId !== id || !note.fields || !Array.isArray(note.tags) ||
      !Array.isArray(note.cards) || !note.cards.every((card) => Number.isSafeInteger(card) && card > 0)) {
    throw new Error("Couldn’t read this note from Anki. Refresh the deck.");
  }
  return note;
}

const conflict = "This note changed in Anki. Reopen it before saving.";

// Compare only the values being replaced. AnkiConnect updates individual
// fields but replaces tags as a set. It has no atomic compare-and-swap.
export async function saveNoteEdits(
  original: Note,
  values: Record<string, string>,
  tags: string[],
): Promise<Note | undefined> {
  const changes = Object.entries(values).filter(([key, value]) =>
    value !== (original.fields[key]?.value ?? ""));
  const tagsChanged = !sameTags(original.tags, tags);
  if (!changes.length && !tagsChanged) return;
  const live = await currentNote(original.noteId);
  if (live.modelName !== original.modelName ||
      changes.some(([key]) => !live.fields[key] || live.fields[key].value !== original.fields[key]?.value) ||
      (tagsChanged && !sameTags(live.tags, original.tags))) {
    throw new Error(conflict);
  }
  await updateNote({
    id: original.noteId,
    ...(changes.length && { fields: Object.fromEntries(changes) }),
    ...(tagsChanged && { tags }),
  });
  // Cloze edits can create cards. Use Anki's actual IDs and timestamp.
  const saved = await currentNote(original.noteId);
  if (saved.modelName !== original.modelName ||
      !matchesFields(saved, changes) ||
      (tagsChanged && !sameTags(saved.tags, tags))) {
    throw new Error("Couldn’t verify all edits. Check this note in Anki.");
  }
  return saved;
}

async function checkOriginal(original: Note) {
  const live = await currentNote(original.noteId);
  if (live.modelName !== original.modelName || !sameTags(live.tags, original.tags) ||
      live.mod !== original.mod || JSON.stringify(live.cards) !== JSON.stringify(original.cards) ||
      Object.keys(live.fields).length !== Object.keys(original.fields).length ||
      Object.entries(original.fields).some(([key, field]) => live.fields[key]?.value !== field.value)) {
    throw new Error(conflict);
  }
}

export async function replaceNote(original: Note, replacement: NewNote): Promise<Note> {
  await checkOriginal(original);
  const id = await addNote(replacement);
  try {
    if (!Number.isSafeInteger(id) || id <= 0 || id === original.noteId) throw new Error();
    const saved = await currentNote(id);
    if (saved.modelName !== replacement.modelName || !saved.cards?.length ||
        !sameTags(saved.tags, replacement.tags) ||
        !matchesFields(saved, Object.entries(replacement.fields))) {
      throw new Error();
    }
    const decks = await ankiFetch<Record<string, number[]>>("getDecks", { cards: saved.cards });
    if (!saved.cards.every((card) => decks[replacement.deckName]?.includes(card))) throw new Error();
    await checkOriginal(original);
    await deleteNotes([original.noteId]);
    return saved;
  } catch {
    throw new Error("Conversion incomplete. A replacement may exist alongside the original. Check both notes in Anki before retrying.");
  }
}
