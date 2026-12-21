import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Link, useParams, useNavigate } from "react-router-dom";
import { CurrentCard, DueCounts, Ease, Note } from "@/lib/types";
import { StudyCard } from "@/components/study-card";
import {
  SessionSummary,
  type AccuracyHistory,
  type SessionAnswer,
} from "@/components/session-summary";
import { CardForm } from "@/components/card-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Tooltip } from "@/components/tooltip";
import { Spinner } from "@/components/spinner";
import { fetchAllDueCounts } from "@/lib/anki-fetch";
import { fetchDeckAccuracyHistory } from "@/lib/session-history";
import { fetchCardState } from "@/lib/cards";
import { extractSoundFilenames } from "@/lib/audio";
import { fetchDeckNames, fetchDeckStats } from "@/lib/decks";
import {
  deckLeaf,
  formatDeckPath,
  nextDeckToStudy,
  studyableDecks,
} from "@/lib/deck";
import { fetchCardFlags, setNoteFlag } from "@/lib/flags";
import { useToast } from "@/lib/toast-context";
import { useSync } from "@/lib/sync-context";
import { isScrollLocked } from "@/hooks/use-scroll-lock";
import { requireCurrentCard, resolveNoteForCard, showAnswer } from "@/lib/review";
import { gradeCard, undoGrade, UnconfirmedGradeError, type ReviewReceipt } from "@/lib/review-history";
import {
  canUndo,
  createReviewSession,
  nextCard,
  reenterAndLoad,
  refreshCurrentCard,
  startSession,
  suspendCurrentAndAdvance,
  type NextCardResult,
  type ReviewSession,
} from "@/lib/review-session";

// Duration of the card fade transitions (must match the CSS transition below).
const FADE_MS = 180;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A study session's state (progress, completion, the served card) belongs to
// one deck. The completion screen can navigate straight into another deck's
// study URL, which only changes the route param — React Router would otherwise
// reuse the same StudyPage instance and carry its stale "complete" state over.
// Keying on the deck remounts it, so each deck starts a fresh session.
export function StudyRoute() {
  const { deckName } = useParams();
  return <StudyPage key={deckName} />;
}

function StudyPage() {
  const params = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  // React Router already URL-decodes path params; decoding again throws
  // URIError on any deck whose name contains a "%" and blanks the page.
  const deckName = params.deckName as string;

  // The decks this session reviews. Anki reviews one deck at a time, and a deck
  // pulls in its whole subtree, so studying the opened deck covers its subdecks.
  // A memo'd single-element array so the start effect's identity stays stable.
  const studyDecks = useMemo(() => [deckName], [deckName]);
  // The session state machine (deck cursor, queue walking, recovery) lives in
  // lib/review-session; the component only holds it and renders its results.
  // A ref so the async handlers always see the session the start effect built.
  const sessionRef = useRef<ReviewSession | null>(null);

  const [card, setCard] = useState<CurrentCard | null>(null);
  // The flag, tagged with the card it belongs to, so a just-served card never
  // flashes the previous card's flag while its own is being read. The bar and
  // menu use the derived `flag` below, which is 0 until this card's read lands.
  const [flagFor, setFlagFor] = useState<{ id: number; flag: number } | null>(
    null,
  );
  // Whether the served card is new, tagged with the card it belongs to (like
  // flagFor) so a just-served card never flashes the previous card's badge.
  // The derived `isNew` below is false until this card's state read lands.
  const [isNewFor, setIsNewFor] = useState<{ id: number; isNew: boolean } | null>(
    null,
  );
  const [isRevealed, setIsRevealed] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Rebuilding the queue cannot repair an ambiguous session total.
  const [canReload, setCanReload] = useState(true);
  const [completed, setCompleted] = useState(false);
  // A snapshot of every deck and its due counts, prefetched in the background
  // once the session is under way (see the effect below) so the completion
  // screen can offer the next deck to study the instant the session ends,
  // rather than after a couple of AnkiConnect round trips. null until it lands.
  const [dueSnapshot, setDueSnapshot] = useState<{
    names: string[];
    counts: Record<string, DueCounts>;
  } | null>(null);
  // The graded answers this session, in order. Drives the completion summary
  // (grade spread, accuracy) and, via its length, everything that used to track
  // a bare `reviewed` count — the progress bar, the undo guard, the sync gate.
  const [answers, setAnswers] = useState<SessionAnswer[]>([]);
  const reviewed = answers.length;
  const [initialTotal, setInitialTotal] = useState(0);
  // Session wall-clock: stamped when the first card is served, then measured
  // into `elapsedMs` when the session completes so the summary can report how
  // long it took. (The elapsed value is derived at completion rather than during
  // render — reading a ref while rendering isn't allowed.)
  const startedAtRef = useRef<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  // This deck's recent daily accuracy, for the completion sparkline. Fetched
  // once the session ends (see the effect below); tagged rather than a bare
  // array so the summary can tell "couldn't read it" from "nothing to show".
  const [history, setHistory] = useState<AccuracyHistory>({ status: "loading" });
  const historyRequestedRef = useRef(false);
  // The collection's deck names, published as soon as they land — ahead of the
  // due counts the full snapshot also waits on (see the prefetch effect). The
  // accuracy fetch needs only the names, and the user is watching a skeleton
  // until it returns, so it must not queue behind a collection-wide count read.
  const [deckNames, setDeckNames] = useState<string[] | null>(null);
  const [editingNote, setEditingNote] = useState<Note | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  // A pending "leave study" navigation while its confirm dialog is up (null =
  // no dialog). Shared by Cmd+←, Cmd+1, and Cmd+2.
  const [pendingExit, setPendingExit] = useState<{ to: string } | null>(null);
  // Starts hidden so the first card fades in (see the rAF effect below) the same
  // way later cards do; the reveal/answer handlers drive it from then on.
  const [cardVisible, setCardVisible] = useState(false);
  // Fades the progress bar in once on mount, so it eases in rather than popping.
  const [barVisible, setBarVisible] = useState(false);
  const { status: syncStatus, failure: syncFailure, syncAfterReview } = useSync();
  // Guards against overlapping reveal/answer transitions (e.g. mashing space).
  const transitioningRef = useRef(false);
  const undoRef = useRef<ReviewReceipt | null>(null);
  // Whether the flag was changed during the current card's review, so grading
  // knows to re-assert it (set or cleared) over the reviewer's stale card copy.
  const flagTouchedRef = useRef(false);

  // The rendered HTML only carries [anki:play:…] placeholders; the filenames
  // behind them live in the raw fields (see resolveCardAudio).
  const sounds = useMemo(
    () => (card ? extractSoundFilenames(card.fields ?? {}) : []),
    [card]
  );

  useEffect(() => {
    // Flip on the next frame so the browser sees the opacity-0 → opacity-100
    // change as a transition rather than the initial paint.
    const id = requestAnimationFrame(() => setBarVisible(true));
    return () => cancelAnimationFrame(id);
  }, []);

  // Fades the first card in once it loads. Guarded so it runs a single time —
  // after that the reveal/answer handlers own cardVisible, and re-triggering
  // here would fight their fade-outs.
  const firstCardFadedRef = useRef(false);
  useEffect(() => {
    if (firstCardFadedRef.current || loading || !card) return;
    firstCardFadedRef.current = true;
    const id = requestAnimationFrame(() => setCardVisible(true));
    return () => cancelAnimationFrame(id);
  }, [loading, card]);

  // Render a session result: the next card, the completion screen, or — when
  // the walk hit a transport failure mid-session — the error state, so a
  // flaky AnkiConnect never masquerades as "Session complete!".
  const applyResult = useCallback(async (result: NextCardResult) => {
    if (result.kind === "card") {
      const served = result.card;
      // Read the flag and scheduling state before showing the card, so both
      // are present on its first paint rather than popping in a beat later.
      // guiCurrentCard carries neither, so these are separate reads; they run
      // in parallel while the card is still hidden mid-transition, overlapping
      // the fade. Each is independent (one failing doesn't drop the other), and
      // the state writes below batch into one render (React 18), so the card,
      // its bar, and its badge appear together.
      const [servedFlag, servedIsNew] = await Promise.all([
        fetchCardFlags([served.cardId])
          .then((flags) => flags.get(served.cardId) ?? 0)
          .catch(() => 0),
        fetchCardState(served.cardId)
          .then((state) => state === "new")
          .catch(() => false),
      ]);
      setFlagFor({ id: served.cardId, flag: servedFlag });
      setIsNewFor({ id: served.cardId, isNew: servedIsNew });
      // A freshly served card starts untouched — its flag matches what the
      // reviewer just cached, so grading needn't re-assert unless the user edits it.
      flagTouchedRef.current = false;
      setCard(served);
      setIsRevealed(false);
    } else if (result.kind === "completed") {
      // Measure the session the moment the queue empties, so its time reflects
      // the session rather than however long the done screen then sits up.
      setElapsedMs(
        startedAtRef.current != null ? Date.now() - startedAtRef.current : 0,
      );
      setCompleted(true);
      setCard(null);
    } else {
      setError("Anki couldn’t load the next review card.");
      setCard(null);
    }
  }, []);

  useEffect(() => {
    async function startReview() {
      setLoading(true);
      setError(null);
      const session = createReviewSession(studyDecks);
      sessionRef.current = session;
      try {
        await startSession(session);
        try {
          // Sum across every deck in the session. The covering decks are
          // disjoint subtrees and getDeckStats counts are subtree-inclusive, so
          // adding them up gives the queue size without double-counting.
          const stats = await fetchDeckStats(studyDecks);
          const total = Object.values(stats).reduce(
            (sum, s) =>
              sum +
              (s.new_count ?? 0) +
              (s.learn_count ?? 0) +
              (s.review_count ?? 0),
            0,
          );
          setInitialTotal(total);
        } catch {
          // progress bar will simply not show — non-fatal
        }
        // Start the session clock just before the first card lands.
        startedAtRef.current = Date.now();
        await applyResult(await nextCard(session));
      } catch {
        setError(
          "Could not start review. Make sure Anki is running and the deck has due cards."
        );
      } finally {
        setLoading(false);
      }
    }
    startReview();
  }, [studyDecks, applyResult]);

  // The current card's flag, or 0 if flagFor belongs to a card already
  // replaced. Derived so switching cards can't show a stale flag. The read
  // itself happens in applyResult, before the card is shown, so the bar is
  // present on the card's first paint rather than fading in late.
  const cardId = card?.cardId;
  const flag = cardId != null && flagFor?.id === cardId ? flagFor.flag : 0;
  // The current card's "new" badge state, or false if isNewFor belongs to a
  // card already replaced — same guard as `flag`, so the badge can't linger
  // from the previous card while this one's state read is still in flight.
  const isNew = cardId != null && isNewFor?.id === cardId ? isNewFor.isNew : false;

  const handleUndo = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || !card || transitioningRef.current || !canUndo({ completed, reviewed })) return;
    const receipt = undoRef.current;
    if (!receipt) {
      toast.error("The last grade is no longer available to undo.");
      return;
    }
    // Consume the receipt before the first await. Repeating an uncertain
    // global undo could reverse an unrelated collection change.
    undoRef.current = null;
    transitioningRef.current = true;
    setAnswering(true);
    try {
      await undoGrade(receipt, card, flag);
      const restored = await reenterAndLoad(session);
      if (restored.kind !== "card" || restored.card.cardId !== receipt.card.cardId) {
        setCanReload(false);
        setError("Anki removed the grade but didn’t restore the expected card.");
        return;
      }
      setAnswers((a) => a.slice(0, -1));
      await applyResult(restored);
      try {
        await showAnswer(restored.card);
        setIsRevealed(true);
      } catch {
        setError("The grade was undone, but Anki couldn’t reveal the restored card.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn’t verify undo.");
    } finally {
      setAnswering(false);
      transitioningRef.current = false;
    }
  }, [completed, reviewed, card, flag, applyResult, toast]);

  // Flag (or clear) the current card. Applied to the whole note's cards, like
  // suspension, so the deck list — which shows a note's flag from its first
  // card — stays in sync. Optimistic: the bar updates immediately and reverts
  // if the write fails. A failure only toasts (like the deck list) rather than
  // erroring the page — flagging is an optional annotation and mustn't tear
  // down the review card the way a failed grade/suspend does.
  const handleSetFlag = useCallback(
    async (next: number) => {
      if (!card || transitioningRef.current) return;
      const prev = flag;
      if (prev === next) return;
      // Mark that the flag was changed for this card, so the answer handler
      // knows to re-assert it against the offscreen reviewer's stale copy —
      // including a clear (0), which the > 0 re-assert below would otherwise miss.
      undoRef.current = null;
      transitioningRef.current = true;
      setAnswering(true);
      const wasTouched = flagTouchedRef.current;
      setFlagFor({ id: card.cardId, flag: next });
      try {
        const note = await resolveNoteForCard(card.cardId);
        const cardIds = note?.cards?.length ? note.cards : [card.cardId];
        await setNoteFlag(cardIds, next);
        flagTouchedRef.current = true;
      } catch {
        const actual = await fetchCardFlags([card.cardId]).catch(() => null);
        const restored = actual ? actual.get(card.cardId) ?? 0 : prev;
        flagTouchedRef.current = wasTouched || restored !== prev;
        setFlagFor({ id: card.cardId, flag: restored });
        toast.error("Couldn’t confirm the flag change on every card.");
      } finally {
        transitioningRef.current = false;
        setAnswering(false);
      }
    },
    [card, flag, toast],
  );

  const handleEdit = useCallback(async () => {
    if (!card || transitioningRef.current) return;
    transitioningRef.current = true;
    setAnswering(true);
    try {
      const note = await resolveNoteForCard(card.cardId);
      if (note) setEditingNote(note);
      else toast.error("Couldn’t find this note.");
    } catch {
      toast.error("Couldn’t open this note.");
    } finally {
      transitioningRef.current = false;
      setAnswering(false);
    }
  }, [card, toast]);

  const requestExit = useCallback(
    (to: string) => {
      // Leaving mid-session loses no review data — answers persist the moment
      // they're graded — but it abandons the queue and any revealed-not-graded
      // card. Confirm only once there's progress worth protecting.
      if (reviewed > 0 || isRevealed) {
        setPendingExit({ to });
      } else {
        navigate(to);
      }
    },
    [reviewed, isRevealed, navigate],
  );

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (loading || error || e.defaultPrevented || e.isComposing || e.repeat || isScrollLocked() ||
          transitioningRef.current || editingNote || showAddForm || pendingExit !== null) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement)?.isContentEditable) return;
      if (e.key === "a" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShowAddForm(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key === "ArrowLeft") {
        e.preventDefault();
        requestExit(`/decks/${encodeURIComponent(deckName)}`);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        requestExit("/");
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        requestExit("/decks");
      } else if (e.key === "e" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        handleEdit();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && /^[0-7]$/.test(e.key)) {
        // Cmd/Ctrl+1…7 sets the matching flag, Anki-style; pressing the current
        // flag's number again clears it. Cmd/Ctrl+0 always clears.
        e.preventDefault();
        const n = Number(e.key);
        handleSetFlag(flag === n ? 0 : n);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [loading, error, editingNote, showAddForm, pendingExit, deckName, requestExit, handleEdit, handleUndo, handleSetFlag, flag]);

  // The provider owns the request even if the user leaves the summary.
  // Changes to its status must never start another attempt.
  useEffect(() => {
    if (completed && reviewed > 0) syncAfterReview();
  }, [completed, reviewed, syncAfterReview]);

  // Once the session ends, fetch this deck's recent accuracy for the summary's
  // trend sparkline. Waits only on the deck NAMES (not the full due snapshot),
  // so the read isn't queued behind a collection-wide due-count pass while the
  // user watches the summary's skeleton; names are needed because cardReviews
  // reports only a deck's own cards, so subdecks are fetched individually.
  // Fired once via the ref — reviews persist as they're graded, so today's point
  // is already complete by the time the queue empties. A failed read resolves to
  // the "error" state, which the summary reports as such rather than passing it
  // off as an empty history.
  useEffect(() => {
    if (!completed || reviewed === 0 || historyRequestedRef.current) return;
    if (!deckNames) return;
    historyRequestedRef.current = true;
    // Fall back to the deck itself whenever the name list yields no match — an
    // empty subtree would fetch nothing and look indistinguishable from a deck
    // with no reviews (e.g. renamed in the Anki GUI mid-session).
    const matches = deckNames.filter(
      (n) => n === deckName || n.startsWith(`${deckName}::`),
    );
    const subtree = matches.length ? matches : [deckName];
    let cancelled = false;
    (async () => {
      try {
        const days = await fetchDeckAccuracyHistory(subtree);
        if (!cancelled) setHistory({ status: "ready", days });
      } catch {
        if (!cancelled) setHistory({ status: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [completed, reviewed, deckNames, deckName]);

  // Prefetch the deck list and due counts in the background as soon as the first
  // card is up, so the completion screen's "study next" button is ready the
  // instant the session ends instead of after a couple of AnkiConnect round
  // trips. Gated on !loading so it never competes with serving the first card.
  // Studying this deck doesn't change any other deck's due counts, so a snapshot
  // taken mid-session is still accurate at completion.
  useEffect(() => {
    if (loading || error) return;
    let cancelled = false;
    (async () => {
      try {
        const names = await fetchDeckNames();
        // Publish the names before awaiting the counts: the accuracy fetch
        // needs only these, and making it wait on a collection-wide count pass
        // is skeleton time the user sits through for nothing.
        if (!cancelled) setDeckNames(names);
        const counts = await fetchAllDueCounts(names);
        if (!cancelled) setDueSnapshot({ names, counts });
      } catch {
        // Couldn't read the collection — resolve to an empty snapshot so the
        // completion screen falls back to "nothing else to study" rather than
        // waiting on a button that never arrives. The names fall back to the
        // empty list too, so the accuracy fetch stops waiting and reads the
        // opened deck on its own rather than hanging on a skeleton.
        if (!cancelled) {
          setDeckNames((prev) => prev ?? []);
          setDueSnapshot({ names: [], counts: {} });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loading, error]);

  // The deck to offer studying next, derived from the prefetched snapshot: a
  // sibling with due cards if there is one, else the next due deck anywhere
  // (nextDeckToStudy). `nextResolved` is true once the snapshot has landed, so
  // the completion screen's actions reflect reality rather than flashing a guess.
  const nextResolved = dueSnapshot !== null;
  const nextDeck = dueSnapshot
    ? nextDeckToStudy(
        deckName,
        studyableDecks(dueSnapshot.names, (d) => {
          const c = dueSnapshot.counts[d];
          return c ? c.new + c.learn + c.review > 0 : false;
        }),
      )
    : null;

  // Where the completion screen's primary action goes: straight into the next
  // due deck's session, or the decks page when nothing else is due.
  const continueTarget = nextDeck
    ? `/decks/${encodeURIComponent(nextDeck)}/study`
    : "/decks";

  // The completion screen deliberately does NOT auto-focus its primary action
  // or advance on Space/Enter. Grading the last card leaves the user's finger on
  // the keyboard, so focusing the button (and letting Space/Enter fire it) would
  // too easily skip past the session stats before they've been read. Continuing
  // is a deliberate click.

  async function handleReveal() {
    if (!card || transitioningRef.current) return;
    transitioningRef.current = true;
    // Keep the grade controls disabled through the transition (like the answer
    // and suspend handlers) rather than leaving them visually enabled while the
    // transitioningRef guard silently no-ops their clicks.
    setAnswering(true);
    // Fade the question out, swap in the answer while hidden, then fade in.
    setCardVisible(false);
    await delay(FADE_MS);
    try {
      await showAnswer(card);
      setIsRevealed(true);
    } catch {
      setError("Anki couldn’t reveal this card. Reload the queue to continue.");
    } finally {
      setAnswering(false);
      setCardVisible(true);
      transitioningRef.current = false;
    }
  }

  function handleEditClose() {
    // Closing the editor without saving touches nothing, so just dismiss it and
    // leave the card (and its revealed state) exactly as they were — reloading
    // here would flash the card back to the question side for no reason.
    setEditingNote(null);
  }

  async function handleEditSaved(updated?: Note) {
    // CardForm passes the note only when fields/tags/deck actually changed; a
    // no-op save reports back with no argument. Nothing changed means nothing to
    // reload — treat it like a plain close.
    if (!updated) {
      setEditingNote(null);
      return;
    }
    const session = sessionRef.current;
    if (!session || !card || transitioningRef.current) return;
    undoRef.current = null;
    transitioningRef.current = true;
    setAnswering(true);
    setCardVisible(false);
    setEditingNote(null);
    await delay(FADE_MS);
    try {
      const refreshed = await refreshCurrentCard(session, card.cardId);
      if (!refreshed) {
        // A move or type change can replace the card. Leave its question up.
        await applyResult(await reenterAndLoad(session));
      } else {
        if (isRevealed) await showAnswer(refreshed);
        else await requireCurrentCard(refreshed);
        setCard(refreshed);
      }
    } catch {
      setError("Anki couldn’t restore this card after editing.");
    } finally {
      setCardVisible(true);
      setAnswering(false);
      transitioningRef.current = false;
    }
  }

  async function reloadQueue() {
    const session = sessionRef.current;
    if (!session || transitioningRef.current) return;
    undoRef.current = null;
    transitioningRef.current = true;
    setShowAddForm(false);
    setError(null);
    setLoading(true);
    try {
      await applyResult(await reenterAndLoad(session));
    } finally {
      setLoading(false);
      transitioningRef.current = false;
    }
  }

  async function handleSuspend() {
    const session = sessionRef.current;
    if (!card || !session || transitioningRef.current) return;
    transitioningRef.current = true;
    setAnswering(true);
    undoRef.current = null;
    // Fade the card out, drop the note from the queue while hidden, then fade in.
    setCardVisible(false);
    await delay(FADE_MS);
    try {
      // Suspend the whole note (not just this card — see the session module
      // for why), rebuild the queue, and serve the next card. Suspending isn't
      // a review, so the reviewed count is left untouched.
      await applyResult(await suspendCurrentAndAdvance(session, card));
    } catch {
      setError("Failed to suspend note. Try again.");
    } finally {
      setAnswering(false);
      setCardVisible(true);
      transitioningRef.current = false;
    }
  }

  async function handleAnswer(ease: Ease) {
    const session = sessionRef.current;
    if (!session || !card || !isRevealed || transitioningRef.current) return;
    // The card (and its flag) at the moment of grading, captured before the
    // queue advances so the flag re-assert below targets the right card.
    // `flagTouched` gates the re-assert: only a flag the user changed this card
    // can be clobbered, and we must re-assert a clear (0) as well as a set.
    const answeredId = card.cardId;
    const answeredFlag = flag;
    const flagTouched = flagTouchedRef.current;
    transitioningRef.current = true;
    setAnswering(true);
    // Fade the answered card out, load the next card while hidden, then fade in.
    setCardVisible(false);
    await delay(FADE_MS);
    try {
      undoRef.current = null;
      const receipt = await gradeCard(card, ease, answeredFlag);
      setAnswers((a) => [...a, { cardId: answeredId, ease }]);
      const next = await nextCard(session);
      // The reviewer may have written its cached flag over a recent edit.
      // Reasserting the flag is itself a write, so this grade cannot be undone.
      if (flagTouched) {
        try {
          await setNoteFlag([answeredId], answeredFlag);
        } catch {
          toast.error("Couldn’t restore the card flag after grading.");
        }
      } else if (next.kind === "card") {
        undoRef.current = receipt;
      }
      await applyResult(next);
    } catch (err) {
      if (err instanceof UnconfirmedGradeError) setCanReload(false);
      setError(err instanceof Error ? err.message : "Couldn’t verify this grade.");
    } finally {
      setAnswering(false);
      setCardVisible(true);
      transitioningRef.current = false;
    }
  }

  // Once `reviewed` passes the initial queue size the planned set is cleared and
  // any further reviews are repeats from cards that lapsed back in. The real
  // remaining count is unknowable, so the bar simply holds full. The overflow
  // count is acknowledged afterwards on the completion screen.
  const progressWidth =
    initialTotal > 0
      ? reviewed >= initialTotal
        ? 100
        : (reviewed / initialTotal) * 100
      : 0;
  const extraReviews =
    initialTotal > 0 ? Math.max(0, reviewed - initialTotal) : 0;

  // Hover text for the progress bar. With a known queue size, show "n of N
  // cards" until the queue is cleared, then just "N cards"; either way append
  // "+ m repeats" once cards have lapsed back in. No size known → plain count.
  const repeatsSuffix =
    extraReviews > 0
      ? ` + ${extraReviews} ${extraReviews === 1 ? "repeat" : "repeats"}`
      : "";
  const progressLabel =
    initialTotal > 0
      ? `${reviewed >= initialTotal ? `${initialTotal}` : `${reviewed} of ${initialTotal}`} ${initialTotal === 1 ? "card" : "cards"}${repeatsSuffix}`
      : `${reviewed} reviewed`;

  return (
    <div
      className={`flex flex-1 flex-col items-center justify-center ${
        // The bottom padding reserves room for the grade controls so the card
        // sits centred above them; the completion screen has no such controls,
        // so drop it there to centre the results in the viewport.
        completed ? "" : "pb-[6rem]"
      }`}
    >
      {loading && <Spinner role="status" aria-label="Loading cards" />}

      {error && (
        <div className="space-y-3 text-center">
          <p role="alert" className="text-red-500">{error}</p>
          {canReload && <button className="underline" onClick={reloadQueue}>Reload queue</button>}
          <Link className="ml-4 underline" to={`/decks/${encodeURIComponent(deckName)}`}>
            Back to deck
          </Link>
        </div>
      )}

      {!loading && !error && completed && (
        <div className="text-center">
          <p className="text-xl font-semibold mb-2">Session complete!</p>
          {reviewed > 0 ? (
            // Show the summary card immediately — its stat tiles, accuracy, time,
            // and grade spread all come from the client-side answer log, so
            // there's nothing to wait for. Only the recent-accuracy sparkline
            // needs the fetched history, and its slot holds one fixed height
            // across every state (skeleton → chart, notice, or error), so the
            // card and the title and buttons stacked around it stay put when
            // the read lands.
            <div className="rise-in mb-6">
              <SessionSummary
                answers={answers}
                elapsedMs={elapsedMs}
                extraReviews={extraReviews}
                history={history}
              />
            </div>
          ) : (
            <p className="mb-6 text-foreground/50">
              No cards are due for review.
            </p>
          )}
          {reviewed > 0 && syncStatus === "syncing" && (
            <p className="mb-4 text-xs text-foreground/60">
              {syncFailure?.kind === "anki-unreachable" ? "Reconnecting…" : "Syncing…"}
            </p>
          )}
          {reviewed > 0 && syncStatus === "error" && syncFailure && (
            <div className="mb-4 flex flex-col items-center gap-2">
              <p className="max-w-sm text-center text-xs text-foreground/40">
                {syncFailure.message}
              </p>
              <button
                onClick={() => syncAfterReview(syncFailure.kind === "anki-unreachable")}
                className="rounded-md border border-border px-3 py-1.5 text-xs text-foreground/70 transition-colors hover:bg-foreground/5 hover:text-foreground disabled:opacity-60"
              >
                {syncFailure.kind === "anki-unreachable" ? "Reconnect" : "Retry sync"}
              </button>
            </div>
          )}
          {nextResolved && (
            <div className="fade-in flex flex-col items-center gap-3">
              {nextDeck ? (
                <>
                  <Link
                    to={continueTarget}
                    className="inline-block max-w-xs truncate rounded-lg bg-foreground px-6 py-2.5 text-sm font-medium text-background"
                    title={`Study ${formatDeckPath(nextDeck)}`}
                  >
                    Continue with {deckLeaf(nextDeck)}
                  </Link>
                  <Link
                    to="/"
                    className="text-sm text-foreground/50 transition-colors hover:text-foreground"
                  >
                    Back to Study
                  </Link>
                </>
              ) : (
                <Link
                  to={continueTarget}
                  className="inline-block rounded-lg bg-foreground px-6 py-2.5 text-sm font-medium text-background"
                >
                  Go to Decks
                </Link>
              )}
            </div>
          )}
        </div>
      )}

      {!loading && !error && card && (
        <div
          className="w-full max-w-2xl transition-opacity ease-out"
          style={{ opacity: cardVisible ? 1 : 0, transitionDuration: `${FADE_MS}ms` }}
        >
          <StudyCard
            question={card.question}
            answer={card.answer}
            isRevealed={isRevealed}
            onReveal={handleReveal}
            onAnswer={handleAnswer}
            onEdit={handleEdit}
            onSuspend={handleSuspend}
            answering={answering}
            sounds={sounds}
            flag={flag}
            onSetFlag={handleSetFlag}
            isNew={isNew}
          />
        </div>
      )}

      {showAddForm && (
        <CardForm
          deckName={deckName}
          onClose={() => setShowAddForm(false)}
          onSaved={reloadQueue}
        />
      )}

      {editingNote && (
        <CardForm
          deckName={deckName}
          note={editingNote}
          onClose={handleEditClose}
          onSaved={handleEditSaved}
        />
      )}

      {pendingExit !== null && (
        <ConfirmDialog
          title="Exit study session?"
          message="Cards you've graded are already saved. The rest of the queue will restart the next time you study this deck."
          confirmLabel="Exit"
          onConfirm={() => navigate(pendingExit.to)}
          onCancel={() => setPendingExit(null)}
        />
      )}

      {!completed && (
        <div
          className="fixed bottom-6 right-6 transition-opacity duration-500 ease-out"
          style={{ opacity: barVisible ? 1 : 0 }}
        >
          <Tooltip side="top" content={progressLabel}>
            <div
              className="h-2 w-[200px] overflow-hidden rounded-full border border-border bg-foreground/[0.04]"
              aria-hidden
            >
              <div
                className="h-full rounded-full bg-foreground/[0.12] transition-all duration-300 ease-out"
                style={{ width: `${progressWidth}%` }}
              />
            </div>
          </Tooltip>
        </div>
      )}
    </div>
  );
}
