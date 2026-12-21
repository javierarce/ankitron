import { deferred } from "@/test/deferred";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fetchCardFlags } from "./flags";
import {
  ankiFetch,
  ankiMulti,
  fetchDueCount,
  fetchAllDueCounts,
  fetchAllNoteCounts,
  syncCollection,
} from "./anki-fetch";

describe("ankiFetch", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("sends a POST to /api/anki", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: ["Default"], error: null })),
    );

    const result = await ankiFetch<string[]>("deckNames");

    expect(result).toEqual(["Default"]);
    expect(mockFetch).toHaveBeenCalledOnce();
    const [url, opts] = mockFetch.mock.calls[0];
    expect(url).toBe("/api/anki");
    expect(opts?.method).toBe("POST");
    expect(JSON.parse(opts?.body as string)).toEqual({
      action: "deckNames",
      version: 6,
    });
  });

  it("passes params in the request body", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: 42, error: null })),
    );

    await ankiFetch("createDeck", { deck: "Test" });

    const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string);
    expect(body).toEqual({
      action: "createDeck",
      version: 6,
      params: { deck: "Test" },
    });
  });

  it("keeps a burst of media requests below AnkiConnect’s backlog even after errors", async () => {
    let active = 0;
    let peak = 0;
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockImplementation(async (_, opts) => {
      const { filename } = JSON.parse(opts?.body as string).params;
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      if (filename === "0.svg") throw new Error("connection reset");
      return Response.json({ result: filename, error: null });
    });

    const files = Array.from({ length: 10 }, (_, i) => `${i}.svg`);
    const results = await Promise.all(
      files.map((filename) =>
        ankiFetch("retrieveMediaFile", { filename }).catch(() => null),
      ),
    );

    expect(peak).toBeLessThan(5);
    expect(mockFetch).toHaveBeenCalledTimes(files.length);
    expect(results).toEqual([null, ...files.slice(1)]);
  });

  it("uses one connection for all seven flag searches before loading review media", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValueOnce(Response.json({
      result: Array.from({ length: 7 }, (_, i) => ({
        result: i === 2 ? [42, 99] : [],
        error: null,
      })),
      error: null,
    }));

    expect(await fetchCardFlags([42])).toEqual(new Map([[42, 3]]));
    expect(mockFetch).toHaveBeenCalledOnce();
    const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string);
    expect(body.action).toBe("multi");
    expect(body.params.actions).toHaveLength(7);
  });

  it("throws when AnkiConnect returns an error", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: null, error: "deck not found" })),
    );

    await expect(ankiFetch("deckNames")).rejects.toThrow("deck not found");
  });
});

describe("ankiMulti", () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** The envelope shape captured from a live AnkiConnect (version 6). */
  const respond = (body: unknown) =>
    vi
      .mocked(globalThis.fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify(body)));

  it("batches the actions into one request, stamping each with version 6", async () => {
    respond({ result: [{ result: [1, 2], error: null }], error: null });

    await ankiMulti<number[]>([{ action: "findCards", params: { query: "x" } }]);

    const body = JSON.parse(
      vi.mocked(globalThis.fetch).mock.calls[0][1]?.body as string,
    );
    expect(body.action).toBe("multi");
    expect(body.params.actions).toEqual([
      { action: "findCards", params: { query: "x" }, version: 6 },
    ]);
  });

  // The trap this helper exists for: `multi` gives every sub-action its own
  // {result, error} envelope. Reading the array as bare results misreads all
  // of them — and does so silently.
  it("unwraps each sub-action's own result envelope", async () => {
    respond({
      result: [
        { result: [1, 2, 3], error: null },
        { result: [], error: null },
      ],
      error: null,
    });

    const outcomes = await ankiMulti<number[]>([
      { action: "findCards", params: { query: "a" } },
      { action: "findCards", params: { query: "b" } },
    ]);

    expect(outcomes).toEqual([
      { ok: true, value: [1, 2, 3] },
      { ok: true, value: [] },
    ]);
  });

  // A failed sub-action is reported in-band; the request itself still resolves.
  it("reports a failed sub-action without rejecting the batch", async () => {
    respond({
      result: [
        { result: [7], error: null },
        { result: null, error: "Invalid search: expected a whole number" },
      ],
      error: null,
    });

    const outcomes = await ankiMulti<number[]>([
      { action: "findCards", params: { query: "ok" } },
      { action: "findCards", params: { query: "bad" } },
    ]);

    expect(outcomes[0]).toEqual({ ok: true, value: [7] });
    expect(outcomes[1].ok).toBe(false);
  });

  it("treats a malformed entry as a failure rather than trusting it", async () => {
    respond({ result: ["not an envelope"], error: null });

    const [outcome] = await ankiMulti<number[]>([{ action: "findCards" }]);

    expect(outcome.ok).toBe(false);
  });

  it("skips the round trip entirely for an empty batch", async () => {
    expect(await ankiMulti([])).toEqual([]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("syncCollection", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("resolves when AnkiConnect reports a successful sync", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ result: null, error: null })),
    );

    await expect(syncCollection()).resolves.toBeUndefined();
  });

  it("rethrows a full-sync refusal as an actionable message", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: null,
          error: "Sync status 2 not one of [0, 1]",
        }),
      ),
    );

    // Capture the single call's error so both assertions check the same
    // rejection: the opaque AnkiConnect wording is replaced with something the
    // user can act on, and the raw status text is not leaked through.
    const error = await syncCollection().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/full sync is required/i);
    expect((error as Error).message).not.toMatch(/Sync status/);
    // The original refusal is preserved as the cause for debugging.
    expect((error as Error).cause).toBeInstanceOf(Error);
  });

  it("passes other sync failures through unchanged", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          result: null,
          error: "sync: not currently authenticated",
        }),
      ),
    );

    await expect(syncCollection()).rejects.toThrow(
      "sync: not currently authenticated",
    );
  });
});

describe("fetchDueCount", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns due counts from a single-deck getDeckStats call", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            "123": { deck_id: 123, name: "Verbs", new_count: 5, learn_count: 3, review_count: 10 },
          },
          error: null,
        }),
      ),
    );

    const due = await fetchDueCount("Spanish::Verbs");
    expect(due).toEqual({ new: 5, learn: 3, review: 10 });
  });

  it("rejects when the request fails", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockRejectedValueOnce(new Error("network error"));

    await expect(fetchDueCount("Missing")).rejects.toThrow("network error");
  });
});

describe("fetchAllDueCounts", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("maps batched getDeckStats back to full deck names via deck ids", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    // One batched getDeckStats (keyed by id, leaf names) + one deckNamesAndIds.
    mockFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              "1": { deck_id: 1, name: "Spanish", new_count: 10, learn_count: 0, review_count: 5 },
              "2": { deck_id: 2, name: "Verbs", new_count: 3, learn_count: 1, review_count: 2 },
            },
            error: null,
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: { Spanish: 1, "Spanish::Verbs": 2 },
            error: null,
          }),
        ),
      );

    const counts = await fetchAllDueCounts(["Spanish", "Spanish::Verbs"]);

    // Keys must be the full deck names, not the leaf names returned by AnkiConnect
    expect(counts["Spanish"]).toEqual({ new: 10, learn: 0, review: 5 });
    expect(counts["Spanish::Verbs"]).toEqual({ new: 3, learn: 1, review: 2 });
    expect(counts["Verbs"]).toBeUndefined();
    // Two requests total, no matter how many decks.
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it.each([{}, { 2: { deck_id: 2, new_count: 0, learn_count: 0 } }])(
    "rejects incomplete stats %o", async (stats) => {
      vi.mocked(globalThis.fetch)
        .mockResolvedValueOnce(Response.json({ result: stats, error: null }))
        .mockResolvedValueOnce(Response.json({ result: { Spanish: 2 }, error: null }));
      await expect(fetchAllDueCounts(["Spanish"])).rejects.toThrow();
    },
  );

  it.each([{ ids: [] }, { ids: [42] }])("checks the hidden built-in deck independently (%j)", async ({ ids }) => {
    const mock = vi.mocked(globalThis.fetch);
    mock.mockResolvedValueOnce(Response.json({ result: {}, error: null }))
      .mockResolvedValueOnce(Response.json({ result: { Default: 1 }, error: null }))
      .mockResolvedValueOnce(Response.json({ result: ids, error: null }));
    const counts = fetchAllDueCounts(["Default"]);
    if (ids.length) await expect(counts).rejects.toThrow(/Missing deck stats/);
    else await expect(counts).resolves.toEqual({ Default: { new: 0, learn: 0, review: 0 } });
    expect(JSON.parse(mock.mock.calls[2][1]?.body as string)).toMatchObject({
      action: "findCards", params: { query: "did:1 -deck:filtered" },
    });
  });

  it("rejects on stats failure", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockRejectedValue(new Error("network error"));

    await expect(
      fetchAllDueCounts(["Spanish", "Spanish::Verbs"]),
    ).rejects.toThrow("network error");
  });
});

describe("fetchAllNoteCounts", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("dispatches an interactive request while background counts are still pending", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockImplementation(async () => Response.json({ result: [1], error: null }));

    const decks = Array.from({ length: 300 }, (_, i) => `Deck ${i}`);
    const counts = fetchAllNoteCounts(decks);
    const interactive = ankiFetch("deckNames");
    // Inspect dispatch synchronously, before any count can resolve.
    const actions = mockFetch.mock.calls.map(
      ([, opts]) => JSON.parse(opts?.body as string).action,
    );
    await interactive;
    expect(Object.keys(await counts)).toHaveLength(decks.length);
    expect(actions).toEqual(["findNotes", "findNotes", "deckNames"]);
  });

  it("stops scheduling counts when the deck list is left or refreshed", async () => {
    const controller = new AbortController();
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch.mockImplementation(async () => Response.json({ result: [], error: null }));

    const counts = fetchAllNoteCounts(["A", "B", "C", "D"], controller.signal);
    controller.abort();

    await expect(counts).rejects.toMatchObject({ name: "AbortError" });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("counts notes per deck, keyed by full deck name", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    // One findNotes per deck; `deck:` matches descendants, so a parent's query
    // already returns its subdecks' notes (no client-side rollup needed).
    mockFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: [1, 2, 3, 4, 5], error: null })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: [4, 5], error: null })),
      );

    const counts = await fetchAllNoteCounts(["Spanish", "Spanish::Verbs"]);

    expect(counts["Spanish"]).toBe(5);
    expect(counts["Spanish::Verbs"]).toBe(2);
  });

  it("omits a deck whose request fails, without failing the rest", async () => {
    const mockFetch = vi.mocked(globalThis.fetch);
    mockFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: [1, 2], error: null })),
      )
      .mockRejectedValueOnce(new Error("network error"));

    const counts = await fetchAllNoteCounts(["Spanish", "Spanish::Verbs"]);

    expect(counts["Spanish"]).toBe(2);
    expect(counts["Spanish::Verbs"]).toBeUndefined();
  });
});

describe("request scheduling", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reserves foreground capacity and drops queued reads when a card disappears", async () => {
    const gate = deferred<void>();
    const actions: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const { action } = JSON.parse(init.body);
      actions.push(action);
      if (action === "retrieveMediaFile") await gate.promise;
      return Response.json({ result: true, error: null });
    }));
    const controller = new AbortController();
    const media = Promise.allSettled(Array.from({ length: 60 }, (_, i) =>
      ankiFetch("retrieveMediaFile", { filename: String(i) }, { signal: controller.signal }),
    ));
    const navigation = ankiFetch("deckNames");
    const dispatched = actions.slice();
    controller.abort();
    gate.resolve();
    await navigation;
    const results = await media;
    expect(dispatched).toEqual(["retrieveMediaFile", "retrieveMediaFile", "deckNames"]);
    expect(actions).toEqual(dispatched);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(58);
  });

  it("uses a deadline and never replays failed writes", async () => {
    const send = vi.fn(async (_url, init) => {
      expect(init.signal).toBeDefined();
      return new Response("unavailable", { status: 503 });
    });
    vi.stubGlobal("fetch", send);
    await expect(ankiFetch("updateNote")).rejects.toThrow("HTTP 503");
    expect(send).toHaveBeenCalledOnce();
  });
});

it("rejects nested flag failures and stops before dispatching another batch", async () => {
  const { setNoteFlag } = await import("./flags");
  const send = vi.fn(async () => Response.json({
    result: Array.from({ length: 25 }, (_, i) => ({
      result: i === 1 ? [[false, "Card was not found"]] : [true], error: null,
    })), error: null,
  }));
  vi.stubGlobal("fetch", send);
  try {
    await expect(setNoteFlag(Array.from({ length: 60 }, (_, i) => i), 1))
      .rejects.toThrow("Card was not found");
    expect(send).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
