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
        if (deckNames.length === 0) {
          setNoteCounts({});
          setDueCounts({});
        } else {
          fetchAllNoteCounts(deckNames, signal)
            .then((counts) => {
              if (!signal.aborted) setNoteCounts(counts);
            })
            .catch(() => {
              // Counts are non-critical — leave the placeholders in place.
            });
          // Due counts only gate the row menu's Study action, so fetch them off
          // the critical path too; until they land, Study stays enabled. Opt
          // into throwOnError so a stats failure leaves dueCounts empty (Study
          // stays enabled) rather than all-zero (which would disable it on
          // every row).
          fetchAllDueCounts(deckNames, { throwOnError: true })
            .then((counts) => {
              if (!signal.aborted) setDueCounts(counts);
            })
            .catch(() => {
              // Non-critical — leave Study enabled.
              if (!signal.aborted) setDueCounts({});
            });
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
    <AllDecksList
      decks={decks}
      noteCounts={noteCounts}
      dueCounts={dueCounts}
      onRefresh={reload}
    />
  );
}
