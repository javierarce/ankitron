import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { CardList } from "@/components/card-list";
import { DeckHeaderMenu } from "@/components/deck-header-menu";
import { CenteredSpinner } from "@/components/spinner";
import { ClearableInput } from "@/components/clearable-input";
import { fetchAllDueCounts } from "@/lib/anki-fetch";
import { areSuspended, fetchCardDecks } from "@/lib/cards";
import { fetchCardFlags } from "@/lib/flags";
import { PencilSimple } from "@phosphor-icons/react/dist/ssr/PencilSimple";
import {
  compareDeckPaths,
  deckLeaf,
  deckParent,
  deckQuery,
  formatDeckPath,
  isCardInDeck,
  joinDeck,
  subdecksOf,
  type DeckRename,
} from "@/lib/deck";
import { fetchDeckNames, renameDeck } from "@/lib/decks";
import { recordDeckRedirect, resolveDeckRedirect } from "@/lib/deck-redirects";
import { renameDeckPrefs } from "@/lib/deck-prefs";
import { fetchNotes, findNoteIds } from "@/lib/notes";
import { useSync } from "@/lib/sync-context";
import type { Note, DueCounts } from "@/lib/types";

// Fetch everything the page renders for a deck, in one place so the initial
// (spinner-backed) load and the silent post-edit refresh stay in sync.
async function fetchDeckData(deckName: string) {
  const [noteIds, allDeckNames] = await Promise.all([
    findNoteIds(deckQuery(deckName)),
    fetchDeckNames(),
  ]);

  // deckNames is authoritative for existence: a deck reached via a stale
  // history entry (renamed/deleted) won't be in it, and findNotes would just
  // return [] and render a phantom empty deck under the old name.
  const exists = allDeckNames.includes(deckName);

  const subdecks = subdecksOf(allDeckNames, deckName).sort(compareDeckPaths);

  const notes = await fetchNotes(noteIds);

  const allCardIds = notes.flatMap((n) => n.cards ?? []);
  let suspendedCardIds: number[] = [];
  const noteDecks: Record<number, string> = {};
  const noteFlags: Record<number, number> = {};
  if (allCardIds.length > 0) {
    // We only need each card's deck (to scope the list to a subdeck), whether
    // it's suspended, and its flag. getDecks + areSuspended + the flag searches
    // return exactly that; cardsInfo would also make Anki render every card's
    // question/answer HTML server-side, which dominates deck-open time.
    const [cardsByDeck, suspendedFlags, flagByCard] = await Promise.all([
      fetchCardDecks(allCardIds),
      areSuspended(allCardIds),
      fetchCardFlags(allCardIds),
    ]);
    suspendedCardIds = allCardIds.filter((_, i) => suspendedFlags[i] === true);
    const deckByCard = new Map<number, string>();
    for (const [deck, ids] of Object.entries(cardsByDeck)) {
      for (const id of ids) deckByCard.set(id, deck);
    }
    for (const note of notes) {
      const firstCard = (note.cards ?? []).find((id) => deckByCard.has(id));
      const deck = firstCard != null ? deckByCard.get(firstCard) : undefined;
      if (deck) noteDecks[note.noteId] = deck;
      // A note shows the flag of its first flagged card — for the usual
      // single-card note that's just its flag; for a multi-card note it
      // surfaces any flag rather than blank when only a later card carries one.
      const flagged = (note.cards ?? [])
        .map((id) => flagByCard.get(id) ?? 0)
        .find((f) => f > 0);
      if (flagged) noteFlags[note.noteId] = flagged;
    }
  }

  return { subdecks, notes, suspendedCardIds, noteDecks, noteFlags, exists };
}

// The `?note=` link target, as a note id. Anything that isn't one — a truncated
// or hand-edited URL — is no request at all rather than a lookup for a note
// that can't exist.
function parseNoteId(raw: string | null): number | null {
  if (raw === null) return null;
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function DeckDetailPage() {
  // React Router already URL-decodes path params, so use the value as-is.
  // Decoding it a second time throws URIError on any deck whose name contains
  // a "%" (e.g. "50% done"), which blanks the page — see the redirect on rename.
  const { deckName: rawName } = useParams<{ deckName: string }>();
  const deckName = rawName!;
  const navigate = useNavigate();

  // A note another page asked us to open (`?note=…`, from the Stats page's
  // trouble spots). The id is held in state and dropped from the URL, since the
  // request is a one-shot: left in the address it would reopen the editor on
  // every reload and on every back-navigation to this deck. Replacing rather
  // than pushing keeps that cleanup out of the back stack.
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedNoteId = parseNoteId(searchParams.get("note"));
  const [openNoteId, setOpenNoteId] = useState<number | null>(requestedNoteId);
  const [prevRequestedNoteId, setPrevRequestedNoteId] = useState(requestedNoteId);
  if (requestedNoteId !== prevRequestedNoteId) {
    setPrevRequestedNoteId(requestedNoteId);
    // Only a new request updates it — the param going away is us clearing it.
    if (requestedNoteId !== null) setOpenNoteId(requestedNoteId);
  }
  useEffect(() => {
    if (!searchParams.has("note")) return;
    const next = new URLSearchParams(searchParams);
    next.delete("note");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const [notes, setNotes] = useState<Note[]>([]);
  const [suspendedCardIds, setSuspendedCardIds] = useState<number[]>([]);
  // Each note's home deck (the deck of its first card), so the card list can
  // scope to a single subdeck. A note's cards normally share a deck; we key off
  // the first one.
  const [noteDecks, setNoteDecks] = useState<Record<number, string>>({});
  // Each note's flag (0 = none), from its first flagged card.
  const [noteFlags, setNoteFlags] = useState<Record<number, number>>({});
  // Every deck nested under this one ("Spanish::Verbs", …), sorted as a tree.
  const [subdecks, setSubdecks] = useState<string[]>([]);
  // Due counts for the opened deck and each subdeck, so the header's Study
  // action can follow the scoped subdeck the way its title does.
  const [dueByDeck, setDueByDeck] = useState<Record<string, DueCounts>>({});
  // The single subdeck the card list is scoped to (null = the whole deck),
  // reported up by CardList. Drives the header title and its action targets.
  const [scopedDeck, setScopedDeck] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  // Inline rename of the deck title, and the only way to rename a deck. Just
  // the leaf is editable — the parent path is preserved, since changing where a
  // deck lives is Move's job.
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  // When we rename the opened deck we navigate to its new URL, but we've
  // already patched our state to match, so the load effect skips the refetch
  // (and its spinner) for that one navigation instead of reloading the page.
  // The ref drives the effect (refs can't be read during render); the state
  // drives the render, so the destination render skips the spinner too.
  const renamedSelfTo = useRef<string | null>(null);
  const [selfRenameTo, setSelfRenameTo] = useState<string | null>(null);
  // The deck the page is currently showing, tracked for async work: a rename is
  // a long sequence of round trips, and the user can navigate away (e.g. a
  // breadcrumb click) before it resolves. Read in the rename handler to detect
  // that — refs can't be read during render, so the effect below keeps it fresh.
  const liveDeckName = useRef(deckName);
  useEffect(() => {
    liveDeckName.current = deckName;
  }, [deckName]);
  // The last rename's from→to mapping, handed to the card list so it can carry
  // a scoped subdeck selection over to the renamed name in place.
  const [scopeRenames, setScopeRenames] = useState<DeckRename[] | null>(null);
  const { refreshedAt, registerPageLoad } = useSync();

  // A fresh deck starts unscoped; clear any lingering scope from the previous
  // deck before its card list remounts and reports the new one.
  const [prevDeck, setPrevDeck] = useState(deckName);
  const deckChanged = deckName !== prevDeck;
  // A navigation caused by renaming the opened deck: its state is already
  // patched to the new name, so this isn't a "load a different deck" change.
  const isSelfRename = deckChanged && selfRenameTo === deckName;
  if (deckChanged) {
    setPrevDeck(deckName);
    setScopedDeck(null);
    // Leave any half-open rename behind with the old deck.
    setEditingName(false);
    setRenameError(null);
    // The open request belongs to the navigation that carried it. Without this
    // it survives into the next deck, and since the spinner unmounts the card
    // list — taking its "already opened this one" memory with it — a deck that
    // still holds the note (a parent, say, whose search spans the subtree)
    // would pop the editor open again on its own. A navigation that brings a
    // new request has already set it above.
    if (requestedNoteId === null) setOpenNoteId(null);
    // Show the spinner until the new deck loads. The still-mounted page holds
    // the previous deck's notes/subdecks, and rendering that stale data under
    // the new deck name crashes (e.g. buildSubdeckTree walks subdecks that
    // don't sit under the new root). The load effect below flips this back.
    // A self-rename already carries matching state, so it skips the reload.
    if (!isSelfRename) setLoading(true);
  }

  // While our blocking spinner is up, suppress the corner sync indicator so the
  // two never show at once.
  useEffect(() => {
    if (loading) return registerPageLoad();
  }, [loading, registerPageLoad]);

  const dueRequest = useRef(0);
  const [countsUnavailable, setCountsUnavailable] = useState(false);
  const refreshDue = useCallback(async (subdeckList: string[]) => {
    const request = ++dueRequest.current;
    try {
      const counts = await fetchAllDueCounts([deckName, ...subdeckList]);
      if (request !== dueRequest.current) return;
      setDueByDeck(counts);
      setCountsUnavailable(false);
    } catch {
      if (request !== dueRequest.current) return;
      setDueByDeck({});
      setCountsUnavailable(true);
    }
  }, [deckName]);

  // The view-scoped refresh used after in-place edits, over the subdecks
  // already in state.
  const refreshDueForView = useCallback(
    () => refreshDue(subdecks),
    [refreshDue, subdecks],
  );

  const applyData = useCallback(
    (data: Awaited<ReturnType<typeof fetchDeckData>>) => {
      setSubdecks(data.subdecks);
      setNotes(data.notes);
      setSuspendedCardIds(data.suspendedCardIds);
      setNoteDecks(data.noteDecks);
      setNoteFlags(data.noteFlags);
    },
    [],
  );

  // Silent in-place refresh after a card is added, edited, or deleted — no
  // blocking spinner and no full page reload, so the list just updates under
  // the (now-closed) editor. A same-deck single-note edit hands us the updated
  // note; patch it into state instead of refetching the whole deck (notesInfo
  // + getDecks over every note, several round trips on a large deck).
  const refresh = useCallback(async (updatedNote?: Note) => {
    if (updatedNote && notes.some((n) => n.noteId === updatedNote.noteId)) {
      setNotes((prev) =>
        prev.map((n) => (n.noteId === updatedNote.noteId ? updatedNote : n)),
      );
      return;
    }
    try {
      // Use the just-fetched subdeck list, not the subdecks still in state — a
      // refresh can surface a brand-new subdeck (a move or add that created a
      // deck), and refreshDueForView would miss its due counts until the next
      // full load.
      const data = await fetchDeckData(deckName);
      applyData(data);
      await refreshDue(data.subdecks);
    } catch {
      await refreshDueForView();
    }
  }, [deckName, notes, applyData, refreshDue, refreshDueForView]);

  // Pick up an app-wide refresh (SyncProvider's staleness policy, or the user's
  // own Cmd+R). This page is the one most likely to be left open overnight, and
  // without this it would keep showing yesterday's due counts after everything
  // else had moved on. Reuses the silent in-place path above rather than the
  // load effect below, so a background refresh never blanks the list behind a
  // spinner.
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);
  const refreshedAtSeen = useRef(refreshedAt);
  useEffect(() => {
    // Skip the value present at mount: the load effect below is already
    // fetching this deck, and refetching on top of it would double the work.
    if (refreshedAtSeen.current === refreshedAt) return;
    refreshedAtSeen.current = refreshedAt;
    refreshRef.current();
    // `refresh` is read through a ref on purpose — it changes identity whenever
    // `notes` does, so depending on it directly would refetch in a loop.
  }, [refreshedAt]);

  useEffect(() => {
    // We just renamed the opened deck and navigated to its new URL; our state is
    // already the renamed deck's, so skip the refetch and its spinner.
    if (renamedSelfTo.current === deckName) {
      renamedSelfTo.current = null;
      setSelfRenameTo(null);
      return;
    }

    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchDeckData(deckName);
        if (cancelled) return;
        // If the deck no longer exists (landed here via a stale history entry
        // after a rename or delete), forward to its new name when known,
        // otherwise fall back to the deck list. Replace the entry either way so
        // back doesn't return here.
        if (!data.exists) {
          const renamedTo = resolveDeckRedirect(deckName);
          navigate(
            renamedTo ? `/decks/${encodeURIComponent(renamedTo)}` : "/",
            { replace: true },
          );
          return;
        }
        applyData(data);
        if (cancelled) return;
        await refreshDue(data.subdecks);
      } catch {
        if (!cancelled) setError("Could not load notes. Make sure Anki is running.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => { cancelled = true; };
  }, [deckName, applyData, refreshDue, navigate]);

  // Rename follows the scoped subdeck the way the header's other actions do: a
  // selected subdeck is what you rename, not the deck the page opened on.
  function startRename() {
    setNameDraft(deckLeaf(scopedDeck ?? deckName));
    setRenameError(null);
    setEditingName(true);
  }

  function cancelRename() {
    setEditingName(false);
    setRenameError(null);
  }

  async function applyRename() {
    const target = scopedDeck ?? deckName;
    const trimmed = nameDraft.trim();
    const currentLeaf = deckLeaf(target);
    if (trimmed.includes("::")) {
      setRenameError("A deck name can’t contain “::”. Use Settings → Move.");
      return;
    }
    // Empty or a case-only change (Anki matches names case-insensitively) is a
    // no-op — just drop out of edit mode.
    if (!trimmed || trimmed.toLowerCase() === currentLeaf.toLowerCase()) {
      cancelRename();
      return;
    }
    const newName = joinDeck(deckParent(target), trimmed);
    const renamingSelf = !scopedDeck;
    setRenameBusy(true);
    setRenameError(null);
    try {
      const renames = await renameDeck(target, newName);
      // Forward stale history entries (e.g. cmd+left onto the pre-rename deck)
      // to the new name instead of dead-ending.
      for (const { from, to } of renames) recordDeckRedirect(from, to);
      // The deck's own preferences are keyed by name, so they move with it.
      renameDeckPrefs(renames);
      setRenameBusy(false);
      setEditingName(false);
      if (renames.length === 0) return;

      // The user may have navigated to a different deck while the rename was in
      // flight (a nested deck's breadcrumb links stay live during it). If so,
      // don't patch that unrelated deck's state or yank them back to the renamed
      // deck — the rename already applied in Anki, and the redirects above
      // forward any stale history to the new name.
      if (liveDeckName.current !== deckName) return;

      // Rename the deck (and its subdecks) in place so the list, subdeck chips,
      // and due counts follow the new name without a reload. The plan maps every
      // affected deck exactly, so a plain lookup rewrites each stored name.
      const renameMap = new Map(renames.map((r) => [r.from, r.to]));
      const rename = (deck: string) => renameMap.get(deck) ?? deck;
      setSubdecks((prev) => prev.map(rename).sort(compareDeckPaths));
      setNoteDecks((prev) => {
        const next: Record<number, string> = {};
        for (const [id, deck] of Object.entries(prev)) next[Number(id)] = rename(deck);
        return next;
      });
      setDueByDeck((prev) => {
        const next: Record<string, DueCounts> = {};
        for (const [deck, counts] of Object.entries(prev)) next[rename(deck)] = counts;
        return next;
      });

      if (renamingSelf) {
        // The opened deck's own name changed, so its URL is now stale — move to
        // the new one, replacing the dead entry. Our state already matches, so
        // the destination render and load effect skip the reload and spinner.
        renamedSelfTo.current = newName;
        setSelfRenameTo(newName);
        navigate(`/decks/${encodeURIComponent(newName)}`, { replace: true });
      } else {
        // A scoped subdeck rename stays put on the parent deck's page. Carry the
        // selection to the new name (the header follows it) and hand the mapping
        // to the card list so its scoped segment moves with it.
        setScopedDeck((prev) => (prev ? rename(prev) : prev));
        setScopeRenames(renames);
      }
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "Rename failed.");
      setRenameBusy(false);
    }
  }

  // `deckChanged` covers the first render after navigation, where `loading` is
  // still false (the effect that sets it runs after this render commits) but
  // the state below still belongs to the previous deck. A self-rename is exempt:
  // its state already matches the new name, so it renders straight through.
  if (loading || (deckChanged && !isSelfRename)) {
    return <CenteredSpinner />;
  }

  // The header follows the scoped subdeck: its title names it and Study,
  // Settings, and Add note all act on it. Falls back to the opened deck when the
  // list is scoped to "All" (or to several subdecks at once).
  const targetDeck = scopedDeck ?? deckName;
  const encodedTarget = encodeURIComponent(targetDeck);
  // What deleting the header's target would destroy. `notes` and `subdecks`
  // already span the opened deck's whole subtree, so a scoped subdeck just
  // filters them — the menu gets exact counts without another round trip.
  const targetNoteCount = scopedDeck
    ? notes.filter((n) =>
        isCardInDeck(noteDecks[n.noteId] ?? deckName, targetDeck),
      ).length
    : notes.length;
  const due = dueByDeck[targetDeck];
  const canStudy = !due || due.new + due.learn + due.review > 0;
  const studyTo = `/decks/${encodedTarget}/study`;

  return (
    <div>
      <div className="mb-6">
        <div className="flex items-center justify-between gap-3">
          <h1 className="flex min-w-0 items-baseline gap-2 text-2xl">
            {/* When scoped to a subdeck, the opened deck's title stays put and
                the subdeck — set apart in a lighter weight and muted colour —
                is what rename edits, matching the header's other actions. */}
            {scopedDeck && (
              <span className="truncate font-bold" title={formatDeckPath(deckName)}>
                {deckLeaf(deckName)}
              </span>
            )}
            {editingName ? (
              <ClearableInput
                type="text"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onClear={() => setNameDraft("")}
                clearLabel="Clear name"
                onKeyDown={(e) => {
                  if (e.key === "Enter") applyRename();
                  else if (e.key === "Escape") cancelRename();
                }}
                onBlur={() => {
                  if (!renameBusy) cancelRename();
                }}
                spellCheck={false}
                autoFocus
                disabled={renameBusy}
                aria-label={scopedDeck ? "Subdeck name" : "Deck name"}
                wrapperClassName="min-w-0 flex-1"
                className={`w-full rounded-md border border-border bg-transparent px-2 py-0.5 focus:border-foreground/40 focus:outline-none disabled:opacity-60 ${
                  scopedDeck ? "font-normal text-foreground/50" : "font-bold"
                }`}
              />
            ) : (
              // Click the title (or its hover pencil) to rename in place.
              <button
                type="button"
                onClick={startRename}
                title={scopedDeck ? "Rename subdeck" : "Rename deck"}
                className="group flex min-w-0 items-baseline gap-1.5 text-left"
              >
                <span
                  className={`truncate ${
                    scopedDeck ? "font-normal text-foreground/50" : "font-bold"
                  }`}
                  title={formatDeckPath(targetDeck)}
                >
                  {deckLeaf(targetDeck)}
                </span>
                <PencilSimple
                  size={15}
                  weight="bold"
                  className="shrink-0 self-center text-transparent transition-colors group-hover:text-foreground/40"
                />
              </button>
            )}
          </h1>
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <button
              onClick={() => setShowAddForm(true)}
              className="flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm hover:bg-foreground/5 transition-colors"
            >
              Add note
              <kbd className="relative top-px font-sans text-[11px] leading-none text-foreground/30">A</kbd>
            </button>
            {canStudy ? (
              <Link
                to={studyTo}
                className="rounded-lg bg-foreground px-4 py-2 text-sm font-medium text-background"
              >
                Study
              </Link>
            ) : (
              <span className="rounded-lg border border-border px-4 py-2 text-sm text-foreground/30 cursor-not-allowed">
                No cards due
              </span>
            )}
            {/* The two things you do with a deck stay as buttons; everything
                you do to one sits behind the kebab. Like the rest of the
                header, it follows the scoped subdeck. */}
            <DeckHeaderMenu
              deck={targetDeck}
              isOpenedDeck={!scopedDeck}
              noteCount={targetNoteCount}
            />
          </div>
        </div>
        {countsUnavailable && (
          <p role="alert" className="mt-2 text-sm text-foreground/60">
            Due counts unavailable.{" "}
            <button className="underline" onClick={refreshDueForView}>Retry</button>
          </p>
        )}
        {renameError && (
          <p className="mt-2 text-sm text-red-500">{renameError}</p>
        )}
      </div>

      {error ? (
        <p className="text-red-500">{error}</p>
      ) : (
        <CardList
          deckName={deckName}
          notes={notes}
          suspendedCardIds={suspendedCardIds}
          noteFlags={noteFlags}
          noteDecks={noteDecks}
          subdecks={subdecks}
          scopeRenames={scopeRenames}
          onSuspendChange={refreshDueForView}
          onCardsMoved={refreshDueForView}
          onChanged={refresh}
          showAddForm={showAddForm}
          onShowAddForm={setShowAddForm}
          onScopeChange={setScopedDeck}
          openNoteId={openNoteId}
        />
      )}
    </div>
  );
}
