import { afterEach, expect, it, vi } from "vitest";
import { clearMediaCache, getMediaUrl } from "./audio";
import { ankiFetch } from "./anki-fetch";

vi.mock("./anki-fetch", () => ({ ankiFetch: vi.fn() }));

afterEach(() => {
  clearMediaCache();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("shares reads, releases URLs per consumer and refetches after sync", async () => {
  vi.mocked(ankiFetch).mockResolvedValue("YQ==");
  const revoke = vi.spyOn(URL, "revokeObjectURL");
  const a = new AbortController();
  const b = new AbortController();
  const [first, second] = await Promise.all([
    getMediaUrl("clip.mp3", a.signal), getMediaUrl("clip.mp3", b.signal),
  ]);
  expect(ankiFetch).toHaveBeenCalledOnce();
  clearMediaCache();
  a.abort();
  expect(revoke).toHaveBeenCalledWith(first);
  expect(revoke).not.toHaveBeenCalledWith(second);
  await getMediaUrl("clip.mp3", b.signal);
  expect(ankiFetch).toHaveBeenCalledTimes(2);
  b.abort();
  expect(revoke).toHaveBeenCalledWith(second);
});

it("drops abandoned results, retries misses and evicts old files", async () => {
  vi.mocked(ankiFetch).mockResolvedValue("YQ==").mockResolvedValueOnce(false);
  const a = new AbortController();
  expect(await getMediaUrl("0", a.signal)).toBeNull();
  const pending = getMediaUrl("0", a.signal);
  a.abort();
  expect(await pending).toBeNull();
  for (let i = 0; i <= 256; i++) {
    const view = new AbortController();
    expect(await getMediaUrl(String(i), view.signal)).toBeTruthy();
    view.abort();
  }
  const last = new AbortController();
  await getMediaUrl("256", last.signal);
  await getMediaUrl("0", last.signal);
  last.abort();
  expect(ankiFetch).toHaveBeenCalledTimes(260);
});
