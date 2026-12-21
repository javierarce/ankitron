import { useEffect, useState } from "react";
import { ModalDialog } from "./modal-dialog";
import { canDeleteDeck, deckDeleteMessage, isDefaultDeck } from "@/lib/deck";
import { deleteDecks, inspectDeckDeletion } from "@/lib/decks";

interface DeleteDeckDialogProps {
  deckName: string;
  onCancel: () => void;
  onDeleted: () => void;
}

type Target = Awaited<ReturnType<typeof inspectDeckDeletion>>;

export function DeleteDeckDialog({
  deckName,
  onCancel,
  onDeleted,
}: DeleteDeckDialogProps) {
  const [target, setTarget] = useState<Target | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const isDefault = isDefaultDeck(deckName);

  useEffect(() => {
    let cancelled = false;
    inspectDeckDeletion(deckName)
      .then((value) => {
        if (!cancelled) setTarget(value);
      })
      .catch(() => {
        if (!cancelled) setError("Couldn’t verify the deck and its notes.");
      });
    return () => { cancelled = true; };
  }, [deckName, attempt]);

  async function handleDelete() {
    if (!target || deleting || !canDeleteDeck(deckName, target.noteCount)) return;
    setDeleting(true);
    try {
      const current = await inspectDeckDeletion(deckName);
      if (current.signature !== target.signature) {
        setTarget(current);
        setError("The deck changed. Review the updated details before confirming.");
        return;
      }
      await deleteDecks([deckName], { cardsToo: true });
      onDeleted();
    } catch {
      // The write may have reached Anki. Retry only the inspection.
      setTarget(null);
      setError("Couldn’t confirm deletion. Check the deck again before continuing.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <ModalDialog
      title={isDefault ? "Empty Default Deck" : "Delete Deck"}
      width="sm"
      busy={deleting}
      onClose={onCancel}
      footer={{
        confirmLabel: isDefault ? "Remove Notes" : "Delete",
        busyLabel: "Deleting…",
        confirmDanger: true,
        confirmDisabled: !target || !canDeleteDeck(deckName, target.noteCount),
        onConfirm: handleDelete,
      }}
    >
      <div className="space-y-2 text-sm text-foreground/70">
        {target && <p>{deckDeleteMessage(deckName, target.noteCount, target.subdeckCount)}</p>}
        {!target && !error && <p>Checking deck contents…</p>}
        {error && <p role="alert" className="text-red-500">{error}</p>}
        {!target && error && (
          <button className="underline" onClick={() => {
            setError(null);
            setAttempt((n) => n + 1);
          }}>Retry</button>
        )}
      </div>
    </ModalDialog>
  );
}
