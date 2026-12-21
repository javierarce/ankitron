import { describe, it, expect, vi } from "vitest";
import {
  buildDeckTree,
  buildSubdeckTree,
  canDeleteDeck,
  compareDeckPaths,
  coveringDecks,
  deckDeleteMessage,
  deckDepth,
  deckLeaf,
  deckParent,
  deckQuery,
  formatDeckPath,
  isCardInDeck,
  isDescendantDeck,
  joinDeck,
  nextDeckToStudy,
  planDeckRename,
  renameDeck,
  studyableDecks,
  subdecksOf,
} from "./deck";

describe("deck path helpers", () => {
  it("splits a top-level deck", () => {
    expect(deckLeaf("Spanish")).toBe("Spanish");
    expect(deckParent("Spanish")).toBe("");
  });

  it("splits a nested deck at the last separator", () => {
    expect(deckLeaf("Spanish::Verbs::Irregular")).toBe("Irregular");
    expect(deckParent("Spanish::Verbs::Irregular")).toBe("Spanish::Verbs");
  });

  it("joins a parent and leaf, treating an empty parent as top level", () => {
    expect(joinDeck("", "Spanish")).toBe("Spanish");
    expect(joinDeck("French", "Verbs")).toBe("French::Verbs");
  });

  it("round-trips leaf/parent back to the original name", () => {
    for (const name of ["Spanish", "Spanish::Verbs", "a::b::c"]) {
      expect(joinDeck(deckParent(name), deckLeaf(name))).toBe(name);
    }
  });

  it("formats a path with ' / ' separators for display", () => {
    expect(formatDeckPath("Spanish")).toBe("Spanish");
    expect(formatDeckPath("Languages::Deutsch")).toBe("Languages / Deutsch");
    expect(formatDeckPath("a::b::c")).toBe("a / b / c");
  });

  it("builds a delete warning with the human path and note/subdeck counts", () => {
    expect(deckDeleteMessage("Languages::Deutsch", 42, 0)).toBe(
      "Delete “Languages / Deutsch”? This permanently removes 42 notes and cannot be undone.",
    );
    // Singular note, and subdecks are called out when present.
    expect(deckDeleteMessage("Spanish", 1, 1)).toBe(
      "Delete “Spanish” and its 1 subdeck? This permanently removes 1 note and cannot be undone.",
    );
    expect(deckDeleteMessage("Spanish", 0, 3)).toBe(
      "Delete “Spanish” and its 3 subdecks? This permanently removes 0 notes and cannot be undone.",
    );
  });

  it("warns that the Default deck is only emptied, not deleted", () => {
    expect(deckDeleteMessage("Default", 5, 0)).toBe(
      "The Default deck cannot be deleted, but this will permanently remove all 5 of its notes. This action cannot be undone.",
    );
    // Singular note reads naturally rather than "all 1 of its notes".
    expect(deckDeleteMessage("Default", 1, 0)).toBe(
      "The Default deck cannot be deleted, but this will permanently remove its 1 note. This action cannot be undone.",
    );
    // Zero notes reads naturally rather than "all 0 of its notes" — reachable if
    // the dialog opens before counts load.
    expect(deckDeleteMessage("Default", 0, 0)).toBe(
      "The Default deck cannot be deleted, and it has no notes to remove.",
    );
  });

  it("disables delete only for an empty Default deck", () => {
    // Default deck with notes: emptying it is still a real action.
    expect(canDeleteDeck("Default", 3)).toBe(true);
    // Empty Default deck: nothing to delete or empty, so disable.
    expect(canDeleteDeck("Default", 0)).toBe(false);
    // Count not loaded yet: keep it enabled rather than flicker off.
    expect(canDeleteDeck("Default", undefined)).toBe(true);
    // Ordinary decks are always deletable, empty or not.
    expect(canDeleteDeck("Spanish", 0)).toBe(true);
    expect(canDeleteDeck("Spanish", 5)).toBe(true);
  });

  it("reports nesting depth", () => {
    expect(deckDepth("Spanish")).toBe(0);
    expect(deckDepth("Spanish::Verbs")).toBe(1);
    expect(deckDepth("Spanish::Verbs::Irregular")).toBe(2);
  });

  it("orders decks as a tree, keeping subdecks under their parent", () => {
    const sorted = [
      "Spanish::Verbs",
      "French",
      "Spanish 2",
      "Spanish",
      "Spanish::Nouns",
    ].sort(compareDeckPaths);
    // "Spanish 2" is a separate top-level deck, so it must not slip between
    // "Spanish" and its subdecks.
    expect(sorted).toEqual([
      "French",
      "Spanish",
      "Spanish::Nouns",
      "Spanish::Verbs",
      "Spanish 2",
    ]);
  });
});

describe("isCardInDeck", () => {
  it("matches the exact deck", () => {
    expect(isCardInDeck("Spanish", "Spanish")).toBe(true);
  });

  it("matches a direct subdeck", () => {
    expect(isCardInDeck("Spanish::Verbs", "Spanish")).toBe(true);
  });

  it("matches a deeply nested subdeck", () => {
    expect(isCardInDeck("Spanish::Verbs::Irregular", "Spanish")).toBe(true);
  });

  it("rejects an unrelated deck", () => {
    expect(isCardInDeck("French", "Spanish")).toBe(false);
  });

  it("rejects a sibling whose name shares a prefix but is not a subdeck", () => {
    // "Spanish 2" starts with "Spanish" but is a different top-level deck.
    expect(isCardInDeck("Spanish 2", "Spanish")).toBe(false);
    expect(isCardInDeck("SpanishAdvanced", "Spanish")).toBe(false);
  });

  it("rejects the parent deck when studying a subdeck", () => {
    // Studying "Spanish::Verbs" must not pull in the parent "Spanish".
    expect(isCardInDeck("Spanish", "Spanish::Verbs")).toBe(false);
  });

  it("matches nested levels when studying a subdeck", () => {
    expect(isCardInDeck("Spanish::Verbs::Irregular", "Spanish::Verbs")).toBe(
      true,
    );
  });

  it("rejects a cousin subdeck under a different parent", () => {
    expect(isCardInDeck("French::Verbs", "Spanish")).toBe(false);
  });
});

describe("isDescendantDeck", () => {
  it("matches subdecks at any depth", () => {
    expect(isDescendantDeck("Spanish::Verbs", "Spanish")).toBe(true);
    expect(isDescendantDeck("Spanish::Verbs::Irregular", "Spanish")).toBe(true);
  });

  it("rejects the deck itself (strict descendants only)", () => {
    expect(isDescendantDeck("Spanish", "Spanish")).toBe(false);
  });

  it("rejects a sibling whose name shares a prefix but is not a subdeck", () => {
    expect(isDescendantDeck("Spanish 2", "Spanish")).toBe(false);
    expect(isDescendantDeck("SpanishAdvanced", "Spanish")).toBe(false);
  });

  it("rejects the parent of the ancestor", () => {
    expect(isDescendantDeck("Spanish", "Spanish::Verbs")).toBe(false);
  });
});

describe("subdecksOf", () => {
  const all = [
    "Spanish",
    "Spanish::Verbs",
    "Spanish::Verbs::Irregular",
    "Spanish 2",
    "French",
    "French::Verbs",
  ];

  it("returns every deck strictly below the given one, in input order", () => {
    expect(subdecksOf(all, "Spanish")).toEqual([
      "Spanish::Verbs",
      "Spanish::Verbs::Irregular",
    ]);
  });

  it("excludes the deck itself and prefix-named siblings", () => {
    expect(subdecksOf(all, "French")).toEqual(["French::Verbs"]);
    expect(subdecksOf(all, "Spanish 2")).toEqual([]);
  });
});

describe("planDeckRename", () => {
  it("renames the deck and all its subdecks", () => {
    const all = ["Spanish", "Spanish::Verbs", "Spanish::Verbs::Irregular", "French"];
    expect(planDeckRename("Spanish", "Español", all)).toEqual([
      { from: "Spanish", to: "Español" },
      { from: "Spanish::Verbs", to: "Español::Verbs" },
      { from: "Spanish::Verbs::Irregular", to: "Español::Verbs::Irregular" },
    ]);
  });

  it("ignores siblings that merely share a prefix", () => {
    const all = ["Spanish", "Spanish 2", "SpanishAdvanced"];
    expect(planDeckRename("Spanish", "Español", all)).toEqual([
      { from: "Spanish", to: "Español" },
    ]);
  });

  it("can move a deck under a new parent", () => {
    const all = ["Verbs", "Verbs::Irregular"];
    expect(planDeckRename("Verbs", "Spanish::Verbs", all)).toEqual([
      { from: "Verbs", to: "Spanish::Verbs" },
      { from: "Verbs::Irregular", to: "Spanish::Verbs::Irregular" },
    ]);
  });
});

describe("renameDeck", () => {
  /**
   * A small in-memory Anki that actually moves cards and mutates decks, so the
   * tests exercise renameDeck's algorithm end to end. deleteDecks mirrors real
   * Anki ≥ 2.1.28, which rejects cardsToo: false — guarding that regression.
   */
  function fakeAnki(opts: {
    decks: string[];
    cardsByDeck?: Record<string, number[]>;
    configByDeck?: Record<string, number>;
    afterMove?: (cards: Map<number, string>, decks: Set<string>) => void;
  }) {
    const decks = new Set(opts.decks);
    const cardDeck = new Map<number, string>();
    for (const [deck, ids] of Object.entries(opts.cardsByDeck ?? {})) {
      for (const id of ids) cardDeck.set(id, deck);
    }
    const config = new Map<string, number>(
      Object.entries(opts.configByDeck ?? {}),
    );
    const calls: { action: string; params?: Record<string, unknown> }[] = [];

    const fetch = vi.fn(
      async (action: string, params?: Record<string, unknown>) => {
        calls.push({ action, params });
        switch (action) {
          case "deckNamesAndIds":
            return Object.fromEntries([...decks].map((d, i) => [d, i + 1]));
          case "getDeckConfig":
            return { id: config.get(params!.deck as string) ?? 1 };
          case "setDeckConfigId":
            for (const d of params!.decks as string[])
              config.set(d, params!.configId as number);
            return true;
          case "createDeck":
            decks.add(params!.deck as string);
            return [...decks].indexOf(params!.deck as string) + 1;
          case "findCards": {
            const names = (params!.query as string).split(" OR ")
              .map((term) => [...decks][Number(term.slice(4)) - 1]);
            return [...cardDeck].filter(([, d]) => names.includes(d)).map(([cid]) => cid);
          }
          case "getDecks": {
            const groups: Record<string, number[]> = {};
            for (const id of params!.cards as number[]) {
              const name = cardDeck.get(id);
              if (name) (groups[name] ??= []).push(id);
            }
            return groups;
          }
          case "getDeckStats":
            return Object.fromEntries([...decks].map((name, i) => [
              i + 1, { total_in_deck: [...cardDeck.values()].filter((d) => d === name).length },
            ]));
          case "changeDeck":
            for (const id of params!.cards as number[])
              cardDeck.set(id, params!.deck as string);
            opts.afterMove?.(cardDeck, decks);
            return null;
          case "deleteDecks": {
            if (params!.cardsToo !== true)
              throw new Error("cardsToo must be true since Anki 2.1.28");
            for (const d of params!.decks as string[]) {
              decks.delete(d);
              for (const [id, dk] of cardDeck)
                if (dk === d) cardDeck.delete(id);
            }
            return null;
          }
          default:
            return undefined;
        }
      },
    );
    return {
      fetch: fetch as Parameters<typeof renameDeck>[2],
      calls,
      state: { decks, cardDeck, config },
    };
  }

  it("escapes literal names for non-destructive subtree searches", () => {
    expect(deckQuery('Q" "q::A_B*\\C')).toBe(String.raw`deck:"Q\" \"q::A\_B\*\\C"`);
  });

  it.each([{ remaining: [] }, { remaining: [22] }])("rechecks a hidden Default before deletion (%j)", async ({ remaining }) => {
    const fake = fakeAnki({ decks: ["Default", "Other"], cardsByDeck: { Default: [10] } });
    let checked = false;
    const fetch: typeof fake.fetch = async <T,>(action: string, params?: Record<string, unknown>) => {
      if (checked && action === "getDeckStats") return {} as T;
      if (checked && action === "findCards") return remaining as T;
      if (action === "changeDeck") checked = true;
      return fake.fetch<T>(action, params);
    };
    const result = renameDeck("Default", "Moved", fetch);
    if (remaining.length) await expect(result).rejects.toThrow(/empty/);
    else await expect(result).resolves.toEqual([{ from: "Default", to: "Moved" }]);
    expect(fake.calls.some((c) => c.action === "deleteDecks")).toBe(!remaining.length);
  });

  it("uses deck IDs for quoted and wildcard paths and preserves unrelated cards", async () => {
    const { fetch, state, calls } = fakeAnki({
      decks: ["Star*", 'Star*::Q" "q', "Starling"],
      cardsByDeck: { "Star*": [1], 'Star*::Q" "q': [2], Starling: [3] },
    });
    await renameDeck("Star*", "New", fetch);
    expect([...state.cardDeck.values()]).toEqual(["New", 'New::Q" "q', "Starling"]);
    expect(calls.filter((c) => c.action === "findCards").map((c) => c.params?.query))
      .toEqual(["did:1", "did:2", "did:1 OR did:2"]);
  });

  it("keeps a subtree when a new filtered card is missing from scheduler totals", async () => {
    const fake = fakeAnki({
      decks: ["Default", "Home", "Home::Child"],
      cardsByDeck: { Home: [10] },
    });
    let moved = false;
    const fetch: typeof fake.fetch = async <T,>(action: string, params?: Record<string, unknown>) => {
      if (action === "changeDeck") moved = true;
      if (moved && action === "findCards" && params?.query === "did:2 OR did:3") {
        return [99] as T;
      }
      return fake.fetch<T>(action, params);
    };
    await expect(renameDeck("Home", "New", fetch)).rejects.toThrow(/empty/);
    expect(fake.calls.some((c) => c.action === "deleteDecks")).toBe(false);
  });

  it.each(["stray card", "wrong destination", "new child"])(
    "keeps the original if verification finds a %s", async (failure) => {
      const { fetch, state, calls } = fakeAnki({
        decks: ["Original", "Other"],
        cardsByDeck: { Original: [1] },
        afterMove(cards, decks) {
          if (failure === "stray card") cards.set(2, "Original");
          if (failure === "wrong destination") cards.set(1, "Other");
          if (failure === "new child") decks.add("Original::Child");
        },
      });
      await expect(renameDeck("Original", "New", fetch)).rejects.toThrow();
      expect(state.decks.has("Original")).toBe(true);
      expect(calls.some((c) => c.action === "deleteDecks")).toBe(false);
    },
  );

  it.each(["wrong count", "reused ID", "preset failure", "foreign card", "missing final count"])(
    "never deletes the source after a %s", async (failure) => {
      const { fetch, calls } = fakeAnki({
        decks: ["Default", "Original", "Other"],
        cardsByDeck: { Original: [1], Other: [2] },
      });
      let reads = 0;
      const transport: Parameters<typeof renameDeck>[2] = async <T,>(
        action: string, params?: Record<string, unknown>,
      ) => {
        if (action === "getDeckStats" && ++reads === 2 && failure === "missing final count") return {} as T;
        if (action === "findCards" && failure === "wrong count") return [] as T;
        if (action === "findCards" && failure === "foreign card") return [2] as T;
        if (action === "createDeck" && failure === "reused ID") return 2 as T;
        if (action === "setDeckConfigId" && failure === "preset failure") return false as T;
        return fetch<T>(action, params);
      };
      await expect(renameDeck("Original", "New", transport)).rejects.toThrow();
      expect(calls.some((c) => c.action === "deleteDecks")).toBe(false);
      if (failure !== "missing final count") {
        expect(calls.some((c) => c.action === "changeDeck")).toBe(false);
      }
    },
  );

  it("recreates the deck, moves its cards, carries config, and deletes the original", async () => {
    const { fetch, calls, state } = fakeAnki({
      decks: ["Spanish", "French"],
      cardsByDeck: { Spanish: [1, 2, 3], French: [9] },
      configByDeck: { Spanish: 7 },
    });

    const plan = await renameDeck("Spanish", "Español", fetch);

    expect(plan).toEqual([{ from: "Spanish", to: "Español" }]);
    // Old gone, new exists, the unrelated deck is untouched.
    expect(state.decks.has("Spanish")).toBe(false);
    expect(state.decks.has("Español")).toBe(true);
    expect(state.decks.has("French")).toBe(true);
    // Cards moved (same IDs — not recreated) and the unrelated card stays put.
    expect(state.cardDeck.get(1)).toBe("Español");
    expect(state.cardDeck.get(3)).toBe("Español");
    expect(state.cardDeck.get(9)).toBe("French");
    // Options group carried across.
    expect(state.config.get("Español")).toBe(7);
    // And the delete took the cards too, as modern Anki requires.
    expect(calls).toContainEqual({
      action: "deleteDecks",
      params: { decks: ["Spanish"], cardsToo: true },
    });
  });

  it("carries subdecks along without flattening the hierarchy", async () => {
    const { fetch, state } = fakeAnki({
      decks: ["Spanish", "Spanish::Verbs"],
      cardsByDeck: { Spanish: [1], "Spanish::Verbs": [2] },
    });

    await renameDeck("Spanish", "Español", fetch);

    expect(state.decks.has("Spanish::Verbs")).toBe(false);
    expect(state.decks.has("Español::Verbs")).toBe(true);
    expect(state.cardDeck.get(1)).toBe("Español");
    expect(state.cardDeck.get(2)).toBe("Español::Verbs");
  });

  it("is a no-op when the name is unchanged", async () => {
    const { fetch, calls } = fakeAnki({ decks: ["Spanish"] });
    expect(await renameDeck("Spanish", "Spanish", fetch)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("rejects an empty name without touching Anki", async () => {
    const { fetch, calls } = fakeAnki({ decks: ["Spanish"] });
    await expect(renameDeck("Spanish", "  ", fetch)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it("refuses to move a deck inside itself", async () => {
    const { fetch } = fakeAnki({ decks: ["Spanish"] });
    await expect(
      renameDeck("Spanish", "Spanish::Archive", fetch),
    ).rejects.toThrow(/inside itself/);
  });

  it("refuses to merge into an existing deck and changes nothing", async () => {
    const { fetch, calls, state } = fakeAnki({
      decks: ["Spanish", "Español"],
      cardsByDeck: { Spanish: [1] },
    });
    await expect(renameDeck("Spanish", "Español", fetch)).rejects.toThrow(
      /already exists/,
    );
    // Aborted before any mutating call — both decks and the card survive.
    expect(state.decks.has("Spanish")).toBe(true);
    expect(state.cardDeck.get(1)).toBe("Spanish");
    expect(
      calls.some((c) =>
        ["createDeck", "changeDeck", "deleteDecks"].includes(c.action),
      ),
    ).toBe(false);
  });

  it("refuses a target that collides only by letter case", async () => {
    const { fetch, calls } = fakeAnki({
      decks: ["German", "spanish"],
      cardsByDeck: { German: [1] },
    });
    // "Spanish" would be the same deck as the existing "spanish" to Anki.
    await expect(renameDeck("German", "Spanish", fetch)).rejects.toThrow(
      /already exists/,
    );
    expect(
      calls.some((c) =>
        ["createDeck", "changeDeck", "deleteDecks"].includes(c.action),
      ),
    ).toBe(false);
  });

  it("treats a case-only rename of the deck itself as a no-op", async () => {
    const { fetch, calls } = fakeAnki({
      decks: ["Spanish"],
      cardsByDeck: { Spanish: [1] },
    });
    expect(await renameDeck("Spanish", "spanish", fetch)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("blocks moving a deck into its own subtree regardless of case", async () => {
    const { fetch } = fakeAnki({ decks: ["Spanish"] });
    await expect(
      renameDeck("Spanish", "spanish::Archive", fetch),
    ).rejects.toThrow(/inside itself/);
  });
});

describe("coveringDecks", () => {
  it("returns an empty list for no selection", () => {
    expect(coveringDecks([])).toEqual([]);
  });

  it("keeps disjoint subtrees, sorted as a tree", () => {
    expect(
      coveringDecks(["Spanish::Verbs", "Spanish::Nouns"]),
    ).toEqual(["Spanish::Nouns", "Spanish::Verbs"]);
  });

  it("drops a deck that is a descendant of another selected deck", () => {
    expect(
      coveringDecks(["Spanish::Verbs", "Spanish::Verbs::Irregular"]),
    ).toEqual(["Spanish::Verbs"]);
  });

  it("collapses to the root when the parent is selected with its children", () => {
    expect(
      coveringDecks(["Spanish", "Spanish::Verbs", "Spanish::Nouns"]),
    ).toEqual(["Spanish"]);
  });

  it("does not treat a similarly-named sibling as a descendant", () => {
    expect(coveringDecks(["Spanish", "Spanish 2"])).toEqual([
      "Spanish",
      "Spanish 2",
    ]);
  });

  it("dedupes repeated entries", () => {
    expect(coveringDecks(["Spanish::Verbs", "Spanish::Verbs"])).toEqual([
      "Spanish::Verbs",
    ]);
  });
});

describe("studyableDecks", () => {
  it("keeps only decks that themselves have due cards", () => {
    const due = new Set(["Spanish", "German"]);
    expect(
      studyableDecks(["Spanish", "German", "French"], (d) => due.has(d)),
    ).toEqual(["Spanish", "German"]);
  });

  it("drops a parent when a subdeck also has due cards", () => {
    const due = new Set(["Spanish", "Spanish::Verbs"]);
    expect(
      studyableDecks(["Spanish", "Spanish::Verbs"], (d) => due.has(d)),
    ).toEqual(["Spanish::Verbs"]);
  });

  it("keeps a parent whose only due subdeck it isn't (siblings without due)", () => {
    const due = new Set(["Spanish"]);
    expect(
      studyableDecks(["Spanish", "Spanish::Verbs"], (d) => due.has(d)),
    ).toEqual(["Spanish"]);
  });

  it("preserves input order", () => {
    const due = new Set(["B", "A"]);
    expect(studyableDecks(["B", "A"], (d) => due.has(d))).toEqual(["B", "A"]);
  });
});

describe("nextDeckToStudy", () => {
  it("returns null when nothing else is due", () => {
    expect(nextDeckToStudy("Spanish", [])).toBeNull();
  });

  it("excludes the finished deck and its subtree", () => {
    expect(
      nextDeckToStudy("Spanish", ["Spanish", "Spanish::Verbs"]),
    ).toBeNull();
  });

  it("prefers the next sibling in tree order", () => {
    expect(
      nextDeckToStudy("Lang::French", [
        "Lang::German",
        "Lang::Spanish",
        "Other",
      ]),
    ).toBe("Lang::German");
  });

  it("wraps to the first sibling when the finished deck sorted last", () => {
    expect(
      nextDeckToStudy("Lang::Spanish", ["Lang::French", "Lang::German"]),
    ).toBe("Lang::French");
  });

  it("prefers a sibling even when an earlier-sorting deck is due elsewhere", () => {
    expect(
      nextDeckToStudy("Lang::Spanish", ["Aardvark", "Lang::German"]),
    ).toBe("Lang::German");
  });

  it("falls back to the next due deck anywhere when no sibling is due", () => {
    expect(
      nextDeckToStudy("Lang::Spanish", ["Music", "Zebra"]),
    ).toBe("Music");
  });

  it("wraps to the first due deck when none sort after the finished deck", () => {
    expect(nextDeckToStudy("Zebra", ["Apple", "Music"])).toBe("Apple");
  });

  it("treats top-level decks as siblings of one another", () => {
    expect(nextDeckToStudy("French", ["German", "Spanish"])).toBe("German");
  });
});

describe("buildDeckTree", () => {
  it("nests subdecks under their parents in tree order", () => {
    const tree = buildDeckTree(["Spanish::Verbs", "French", "Spanish"]);
    expect(tree.map((n) => n.fullName)).toEqual(["French", "Spanish"]);
    expect(tree[1].children.map((n) => n.fullName)).toEqual(["Spanish::Verbs"]);
    expect(tree[1].children[0].name).toBe("Verbs");
  });

  it("creates missing ancestors implicitly", () => {
    const tree = buildDeckTree(["Spanish::Verbs::Irregular"]);
    expect(tree).toHaveLength(1);
    expect(tree[0].fullName).toBe("Spanish");
    expect(tree[0].children[0].fullName).toBe("Spanish::Verbs");
    expect(tree[0].children[0].children[0].fullName).toBe(
      "Spanish::Verbs::Irregular",
    );
  });

  it("keeps a similarly-named sibling out of the subtree", () => {
    const tree = buildDeckTree(["Spanish", "Spanish 2", "Spanish::Verbs"]);
    expect(tree.map((n) => n.fullName)).toEqual(["Spanish", "Spanish 2"]);
    expect(tree[0].children.map((n) => n.fullName)).toEqual(["Spanish::Verbs"]);
    expect(tree[1].children).toEqual([]);
  });
});

describe("buildSubdeckTree", () => {
  it("roots the tree at the deck itself, not a synthesised ancestor", () => {
    const root = buildSubdeckTree("Languages::Spanish", [
      "Languages::Spanish::Verbs",
      "Languages::Spanish::Verbs::Irregular",
    ]);
    expect(root.fullName).toBe("Languages::Spanish");
    expect(root.name).toBe("Spanish");
    expect(root.children.map((n) => n.fullName)).toEqual([
      "Languages::Spanish::Verbs",
    ]);
    expect(root.children[0].children.map((n) => n.fullName)).toEqual([
      "Languages::Spanish::Verbs::Irregular",
    ]);
  });

  it("orders siblings as a tree and uses leaf names", () => {
    const root = buildSubdeckTree("A", ["A::Zebra", "A::Bird", "A::Bird::Egg"]);
    expect(root.children.map((n) => n.name)).toEqual(["Bird", "Zebra"]);
    expect(root.children[0].children[0].name).toBe("Egg");
  });

  it("returns a bare root when there are no subdecks", () => {
    const root = buildSubdeckTree("Spanish", []);
    expect(root.fullName).toBe("Spanish");
    expect(root.children).toEqual([]);
  });
});
