import { ankiFetch, ankiMulti } from "./anki-fetch";
import { NoteField } from "./types";

/** An `[sound:file]` reference inside a raw note field. */
const SOUND_TAG_RE = /\[sound:([^\]]+)\]/g;

/** The `[anki:play:q:0]` placeholders Anki's renderer substitutes for sound
 * tags in the question/answer HTML it returns over AnkiConnect. */
const AV_PLACEHOLDER_RE = /\[anki:play:([qa]):(\d+)\]/g;

/** Anki marks the start of the answer-only portion with this divider. */
const ANSWER_HR_RE = /<hr\b[^>]*\bid=["']?answer["']?[^>]*>/i;

/** Ordered `[sound:…]` filenames across a note's raw fields. Fields are
 * walked in Anki's field order, which is also the order the stock templates
 * render them in — `resolveCardAudio` relies on that to line filenames up
 * with the renderer's placeholder indexes. */
export function extractSoundFilenames(
  fields: Record<string, NoteField>
): string[] {
  const ordered = Object.values(fields).sort((a, b) => a.order - b.order);
  const files: string[] = [];
  for (const field of ordered) {
    for (const match of field.value.matchAll(SOUND_TAG_RE)) {
      files.push(match[1]);
    }
  }
  return files;
}

/** Remove sound tags and play placeholders, for plain-text previews. */
export function stripSoundTags(text: string): string {
  return text.replace(SOUND_TAG_RE, "").replace(AV_PLACEHOLDER_RE, "");
}

/**
 * Ordered collection-media `<img>` filenames across a note's raw fields, in
 * Anki's field order. Only bare filenames Anki stores in its media folder are
 * returned — `<img>`s with a scheme the browser can load on its own (http/data/
 * blob/…) are skipped (see {@link mediaFilenameFromSrc}). Used to show a media
 * indicator in list rows without rendering the whole field's HTML.
 */
export function extractImageFilenames(
  fields: Record<string, NoteField>
): string[] {
  if (typeof document === "undefined") return [];
  const ordered = Object.values(fields).sort((a, b) => a.order - b.order);
  const files: string[] = [];
  const tpl = document.createElement("template");
  for (const field of ordered) {
    tpl.innerHTML = field.value;
    tpl.content.querySelectorAll("img").forEach((img) => {
      const filename = mediaFilenameFromSrc(img.getAttribute("src") ?? "");
      if (filename) files.push(filename);
    });
  }
  return files;
}

export interface CardAudio {
  questionHtml: string;
  answerHtml: string;
  /** Files referenced on the question side, in playback order. */
  questionFiles: string[];
  /** All files referenced on the answer side, in playback order. */
  answerFiles: string[];
}

function countPlaceholders(html: string): number {
  return [...html.matchAll(AV_PLACEHOLDER_RE)].length;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const SPEAKER_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 4.6v14.8a1 1 0 0 1-1.63.78L6.6 16.4H4a2 2 0 0 1-2-2v-4.8a2 2 0 0 1 2-2h2.6l4.77-3.78A1 1 0 0 1 13 4.6Z"/><path d="M16.5 8.2a1 1 0 0 1 1.4.2 6 6 0 0 1 0 7.2 1 1 0 1 1-1.6-1.2 4 4 0 0 0 0-4.8 1 1 0 0 1 .2-1.4Z"/><path d="M19.7 5.3a1 1 0 0 1 1.4.1 10 10 0 0 1 0 13.2 1 1 0 1 1-1.5-1.3 8 8 0 0 0 0-10.6 1 1 0 0 1 .1-1.4Z"/></svg>';

/** Replace each mappable placeholder with an inline play button (clicks are
 * handled by delegation on the card body); unmappable ones are dropped. */
function renderSide(
  html: string,
  fileForIndex: (index: number) => string | undefined
): { html: string; files: string[] } {
  const files: string[] = [];
  const rendered = html.replace(AV_PLACEHOLDER_RE, (_match, _side, index) => {
    const file = fileForIndex(Number(index));
    if (!file) return "";
    files.push(file);
    return `<button type="button" class="audio-tag" data-audio-file="${escapeAttr(file)}" title="Play audio" aria-label="Play audio">${SPEAKER_SVG}</button>`;
  });
  return { html: rendered, files };
}

/**
 * Map the `[anki:play:…]` placeholders in a card's rendered HTML back to the
 * note's sound filenames (AnkiConnect exposes the placeholders but not the
 * filenames behind them).
 *
 * Question placeholders appear in field order, so q:i is `sounds[i]`. The
 * answer side re-indexes everything as a:N: when the template embeds
 * {{FrontSide}} (the default), the question's sounds come first and a:i is
 * `sounds[i]`; otherwise the answer's own sounds follow the question's in
 * field order, so a:i is `sounds[questionCount + i]`. Templates that render
 * fields out of order can mismap — those placeholders just play the wrong
 * file or are dropped, never break the card.
 */
export function resolveCardAudio(
  question: string,
  answer: string,
  sounds: string[]
): CardAudio {
  const questionCount = countPlaceholders(question);
  const q = renderSide(question, (i) => sounds[i]);

  // Placeholders count as question replays only when they sit before the
  // answer divider — without a divider there is no FrontSide portion.
  const hrMatch = answer.match(ANSWER_HR_RE);
  const frontPortion =
    hrMatch && hrMatch.index !== undefined ? answer.slice(0, hrMatch.index) : "";
  const replayed = countPlaceholders(frontPortion);
  const offset = replayed > 0 ? 0 : questionCount;
  const a = renderSide(answer, (i) => sounds[offset + i]);

  return {
    questionHtml: q.html,
    answerHtml: a.html,
    questionFiles: q.files,
    answerFiles: a.files,
  };
}

// --- Playback ---------------------------------------------------------------

const MEDIA_MIME: Record<string, string> = {
  // audio
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  spx: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  webm: "audio/webm",
  "3gp": "audio/3gpp",
  // images
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  tif: "image/tiff",
  tiff: "image/tiff",
};

function mimeFor(filename: string): string {
  const ext = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  return MEDIA_MIME[ext] ?? "application/octet-stream";
}

/**
 * If an HTML media `src`/`href` points at a bare collection-media filename (the
 * form Anki stores — e.g. `karte.jpg`), return the filename to hand to
 * `retrieveMediaFile`. Returns null for URLs the browser can already load
 * (http(s)/data/blob/file and protocol-relative), so we never round-trip those
 * through Anki. Percent-escapes are decoded since Anki's filename is the
 * decoded form.
 */
export function mediaFilenameFromSrc(src: string): string | null {
  const trimmed = src.trim();
  if (!trimmed) return null;
  // Any explicit scheme (http:, data:, blob:, file:) or protocol-relative URL.
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed)) return null;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

/** Attribute that carries a collection-media filename awaiting resolution. */
export const MEDIA_ATTR = "data-anki-media";

/**
 * Rewrite card HTML so collection-media `<img>`s don't flash a broken-image
 * icon: their bare-filename `src` is moved to {@link MEDIA_ATTR} and they start
 * transparent. The caller resolves each to an object URL and fades it in. URLs
 * the browser can load on its own are left untouched. Parsing happens in an
 * inert `<template>`, so no image load is triggered by this step.
 */
export function prepareCardHtml(html: string): string {
  if (typeof document === "undefined") return html;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  let changed = false;
  tpl.content.querySelectorAll("img").forEach((img) => {
    const filename = mediaFilenameFromSrc(img.getAttribute("src") ?? "");
    if (!filename) return;
    img.removeAttribute("src");
    img.setAttribute(MEDIA_ATTR, filename);
    img.style.opacity = "0";
    img.style.transition = "opacity 200ms ease";
    changed = true;
  });
  return changed ? tpl.innerHTML : html;
}

// Cache blobs, not URLs. Each view or player owns its own URL until abort,
// so eviction never invalidates an image or interrupts playback.
const MAX_MEDIA_BYTES = 32 * 1024 * 1024;
const blobs = new Map<string, Blob>();
let bytesCached = 0;
interface MediaRead {
  promise: Promise<Blob | null>;
  controller: AbortController;
  consumers: number;
}
const pendingReads = new Map<string, MediaRead>();

function remember(filename: string, blob: Blob) {
  if (blob.size > MAX_MEDIA_BYTES) return;
  blobs.set(filename, blob);
  bytesCached += blob.size;
  for (const [name, oldest] of blobs) {
    if (bytesCached <= MAX_MEDIA_BYTES && blobs.size <= 256) break;
    blobs.delete(name);
    bytesCached -= oldest.size;
  }
}

export function clearMediaCache() {
  blobs.clear();
  bytesCached = 0;
  pendingReads.clear();
  existsCache.clear();
}

async function mediaBlob(filename: string, signal: AbortSignal): Promise<Blob | null> {
  const cached = blobs.get(filename);
  if (cached) {
    blobs.delete(filename);
    blobs.set(filename, cached);
    return cached;
  }
  let read = pendingReads.get(filename);
  if (!read) {
    const controller = new AbortController();
    const promise = ankiFetch<string | false>("retrieveMediaFile", { filename },
      { signal: controller.signal }).then((data) => {
        if (!data || controller.signal.aborted) return null;
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: mimeFor(filename) });
        if (pendingReads.get(filename)?.controller === controller) remember(filename, blob);
        return blob;
      }).catch(() => null).finally(() => {
        if (pendingReads.get(filename)?.controller === controller) pendingReads.delete(filename);
      });
    read = { controller, promise, consumers: 0 };
    pendingReads.set(filename, read);
  }
  const shared = read;
  shared.consumers++;
  const release = () => {
    if (--shared.consumers === 0) {
      if (pendingReads.get(filename) === shared) pendingReads.delete(filename);
      shared.controller.abort();
    }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    return await shared.promise;
  } finally {
    signal.removeEventListener("abort", release);
    if (!signal.aborted) release();
  }
}

export async function getMediaUrl(filename: string, signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) return null;
  const blob = await mediaBlob(filename, signal);
  if (!blob || signal.aborted) return null;
  const url = URL.createObjectURL(blob);
  signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
  return url;
}

/** filename → whether Anki's collection has the file. `null` means we couldn't
 * tell (Anki unreachable, or the action isn't supported), so callers don't
 * render a false "missing" state. Only positive results are cached — a miss may
 * become a hit once the file is added or Anki comes back. */
const existsCache = new Map<string, Promise<boolean | null>>();

/**
 * Whether a collection-media file exists, via AnkiConnect `getMediaFilesNames`
 * (a name lookup — far lighter than `retrieveMediaFile`, which returns the whole
 * file). The filename is used as the glob pattern and the exact name is matched
 * against the results, so a `[sound:foo.mp3]` whose file was deleted reads as
 * missing. Returns null rather than false when the answer is uncertain (Anki
 * down, or a filename with glob metacharacters that matched nothing).
 */
export async function mediaFileExists(
  filename: string
): Promise<boolean | null> {
  let pending = existsCache.get(filename);
  if (!pending) {
    pending = (async () => {
      try {
        const names = await ankiFetch<string[]>("getMediaFilesNames", {
          pattern: filename,
        });
        if (!Array.isArray(names)) return null;
        if (names.includes(filename)) return true;
        // A pattern with glob metacharacters can legitimately match nothing
        // even when the file exists; don't claim "missing" on that ambiguity.
        if (/[*?[\]]/.test(filename)) return null;
        return false;
      } catch {
        return null;
      }
    })();
    existsCache.set(filename, pending);
    if (existsCache.size > 512) existsCache.delete(existsCache.keys().next().value!);
  }
  const result = await pending;
  if (result !== true && existsCache.get(filename) === pending) existsCache.delete(filename);
  return result;
}

let playback: AbortController | null = null;
let currentAudio: HTMLAudioElement | null = null;
// Incremented on every stop/new playback so an in-flight sequence can tell
// it has been superseded.
let playToken = 0;

// The filename currently sounding, or null when nothing is. Subscribers (the
// study card) use it to mark the matching play button as active, so a card
// with several clips shows which one is playing.
let currentFile: string | null = null;
const playingListeners = new Set<(file: string | null) => void>();

function setCurrentFile(file: string | null): void {
  if (file === currentFile) return;
  currentFile = file;
  for (const listener of playingListeners) listener(file);
}

/** Subscribe to changes in the currently-playing filename. The listener is
 * called immediately with the current value and on every change; returns an
 * unsubscribe function. */
export function onPlayingFileChange(
  listener: (file: string | null) => void
): () => void {
  playingListeners.add(listener);
  listener(currentFile);
  return () => playingListeners.delete(listener);
}

export function stopAudio(): void {
  playToken++;
  playback?.abort();
  playback = null;
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  setCurrentFile(null);
}

/** Play files one after another, cancelling any playback in progress. */
export async function playAudio(files: string[]): Promise<void> {
  stopAudio();
  const token = playToken;
  for (const file of files) {
    const controller = new AbortController();
    playback = controller;
    const url = await getMediaUrl(file, controller.signal);
    if (token !== playToken) return;
    if (!url) continue;
    await new Promise<void>((resolve) => {
      const audio = new Audio(url);
      currentAudio = audio;
      controller.signal.addEventListener("abort", () => resolve(), { once: true });
      audio.onended = () => resolve();
      audio.onpause = () => resolve();
      audio.onerror = () => resolve();
      setCurrentFile(file);
      // play() rejects when the webview blocks autoplay before the first
      // user gesture — treat the file as done rather than stalling the queue.
      audio.play().catch(() => resolve());
    });
    controller.abort();
    if (token !== playToken) return;
    currentAudio = null;
    playback = null;
  }
  // Sequence finished on its own (a stop/supersede would have cleared it).
  if (token === playToken) setCurrentFile(null);
}

// --- Audio options -----------------------------------------------------------
//
// During study Ankitron drives Anki's real reviewer, so playback is Anki's
// doing, governed by two options: "Don't play audio automatically" (autoplay)
// and "Skip question when replaying answer" (replayq).
//
// Anki keeps them on a deck's *config* — a preset any number of decks point at.
// So these read and write the preset the given deck uses, exactly as Anki's own
// deck options screen does, and getDeckPreset names it so the UI can say whose
// settings these really are instead of pretending they belong to one deck.

/** Read one audio flag off a deck's preset, or null if Anki is unreachable. */
export async function getDeckAudioFlag(
  deckName: string,
  key: "autoplay" | "replayq"
): Promise<boolean | null> {
  try {
    const config = await ankiFetch<Record<string, unknown>>("getDeckConfig", {
      deck: deckName,
    });
    // Anki defaults both to on, so a preset missing the key counts as on.
    return config?.[key] !== false;
  } catch {
    return null;
  }
}

// Decks may share a preset. Serialize the entire read/modify/write even
// across decks, since the ID isn't known until after the first read.
let presetWrite = Promise.resolve();

export function setDeckAudioFlag(
  deckName: string,
  key: "autoplay" | "replayq",
  value: boolean
): Promise<void> {
  const write = presetWrite.then(async () => {
    const load = () => ankiFetch<Record<string, unknown>>("getDeckConfig", { deck: deckName });
    const config = await load();
    if (!config?.id) throw new Error("Missing deck preset.");
    const saved = await ankiFetch("saveDeckConfig", { config: { ...config, [key]: value } });
    if (saved !== true) throw new Error("Anki rejected the preset change.");
    const verified = await load();
    if (verified?.id !== config.id || (verified[key] !== false) !== value) {
      throw new Error("The audio preset changed while saving.");
    }
  });
  presetWrite = write.catch(() => {});
  return write;
}

/**
 * How many decks share this deck's options preset, itself included — 1 when it's
 * the deck's own. Null when Anki couldn't tell us, so a caller can stay quiet
 * rather than guess.
 *
 * This exists only to warn that a change reaches other decks. AnkiConnect can't
 * list presets, so it takes a config read per deck, batched into one request.
 */
export async function countDecksSharingOptions(
  deckName: string
): Promise<number | null> {
  try {
    const config = await ankiFetch<Record<string, unknown>>("getDeckConfig", {
      deck: deckName,
    });
    if (!config) return null;
    const deckNames = await ankiFetch<string[]>("deckNames");
    const results = await ankiMulti<Record<string, unknown>>(
      deckNames.map((deck) => ({ action: "getDeckConfig", params: { deck } }))
    );
    // A deck whose config can't be read is skipped rather than failing the
    // count — undercounting reads better than reporting nothing.
    const count = results.filter((r) => r.ok && r.value?.id === config.id).length;
    return count || 1;
  } catch {
    return null;
  }
}

// --- Storing ----------------------------------------------------------------

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000; // String.fromCharCode argument-count limit
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Store base64 audio bytes in Anki's media folder under `name`, returning the
 * filename to reference in a `[sound:…]` tag. With deleteExisting=false Anki
 * renames on collision instead of overwriting, and reports the name it actually
 * used — so generating the same TTS clip twice reuses the file rather than
 * piling up copies (callers that want that dedup pass a stable, content-derived
 * name).
 */
export async function storeAudioBytes(
  data: string,
  name: string
): Promise<string> {
  // Square brackets would terminate the [sound:…] tag early; the rest are
  // unsafe on some filesystems Anki syncs to.
  const filename = name.replace(/[[\]<>:"/\\|?*]/g, "-");
  const stored = await ankiFetch<string>("storeMediaFile", {
    filename,
    data,
    deleteExisting: false,
  });
  if (typeof stored !== "string" || !stored) throw new Error("Anki did not confirm the stored filename.");
  existsCache.delete(stored);
  const old = blobs.get(stored);
  if (old) bytesCached -= old.size;
  blobs.delete(stored);
  pendingReads.delete(stored);
  return stored;
}

/**
 * Store an audio file in Anki's media folder and return the filename to
 * reference in a `[sound:…]` tag.
 */
export async function storeAudioFile(file: File): Promise<string> {
  const data = await fileToBase64(file);
  return storeAudioBytes(data, file.name);
}

/**
 * Store an image file in Anki's media folder and return the bare filename to
 * use as an `<img src>`. Reuses storeAudioBytes — it's the generic
 * storeMediaFile primitive, not audio-specific. Anki renames on collision, so
 * the returned name is the one to reference. MediaImage (card-editor.tsx)
 * resolves bare filenames to a displayable URL, and storing the file in the
 * media folder means it syncs to AnkiWeb/mobile with the note.
 */
export async function storeImageFile(file: File): Promise<string> {
  const data = await fileToBase64(file);
  return storeAudioBytes(data, file.name);
}
