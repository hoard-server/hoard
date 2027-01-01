import { afterEach, expect, test } from "bun:test";

import { framesOf, streamHandoff } from "./handoffWindow.ts";
import type { FoundStream } from "./streams.ts";

const real: unknown = Reflect.get(globalThis, "chrome");
afterEach(() => void Reflect.set(globalThis, "chrome", real));

test("frames Chrome can read come with their own cookie partition, others without", async () => {
  Reflect.set(globalThis, "chrome", {
    scripting: {
      executeScript: async () => [
        {
          frameId: 0,
          documentId: "page",
          result: [
            "https://shows.example/7",
            "https://player.example/e/1",
            "https://ads.example/",
            "",
          ],
        },
        { frameId: 5, documentId: "player", result: ["https://player.example/e/1"] },
      ],
    },
    cookies: {
      getPartitionKey: async (asked: object) => ({
        partitionKey: { topLevelSite: JSON.stringify(asked) },
      }),
    },
  });
  const partition = (frameId: number, documentId: string) => ({
    topLevelSite: JSON.stringify({ tabId: 1, frameId, documentId }),
  });
  expect(await framesOf(1)).toEqual([
    { url: "https://shows.example/7", partitionKey: partition(0, "page") },
    { url: "https://player.example/e/1", partitionKey: partition(5, "player") },
    { url: "https://ads.example/", partitionKey: null },
  ]);
});

test("subtitles that another frame loaded are marked, and each goes with what its player sent", async () => {
  Reflect.set(globalThis, "chrome", { cookies: { getAllCookieStores: async () => [] } });
  const sent = { origin: "https://player.example", referer: null };
  const stream: FoundStream = {
    url: "https://cdn.example/a.m3u8",
    kind: "hls",
    frameId: 5,
    origin: "https://player.example",
    sent,
  };
  const subtitle = (name: string, frameId: number): FoundStream => ({
    url: `https://cdn.example/${name}.vtt`,
    kind: "subtitle",
    frameId,
    origin: null,
  });
  const tab = { id: 1, url: "https://shows.example/7", title: "A film" } as chrome.tabs.Tab;
  const pending = await streamHandoff(tab, stream, [
    subtitle("both", 0),
    stream,
    subtitle("both", 5),
    subtitle("trailer", 0),
  ]);
  expect(pending.sent).toEqual(sent);
  // Only a whole file can be saved without being looked up.
  expect(pending.file).toBeUndefined();
  expect((await streamHandoff(tab, { ...stream, kind: "video" }, [])).file).toBe(true);
  const alone = await streamHandoff(tab, { ...subtitle("en", 5), format: "srt", sent }, [
    stream,
    subtitle("de", 5),
  ]);
  expect(alone).toMatchObject({ subtitle: "srt", subtitles: [], sent, title: "A film" });
  expect(pending.subtitles?.map(({ url, elsewhere = false }) => [url, elsewhere])).toEqual([
    ["https://cdn.example/both.vtt", false],
    ["https://cdn.example/trailer.vtt", true],
  ]);
});
