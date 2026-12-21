import { useEffect, useState } from "react";
import { AnkiConnectionError } from "@/components/anki-connection-error";
import { DeckList } from "@/components/deck-list";
import { EmptyCollection } from "@/components/empty-collection";
import { FullScreenSpinner } from "@/components/full-screen-spinner";
import { CenteredSpinner } from "@/components/spinner";
import { StudySummary } from "@/components/study-summary";
import { useSync } from "@/lib/sync-context";
import { fetchAllDueCounts, isCollectionEmpty } from "@/lib/anki-fetch";
import { fetchDeckNames } from "@/lib/decks";
import { fetchTodayStudyStats } from "@/lib/stats/today";
import type { DueCounts, StudyStats } from "@/lib/types";

// The first home load of a session happens during app startup, right after the
// layout's "Starting Anki…" spinner — so it reuses that same full-screen
// spinner to read as one continuous launch. Later visits to this tab use a
// lightweight in-content spinner instead of re-covering the whole app chrome.
let hasLoadedOnce = false;

export function HomePage() {
  const [decks, setDecks] = useState<string[]>([]);
  const [dueCounts, setDueCounts] = useState<Record<string, DueCounts>>({});
  const [studyStats, setStudyStats] = useState<StudyStats | null>(null);
  const [collectionEmpty, setCollectionEmpty] = useState(false);
  const [failure, setFailure] = useState<"decks" | "counts" | null>(null);
  const [loading, setLoading] = useState(true);
  const [isFirstLoad] = useState(() => !hasLoadedOnce);
  // Bumped after the user adds their first card from the onboarding screen, to
  // re-run the loader and drop out of the empty state into the deck view.
  const [refreshTick, setRefreshTick] = useState(0);
  const { refreshedAt, registerPageLoad } = useSync();

  // While our blocking spinner is up, suppress the corner sync indicator so the
  // two never show at once.
  useEffect(() => {
    if (loading) return registerPageLoad();
  }, [loading, registerPageLoad]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      let stage: "decks" | "counts" = "decks";
      try {
        const deckNames = await fetchDeckNames();
        if (cancelled) return;
        stage = "counts";

        let counts: Record<string, DueCounts> = {};
        if (deckNames.length > 0) {
          // Today's-study summary is non-critical and still costs one
          // cardReviews request per deck — the last per-deck fan-out. Fire it
          // off but don't await it, so the spinner clears as soon as the
          // (batched) due counts land; the footer pops in when it's ready.
          fetchTodayStudyStats(deckNames)
            .then((stats) => {
              if (!cancelled) setStudyStats(stats);
            })
            .catch(() => {
              // Non-critical — leave the summary hidden rather than failing.
            });

          counts = await fetchAllDueCounts(deckNames);
          if (cancelled) return;
        }

        // Deleting the last note can return a previously active collection
        // to onboarding. Recheck whenever the queue is genuinely empty.
        const nothingDue = Object.values(counts).every(
          (c) => c.new + c.learn + c.review === 0,
        );
        const empty = nothingDue && await isCollectionEmpty();
        if (cancelled) return;
        setDecks(deckNames);
        setDueCounts(counts);
        setCollectionEmpty(empty);
        setFailure(null);
      } catch (err) {
        console.error("Home page load failed:", err);
        if (!cancelled) setFailure(stage);
      } finally {
        if (!cancelled) setLoading(false);
        hasLoadedOnce = true;
      }
    }

    load();
    return () => {
      cancelled = true;
    };
    // Re-run silently on any refresh (`loading` is already false by then, so no
    // spinner) to pick up cards pulled from AnkiWeb and a day that has rolled
    // over since — or when the user adds their first card from the onboarding
    // screen (refreshTick).
  }, [refreshedAt, refreshTick]);

  if (loading) {
    // Boot load: keep the launch spinner up. Later visits: a small in-content
    // spinner so the tab doesn't blank out the whole app on every navigation.
    return isFirstLoad ? (
      <FullScreenSpinner label="Starting Anki…" />
    ) : (
      <CenteredSpinner />
    );
  }

  // A fetch failed after startup — most often the user quit Anki mid-session.
  if (failure === "decks") return <AnkiConnectionError reason="unreachable" />;
  if (failure === "counts") {
    return (
      <div role="alert" className="text-center text-foreground/60">
        Couldn’t load card counts.{" "}
        <button className="underline" onClick={() => {
          setLoading(true);
          setRefreshTick((t) => t + 1);
        }}>Retry</button>
      </div>
    );
  }
  if (collectionEmpty) {
    // Add the first card to Anki's stock "Default" deck when it's present,
    // falling back to whatever deck exists so this never targets a missing one.
    const firstCardDeck = decks.includes("Default")
      ? "Default"
      : decks[0] ?? "Default";
    return (
      <EmptyCollection
        deckName={firstCardDeck}
        decks={decks}
        onCardAdded={() => setRefreshTick((t) => t + 1)}
      />
    );
  }
  return (
    <>
      <DeckList decks={decks} dueCounts={dueCounts} />
      <StudySummary stats={studyStats} />
    </>
  );
}
