import { useEffect, useReducer, useState } from "react";
import { AllDecksList } from "@/components/all-decks-list";
import { CenteredSpinner } from "@/components/spinner";
import { useSync } from "@/lib/sync-context";
import { fetchAllDueCounts, fetchAllNoteCounts } from "@/lib/anki-fetch";
import { fetchDeckNames } from "@/lib/decks";
import type { DueCounts } from "@/lib/types";

export function DecksPage() {
  const [decks, setDecks] = useState<string[]>([]);
  const [noteCounts, setNoteCounts] = useState<Record<string, number>>({});
  const [dueCounts, setDueCounts] = useState<Record<string, DueCounts>>({});
  const [countError, setCountError] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [loading, setLoading] = useState(true);
  const { refreshedAt, registerPageLoad } = useSync();

  // While our blocking spinner is up, suppress the corner sync indicator so the
  // two never show at once.
  useEffect(() => {
    if (loading) return registerPageLoad();
  }, [loading, registerPageLoad]);

  // List edits and sync refreshes restart the same load, cancelling stale counts.
  const [revision, reload] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const deckNames = await fetchDeckNames();
        if (signal.aborted) return;
        setDecks(deckNames);
        setHasError(false);

        // Note counts need one findNotes request per deck, serialised on Anki's
        // main thread, so they can lag on a large collection. Show the list as
        // soon as the deck names land and fill counts in off the critical path;
        // rows show a placeholder until their count arrives.
        setNoteCounts({});
        setDueCounts({});
        setCountError(false);
        if (deckNames.length) {
          const unavailable = () => {
            if (!signal.aborted) setCountError(true);
          };
          fetchAllNoteCounts(deckNames, signal)
            .then((counts) => {
              if (signal.aborted) return;
              setNoteCounts(counts);
              if (deckNames.some((name) => counts[name] === undefined)) unavailable();
            })
            .catch(unavailable);
          fetchAllDueCounts(deckNames)
            .then((counts) => {
              if (!signal.aborted) setDueCounts(counts);
            })
            .catch(unavailable);
        }
      } catch {
        if (!signal.aborted) setHasError(true);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    load();
    return () => controller.abort();
    // Re-run silently on any refresh (`loading` is already false by then, so no
    // spinner) to pick up changes pulled from AnkiWeb and a day that has rolled
    // over since.
  }, [refreshedAt, revision]);

  if (loading) {
    return <CenteredSpinner />;
  }

  if (hasError) {
    return (
      <p className="text-foreground/60">
        Could not load decks. Make sure Anki is running.
      </p>
    );
  }

  return (
    <>
      {countError && (
        <p role="alert" className="mb-3 text-sm text-foreground/60">
          Some deck counts are unavailable.{" "}
          <button className="underline" onClick={reload}>Retry</button>
        </p>
      )}
      <AllDecksList
        decks={decks}
        noteCounts={noteCounts}
        dueCounts={dueCounts}
        onRefresh={reload}
      />
    </>
  );
}
