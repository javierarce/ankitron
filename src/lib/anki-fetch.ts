import { deckScope } from "./deck";
import { clearStatsCache } from "./stats/cache";
import { FULL_SYNC_MESSAGE } from "./sync-error";
import { AnkiResponse, DeckStats, DueCounts } from "./types";

/** True when running inside Tauri's webview. */
const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Actions that change what the Stats page reports: revlog rows (grading,
 * undo, deletion), a card's deck attribution (RevlogEntry.deck is the card's
 * CURRENT deck), or the due schedule the forecast queries. Any of these
 * succeeding drops the Stats caches (see stats/cache.ts).
 *
 * Invalidation lives here — the one chokepoint every write passes through —
 * rather than sprinkled over call sites, because the sprinkled version was
 * incomplete the day it was written: grading cleared the cache, deleting a
 * note did not. A new mutating action added to this file should be checked
 * against this set, which is still one place instead of N.
 */
const STATS_MUTATING = new Set([
  "guiAnswerCard",
  "guiUndo",
  "deleteNotes",
  "deleteDecks",
  "changeDeck",
  "suspend",
  "unsuspend",
  "importPackage",
  // Writes a manual revlog row (AnkiConnect passes log: true) and moves the
  // card back into the new queue, so both the revlog and the forecast shift.
  "forgetCards",
]);

// Undo is global. Count attempted writes from enqueue time, including failed
// requests (an unanswered write may have landed) and writes inside multi.
const COLLECTION_WRITES = new Set([
  ...STATS_MUTATING, "sync", "reloadCollection", "setSpecificValueOfCard",
  "addNote", "updateNote", "updateNoteFields", "addTags", "removeTags",
  "createDeck", "saveDeckConfig", "setDeckConfigId", "createModel",
  "updateModelTemplates", "storeMediaFile",
]);
let writeRevision = 0;
let pendingWrites = 0;

/** No stable revision exists during a write. */
export function collectionRevision(): number | null {
  return pendingWrites ? null : writeRevision;
}

// AnkiConnect accepts one socket per event-loop tick and defaults to a
// backlog of five. Bursts (deck counts, flags, images) can otherwise reset
// the next connection. Queue before sending, since retrying a write is unsafe.
const MAX_IN_FLIGHT = 3;
const MAX_WAITING = 256;
let inFlight = 0;
let backgroundActive = 0;
const foreground: Array<() => void> = [];
const background: Array<() => void> = [];

// Reserve one slot for navigation/review even during a flood of media reads.
// Only reads can be cancelled. A dispatched write may already have landed.
function acquire(lowPriority: boolean, signal?: AbortSignal): void | Promise<void> {
  signal?.throwIfAborted();
  const reserve = () => {
    inFlight++;
    if (lowPriority) backgroundActive++;
  };
  if (inFlight < MAX_IN_FLIGHT && (!lowPriority || backgroundActive < MAX_IN_FLIGHT - 1)) {
    return reserve();
  }
  const queue = lowPriority ? background : foreground;
  if (queue.length >= MAX_WAITING) throw new Error("Anki is busy. Please try again.");
  return new Promise<void>((resolve, reject) => {
    const start = () => {
      signal?.removeEventListener("abort", cancel);
      reserve();
      resolve();
    };
    function cancel() {
      queue.splice(queue.indexOf(start), 1);
      reject(signal?.reason);
    }
    queue.push(start);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

function release(lowPriority: boolean) {
  inFlight--;
  if (lowPriority) backgroundActive--;
  const next = foreground.shift() ??
    (backgroundActive < MAX_IN_FLIGHT - 1 ? background.shift() : undefined);
  next?.();
}

export async function ankiFetch<T = unknown>(
  action: string,
  params?: Record<string, unknown>,
  options?: { background?: boolean; signal?: AbortSignal },
): Promise<T> {
  const write = COLLECTION_WRITES.has(action) ||
    (action === "multi" && Array.isArray(params?.actions) &&
      params.actions.some((item) => COLLECTION_WRITES.has(item.action)));
  if (write) {
    writeRevision++;
    pendingWrites++;
  }
  const lowPriority = !write && (options?.background ??
    (action === "retrieveMediaFile" || action === "getMediaFilesNames"));
  const signal = write ? undefined : options?.signal;
  let acquired = false;
  try {
    const waiting = acquire(lowPriority, signal);
    if (waiting) await waiting;
    acquired = true;
    signal?.throwIfAborted();
    const result = await ankiTransport<T>(action, params);
    // Only successful mutations invalidate the Stats cache.
    if (STATS_MUTATING.has(action)) clearStatsCache();
    return result;
  } finally {
    if (write) pendingWrites--;
    if (acquired) release(lowPriority);
  }
}

async function ankiTransport<T>(
  action: string,
  params?: Record<string, unknown>
): Promise<T> {
  const body = { action, version: 6, params };

  // Marketing demo build (VITE_DEMO=1): route every call to an in-memory Anki
  // simulator so the real UI runs in a plain browser with no Anki/AnkiConnect.
  // The dynamic import keeps the mock and its fixtures out of the shipped app —
  // in a normal build VITE_DEMO is statically false and this branch is dropped.
  if (import.meta.env.VITE_DEMO) {
    const { mockAnki } = await import("./demo/mock-anki");
    return mockAnki(action, params) as Promise<T>;
  }

  if (isTauri) {
    // Use Tauri's invoke to bypass CORS — the Rust backend proxies to AnkiConnect.
    const { invoke } = await import("@tauri-apps/api/core");
    const data = (await invoke("anki_request", { body })) as AnkiResponse<T>;

    if (data.error) {
      throw new Error(data.error);
    }
    return data.result;
  }

  // Browser dev: use the Vite proxy at /api/anki
  const slow = ["sync", "importPackage", "exportPackage"].includes(action);
  const response = await fetch("/api/anki", {
    signal: AbortSignal.timeout(slow ? 180_000 : 30_000),
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) throw new Error(`AnkiConnect returned HTTP ${response.status}.`);
  const data: AnkiResponse<T> = await response.json();

  if (data.error) {
    throw new Error(data.error);
  }

  return data.result;
}

/** One sub-action's outcome from `ankiMulti`. */
export type MultiOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/**
 * Run many actions in a single request.
 *
 * AnkiConnect serialises every request on Anki's main thread, so a fan-out of N
 * calls costs N round trips and visibly stalls a page — batching 30 due-date
 * searches this way took them from ~770ms to ~50ms against a live collection.
 *
 * The envelope is the catch, and it's worth stating plainly because it's easy
 * to get wrong: `multi` wraps EACH sub-result in its own `{result, error}`,
 * exactly like a top-level response, and it does NOT reject when a sub-action
 * fails — the failure is reported in-band. Consuming the array as bare results
 * silently misreads every entry. This helper unwraps that once, so callers deal
 * in a tagged outcome instead.
 */
export async function ankiMulti<T>(
  actions: Array<{ action: string; params?: Record<string, unknown> }>,
): Promise<MultiOutcome<T>[]> {
  if (actions.length === 0) return [];

  const results = await ankiFetch<unknown[]>("multi", {
    actions: actions.map((a) => ({ ...a, version: 6 })),
  });

  // ankiFetch's invalidation only sees the outer "multi" verb, so mutating
  // SUB-actions have to be caught here or a future batched write would leave
  // the Stats cache stale — the same trap the demo mock's persistence check
  // has with its own MUTATING set.
  if (actions.some((a) => STATS_MUTATING.has(a.action))) clearStatsCache();

  return actions.map((_, i) => {
    const item = results[i];
    if (item && typeof item === "object" && "result" in item) {
      const envelope = item as { result: unknown; error?: unknown };
      if (envelope.error == null) return { ok: true, value: envelope.result as T };
      return { ok: false, error: String(envelope.error) };
    }
    return { ok: false, error: "Malformed response from Anki." };
  });
}

/**
 * AnkiConnect's `sync` action runs the collection sync itself and only accepts
 * an incremental result — ChangesRequired NO_CHANGES (0) or NORMAL_SYNC (1). If
 * AnkiWeb instead demands a one-way full sync (FULL_SYNC 2, FULL_DOWNLOAD 3,
 * FULL_UPLOAD 4 — after a schema bump, or when the two sides have diverged) it
 * gives up with "Sync status N not one of [0, 1]", because picking upload vs
 * download is a destructive choice the headless API can't make. Match that
 * message so we can replace it with FULL_SYNC_MESSAGE, which lives with the
 * rest of the sync copy in lib/sync-error.ts.
 */
const FULL_SYNC_ERROR = /Sync status \d+ not one of/i;

/**
 * Trigger a sync with AnkiWeb. Throws on failure (no AnkiWeb account
 * configured, network down); callers own how visibly to surface that — the
 * launch sync shows a corner pill, the Settings button shows inline text. A
 * "full sync required" refusal is rethrown with an actionable message, since
 * the raw AnkiConnect wording ("Sync status 2 not one of [0, 1]") is opaque.
 */
export async function syncCollection(): Promise<void> {
  try {
    await ankiFetch("sync");
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (FULL_SYNC_ERROR.test(message)) {
      throw new Error(FULL_SYNC_MESSAGE, { cause: e });
    }
    throw e;
  }
}

/**
 * Ask Anki to reload the collection, rebuilding its scheduler queues. Needed
 * after writes that bypass the scheduler with raw SQL (changeDeck) so an
 * active reviewer doesn't keep serving a moved card. Best-effort: failures
 * are swallowed, since the queues catch up on the next natural rebuild.
 */
export async function reloadCollection(): Promise<void> {
  await ankiFetch("reloadCollection").catch(() => {});
}

function readDueCounts(stats: DeckStats | undefined): DueCounts {
  if (!stats || ![stats.new_count, stats.learn_count, stats.review_count]
    .every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Missing or invalid due counts from Anki.");
  }
  return { new: stats.new_count, learn: stats.learn_count, review: stats.review_count };
}

export async function fetchDueCount(deckName: string): Promise<DueCounts> {
  const stats = await ankiFetch<Record<string, DeckStats>>("getDeckStats", {
    decks: [deckName],
  });
  return readDueCounts(Object.values(stats)[0]);
}

/**
 * Number of notes in each deck, including its subdecks (Anki's `deck:` search
 * matches descendants). We count notes — not cards — so this matches the
 * deck-detail page, which lists one row per note: the count on the deck list
 * agrees with what you see after opening the deck. (Cards are reserved for
 * scheduling/study, where the unit genuinely is the card.) There's no bulk
 * per-deck note count, so this is one `findNotes` per deck; the Decks page
 * fetches it off its critical path (see decks.tsx) to stay instant.
 */
export async function fetchAllNoteCounts(
  deckNames: string[],
  signal?: AbortSignal,
): Promise<Record<string, number>> {
  // Leave one transport slot for interactive requests. Pull the next deck
  // only when a count finishes so navigation can stop the remaining work.
  const counts: Record<string, number> = Object.create(null);
  const decks = deckNames.values();
  async function countDecks() {
    for (const deck of decks) {
      signal?.throwIfAborted();
      try {
        counts[deck] = await fetchNoteCount(deck, { background: true, signal });
      } catch {
        // Leave just this deck unknown. A failed read cannot establish zero.
      }
    }
  }
  await Promise.all(Array.from({ length: MAX_IN_FLIGHT - 1 }, countDecks));
  return counts;
}

/** Reject unavailable counts so callers can distinguish an empty deck. */
export async function fetchNoteCount(deckName: string, options?: { background: boolean; signal?: AbortSignal }): Promise<number> {
  const scope = deckScope(deckName, ankiFetch);
  const query = typeof scope === "string" ? scope : await scope;
  const ids = await ankiFetch<number[]>("findNotes", { query }, options);
  if (!Array.isArray(ids)) throw new Error("Could not count notes.");
  return ids.length;
}

export async function isCollectionEmpty(): Promise<boolean> {
  const ids = await ankiFetch<number[]>("findNotes", { query: "deck:*" });
  if (!Array.isArray(ids)) throw new Error("Could not check the collection.");
  return ids.length === 0;
}

/**
 * Resolve the id-keyed scheduler tree against full paths in two requests.
 * Anki may omit its hidden Default deck, which needs one extra check.
 */
export async function fetchAllDueCounts(
  deckNames: string[],
): Promise<Record<string, DueCounts>> {
  if (!deckNames.length) return {};
  const [stats, namesAndIds] = await Promise.all([
    ankiFetch<Record<string, DeckStats>>("getDeckStats", { decks: deckNames }),
    ankiFetch<Record<string, number>>("deckNamesAndIds"),
  ]);
  // The scheduler hides empty Default. Cards temporarily in a filtered
  // deck may still match their original deck, so exclude them explicitly.
  const counts: Record<string, DueCounts> = Object.create(null);
  for (const name of deckNames) {
    const id = namesAndIds[name];
    const row = stats[id];
    if (id === 1 && row === undefined &&
        !Object.keys(namesAndIds).some((other) => other.startsWith(name + "::"))) {
      const cards = await ankiFetch<number[]>("findCards", { query: "did:1 -deck:filtered" });
      if (Array.isArray(cards) && cards.length === 0) {
        counts[name] = { new: 0, learn: 0, review: 0 };
        continue;
      }
    }
    if (!Number.isSafeInteger(id) || id <= 0 || row?.deck_id !== id) {
      throw new Error(`Missing deck stats for "${name}".`);
    }
    counts[name] = readDueCounts(row);
  }
  return counts;
}
