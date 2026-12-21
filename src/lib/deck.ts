/**
 * True when a card's home deck falls within the deck being studied — the same
 * deck or one of its subdecks. Anki uses "::" as the hierarchy separator, so a
 * session for "Spanish" includes "Spanish::Verbs" but not "French", a parent
 * like "Spanish"'s own parent, or a similarly-named deck such as "Spanish 2".
 */
export function isCardInDeck(cardDeck: string, studyDeck: string): boolean {
  return cardDeck === studyDeck || isDescendantDeck(cardDeck, studyDeck);
}

/** True when `deck` sits strictly below `ancestor` in the hierarchy — a
 * subdeck at any depth, never the deck itself. */
export function isDescendantDeck(deck: string, ancestor: string): boolean {
  return deck.startsWith(ancestor + "::");
}

/** The decks in `allDeckNames` nested under `deck` (at any depth), in the
 * order given. */
export function subdecksOf(allDeckNames: string[], deck: string): string[] {
  return allDeckNames.filter((d) => isDescendantDeck(d, deck));
}

/** The deck's own name — the segment after the last "::" (or the whole name). */
export function deckLeaf(name: string): string {
  const i = name.lastIndexOf("::");
  return i === -1 ? name : name.slice(i + 2);
}

/** The parent path — everything before the last "::", or "" for a top-level deck. */
export function deckParent(name: string): string {
  const i = name.lastIndexOf("::");
  return i === -1 ? "" : name.slice(0, i);
}

/** Join a parent path and a leaf into a full deck name ("" parent → top level). */
export function joinDeck(parent: string, leaf: string): string {
  return parent ? `${parent}::${leaf}` : leaf;
}

/** Nesting depth — 0 for a top-level deck, 1 for its subdeck, and so on. */
export function deckDepth(name: string): number {
  return name.split("::").length - 1;
}

/** Render a deck path for humans: "Languages::Deutsch" → "Languages / Deutsch". */
export function formatDeckPath(name: string): string {
  return name.split("::").join(" / ");
}

/**
 * A segment's label, split into a dimmed parent path and the highlighted leaf,
 * relative to the deck being viewed: the deck itself is just its own leaf
 * ("Spanish"), and a subdeck shows the path beneath it
 * ("Spanish::Verbs::Irregular" → prefix "Verbs / ", leaf "Irregular").
 */
export function segmentLabelParts(
  deck: string,
  parent: string,
): { prefix: string | null; leaf: string } {
  const rel = deck === parent ? deckLeaf(parent) : deck.slice(parent.length + 2);
  const parts = rel.split("::");
  const leaf = parts[parts.length - 1];
  const prefix = parts.length > 1 ? parts.slice(0, -1).join(" / ") + " / " : null;
  return { prefix, leaf };
}

/** Anki's built-in deck. Special-cased by name (Anki has no isDefault flag). */
export function isDefaultDeck(name: string): boolean {
  return name === "Default";
}

/**
 * Whether "delete" does anything for a deck. Anki never removes the Default deck
 * itself — deleting it only clears its notes — so an empty Default deck has
 * nothing to act on and the delete affordance should be disabled. A note count
 * of undefined means "not loaded yet"; treat that as deletable to avoid
 * flickering the control off before the count arrives.
 */
export function canDeleteDeck(
  name: string,
  noteCount: number | undefined,
): boolean {
  return !(isDefaultDeck(name) && noteCount === 0);
}

/**
 * The confirmation wording for deleting a deck. Centralised so every entry point
 * (the decks list, a deck's Danger Zone, …) warns with the same human-readable
 * path and the same note/subdeck counts rather than drifting into bespoke copy.
 */
export function deckDeleteMessage(
  name: string,
  noteCount: number,
  subdeckCount: number,
): string {
  const notes = `${noteCount} ${noteCount === 1 ? "note" : "notes"}`;
  // Anki can't delete the Default deck itself — it stays and is only emptied —
  // so warn about the notes being removed rather than the deck being deleted.
  if (isDefaultDeck(name)) {
    // An empty Default deck has nothing to act on. The delete control is
    // normally disabled in this state, but the counts can still be unloaded when
    // the dialog opens, so word it sensibly rather than "all 0 of its notes".
    if (noteCount === 0) {
      return "The Default deck cannot be deleted, and it has no notes to remove.";
    }
    const removed =
      noteCount === 1 ? "its 1 note" : `all ${noteCount} of its notes`;
    return `The Default deck cannot be deleted, but this will permanently remove ${removed}. This action cannot be undone.`;
  }
  const subdecks =
    subdeckCount > 0
      ? ` and its ${subdeckCount} ${subdeckCount === 1 ? "subdeck" : "subdecks"}`
      : "";
  return `Delete “${formatDeckPath(name)}”${subdecks}? This permanently removes ${notes} and cannot be undone.`;
}

/**
 * Order decks as a tree: each deck immediately precedes its own subdecks, and
 * siblings sort alphabetically. Comparing whole names alphabetically gets this
 * wrong (e.g. "Spanish 2" would fall between "Spanish" and "Spanish::Verbs"),
 * so compare segment by segment instead.
 */
export function compareDeckPaths(a: string, b: string): number {
  const as = a.split("::");
  const bs = b.split("::");
  const n = Math.min(as.length, bs.length);
  for (let i = 0; i < n; i++) {
    const c = as[i].localeCompare(bs[i]);
    if (c !== 0) return c;
  }
  return as.length - bs.length;
}

/**
 * The minimal set of decks whose subtrees cover `selected`, dropping any deck
 * that is a descendant of another selected deck. Studying a deck already pulls
 * in its whole subtree (Anki reviews descendants too), so keeping a child
 * alongside its ancestor would study those cards twice and double-count the
 * queue. The result is a set of disjoint subtrees, sorted as a tree.
 */
export function coveringDecks(selected: string[]): string[] {
  const unique = [...new Set(selected)];
  return unique
    .filter((d) => !unique.some((other) => other !== d && isCardInDeck(d, other)))
    .sort(compareDeckPaths);
}

/**
 * The leaf-most decks with due cards: a deck is kept only when it has due cards
 * and none of its subdecks do. Studying a deck reviews its whole subtree, so a
 * parent listed alongside a due child would study those cards twice; keeping the
 * child alone gives the minimal set of distinct study targets. `hasDue` reports
 * whether a deck itself has cards due. Order follows the input.
 */
export function studyableDecks(
  decks: string[],
  hasDue: (deck: string) => boolean,
): string[] {
  return decks.filter((d) => {
    if (!hasDue(d)) return false;
    return !decks.some((other) => isDescendantDeck(other, d) && hasDue(other));
  });
}

/**
 * The deck to study next after finishing `finishedDeck`, chosen from the decks
 * that still have cards due (`dueDecks`, e.g. from studyableDecks). Prefers a
 * sibling — a deck sharing the same parent — so finishing one deck in a group
 * flows into the next; falling back to the next due deck anywhere. "Next" means
 * the following deck in tree order (compareDeckPaths), wrapping to the first
 * when the finished deck sorted last. The finished deck and its subtree are
 * excluded — their cards were just reviewed. Returns null when nothing is due.
 */
export function nextDeckToStudy(
  finishedDeck: string,
  dueDecks: string[],
): string | null {
  const candidates = dueDecks
    .filter((d) => !isCardInDeck(d, finishedDeck))
    .sort(compareDeckPaths);
  if (candidates.length === 0) return null;

  const parent = deckParent(finishedDeck);
  const siblings = candidates.filter((d) => deckParent(d) === parent);
  const pool = siblings.length > 0 ? siblings : candidates;
  return pool.find((d) => compareDeckPaths(d, finishedDeck) > 0) ?? pool[0];
}

/** One node of the deck hierarchy: leaf name, full "::" path, and subdecks. */
export interface DeckNode {
  name: string;
  fullName: string;
  children: DeckNode[];
}

/**
 * Build a tree from "::"-separated deck paths. Sorted by compareDeckPaths so
 * parents precede children and siblings are alphabetical; missing ancestors are
 * created implicitly (Anki normally lists them, but stay robust if not).
 */
export function buildDeckTree(decks: string[]): DeckNode[] {
  const roots: DeckNode[] = [];
  const byFull = new Map<string, DeckNode>();
  for (const deck of [...decks].sort(compareDeckPaths)) {
    const parts = deck.split("::");
    let parentFull = "";
    for (let i = 0; i < parts.length; i++) {
      const fullName = parts.slice(0, i + 1).join("::");
      if (!byFull.has(fullName)) {
        const node: DeckNode = { name: parts[i], fullName, children: [] };
        byFull.set(fullName, node);
        if (i === 0) roots.push(node);
        else byFull.get(parentFull)!.children.push(node);
      }
      parentFull = fullName;
    }
  }
  return roots;
}

/**
 * Build the subtree rooted exactly at `root`, from its descendant deck names.
 * Unlike buildDeckTree, the returned node's fullName is `root` itself (never a
 * synthesised ancestor), so a nested deck like "Languages::Spanish" yields a
 * tree rooted at "Languages::Spanish" rather than at "Languages". `subdecks`
 * must all sit under `root` (as subdecksOf guarantees); children are sorted so
 * parents precede children and siblings are alphabetical.
 */
export function buildSubdeckTree(root: string, subdecks: string[]): DeckNode {
  const node: DeckNode = { name: deckLeaf(root), fullName: root, children: [] };
  const byFull = new Map<string, DeckNode>([[root, node]]);
  const rootDepth = root.split("::").length;
  for (const deck of [...subdecks].sort(compareDeckPaths)) {
    const parts = deck.split("::");
    for (let i = rootDepth; i < parts.length; i++) {
      const fullName = parts.slice(0, i + 1).join("::");
      if (!byFull.has(fullName)) {
        const child: DeckNode = { name: parts[i], fullName, children: [] };
        byFull.set(fullName, child);
        // Skip a subdeck whose ancestor chain doesn't lead back to the root
        // rather than dereferencing a missing parent — a transient
        // root/subdecks mismatch shouldn't crash the whole tree.
        byFull.get(parts.slice(0, i).join("::"))?.children.push(child);
      }
    }
  }
  return node;
}

/** A single deck's old → new name as part of a rename. */
export interface DeckRename {
  from: string;
  to: string;
}

/**
 * Build the from → to mapping for renaming `oldName` to `newName`. Anki keys
 * decks by their "::" path, so renaming a deck means renaming the deck *and*
 * every subdeck beneath it (e.g. renaming "Spanish" must also carry
 * "Spanish::Verbs" → "<new>::Verbs"). Returns one entry per affected deck.
 */
export function planDeckRename(
  oldName: string,
  newName: string,
  allDecks: string[],
): DeckRename[] {
  return allDecks
    .filter((d) => isCardInDeck(d, oldName))
    .map((d) => ({ from: d, to: newName + d.slice(oldName.length) }));
}

/** Quote a deck path for Anki search. Use deckScope for user-selected decks. */
export function deckQuery(name: string): string {
  return `deck:"${name.replace(/[\\"*_]/g, "\\$&")}"`;
}

type AnkiFetch = <T = unknown>(
  action: string,
  params?: Record<string, unknown>,
) => Promise<T>;

/** Quoting cannot turn Anki's special deck operators into literal paths.
 * Resolve only those two names via IDs, keeping ordinary searches local. */
export function deckScope(name: string, fetch: AnkiFetch): string | Promise<string> {
  if (!/^(current|filtered)$/i.test(name)) return deckQuery(name);
  return fetch<Record<string, number>>("deckNamesAndIds").then((names) => {
    const ids = Object.entries(names)
      .filter(([path]) => isCardInDeck(path, name))
      .map(([, id]) => id);
    if (!Object.hasOwn(names, name) || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new Error("Couldn’t verify this deck.");
    }
    return "(" + ids.map((id) => `did:${id}`).join(" OR ") + ")";
  });
}

/**
 * Rename a deck (and its subdecks). AnkiConnect has no renameDeck action and a
 * deck's identity is its "::" name path, so we emulate it: recreate each deck
 * under the new path, move its cards over, carry its options group across, then
 * delete the originals without their cards. Returns the from → to mapping so the
 * caller can migrate any per-deck client state (e.g. language settings).
 */
export async function renameDeck(
  oldName: string,
  newName: string,
  ankiFetch: AnkiFetch,
): Promise<DeckRename[]> {
  const trimmed = newName.trim();
  if (!trimmed) throw new Error("Enter a new deck name.");
  // Anki matches deck names case-insensitively, so all comparisons below do too.
  const lowerOld = oldName.toLowerCase();
  const lowerNew = trimmed.toLowerCase();
  // A pure case change can't be done through this create/move/delete emulation:
  // createDeck would return the existing deck (Anki dedupes by lowercased name),
  // and the final delete would then take its cards with it. Treat it as a no-op.
  if (lowerNew === lowerOld) return [];
  // Renaming into one's own subtree would make deleteDecks remove the just-
  // created target, so block it (Anki forbids this too).
  if (lowerNew.startsWith(lowerOld + "::")) {
    throw new Error("A deck can't be moved inside itself.");
  }

  const namesAndIds = await ankiFetch<Record<string, number>>("deckNamesAndIds");
  const allDecks = Object.keys(namesAndIds);
  if (!allDecks.includes(oldName)) {
    throw new Error(`Deck "${oldName}" no longer exists.`);
  }

  const plan = planDeckRename(oldName, trimmed, allDecks);
  const movingLower = new Set(plan.map((p) => p.from.toLowerCase()));
  for (const { to } of plan) {
    // Merging into an existing deck is almost never intended; refuse rather than
    // silently fold two decks together. Match case-insensitively so "Spanish"
    // can't collide with an existing "spanish".
    const clash = allDecks.find(
      (d) => d.toLowerCase() === to.toLowerCase() && !movingLower.has(d.toLowerCase()),
    );
    if (clash) {
      throw new Error(`A deck named "${clash}" already exists.`);
    }
  }

  // did: selects the direct members of one deck without interpreting any
  // search syntax in its name. Check all source data before the first write.
  const sources = plan.map(({ from }) => from);
  const counts = await deckTotals(sources, ankiFetch);
  const moves = [];
  for (const { from, to } of plan) {
    const sourceId = namesAndIds[from];
    if (!Number.isSafeInteger(sourceId) || sourceId <= 0) {
      throw new Error(`Invalid deck ID for "${from}".`);
    }
    const cards = await ankiFetch<number[]>("findCards", {
      query: `did:${sourceId}`,
    });
    const hiddenEmpty = sourceId === 1 && counts[sourceId] === undefined && cards.length === 0;
    if (!hiddenEmpty && cards.length !== counts[sourceId]?.total_in_deck) {
      throw new Error(`Couldn't verify the card count for "${from}".`);
    }
    const config = await ankiFetch<{ id: number }>("getDeckConfig", { deck: from });
    if (!Number.isSafeInteger(config?.id)) {
      throw new Error(`Couldn't read the options for "${from}".`);
    }
    moves.push({ from, to, cards, configId: config.id });
  }

  // Set up the whole destination before moving any cards. Anki can
  // normalize a new name to an existing deck even after our name checks.
  const usedIds = new Set(Object.values(namesAndIds));
  const targets = new Map<string, number>();
  for (const { to, configId } of moves) {
    const id = await ankiFetch<number>("createDeck", { deck: to });
    if (!Number.isSafeInteger(id) || id <= 0 || usedIds.has(id)) {
      throw new Error(`Couldn't create a separate deck for "${to}".`);
    }
    usedIds.add(id);
    targets.set(to, id);
    const configured = await ankiFetch<boolean>("setDeckConfigId", {
      decks: [to], configId,
    });
    if (configured !== true) throw new Error(`Couldn't copy the options to "${to}".`);
  }

  for (const { from, to, cards } of moves) {
    if (!cards.length) continue;
    await verifyCardDeck(cards, from, ankiFetch);
    await ankiFetch("changeDeck", { cards, deck: to });
  }

  // deleteDecks also deletes cards and newly added descendants. Fail closed
  // if any card went elsewhere, either subtree changed, or a count is missing.
  for (const { to, cards } of moves) {
    await verifyCardDeck(cards, to, ankiFetch);
  }
  const live = await ankiFetch<Record<string, number>>("deckNamesAndIds");
  if (
    Object.keys(live).filter((name) => isCardInDeck(name, oldName)).length !== sources.length ||
    plan.some(({ from, to }) => live[from] !== namesAndIds[from] || live[to] !== targets.get(to))
  ) {
    throw new Error("Decks changed during the move. Check both decks.");
  }
  const remaining = await deckTotals(sources, ankiFetch);
  const sourceIds = sources.map((name) => live[name]);
  for (const id of sourceIds) {
    // The scheduler drops the built-in deck as soon as its last card moves.
    if (id === 1 && remaining[id] === undefined) continue;
    if (remaining[id]?.total_in_deck !== 0) {
      throw new Error("Couldn't verify that the original decks are empty. Check both decks.");
    }
  }
  // A filtered card still belongs to its home deck for deletion, even when
  // the scheduler reports zero. Check all original IDs immediately before
  // deletion, including any cards that arrived since the initial inventory.
  for (const query of deckIdQueries(sourceIds)) {
    const cards = await ankiFetch<number[]>("findCards", { query });
    if (!Array.isArray(cards) || cards.length !== 0) {
      throw new Error("Couldn't verify that the original decks are empty. Check both decks.");
    }
  }
  await ankiFetch("deleteDecks", {
    decks: sources,
    cardsToo: true,
  });

  return plan;
}

/** Bound search depth when inspecting large subtrees by their verified IDs. */
export function* deckIdQueries(ids: number[]) {
  for (let i = 0; i < ids.length; i += 100) {
    yield ids.slice(i, i + 100).map((id) => `did:${id}`).join(" OR ");
  }
}

function deckTotals(decks: string[], ankiFetch: AnkiFetch) {
  return ankiFetch<Record<string, { total_in_deck: number }>>("getDeckStats", { decks });
}

async function verifyCardDeck(cards: number[], deck: string, ankiFetch: AnkiFetch) {
  if (cards.length === 0) return;
  const groups = await ankiFetch<Record<string, number[]>>("getDecks", { cards });
  const found = new Set(groups[deck]);
  if (Object.keys(groups).length !== 1 || found.size !== cards.length ||
      cards.some((id) => !found.has(id))) {
    throw new Error(`Couldn't verify card placement in "${deck}". Check both decks.`);
  }
}
