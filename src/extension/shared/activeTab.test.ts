import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";

import { ActiveTab } from "./Browser.ts";

const real: unknown = Reflect.get(globalThis, "chrome");
afterEach(() => void Reflect.set(globalThis, "chrome", real));

const PAGE = "https://videos.example/watch/7";
const PLAYER = "https://player.example/e/1";

/** What is handed over from a tab with a player in its page. */
const send = async (shown: string | null) => {
  const stored: Array<Record<string, unknown>> = [];
  Reflect.set(globalThis, "chrome", {
    tabs: { query: async () => [{ id: 1, url: PAGE, title: "Seven" }] },
    cookies: { getAllCookieStores: async () => [], getPartitionKey: async () => ({}) },
    scripting: { executeScript: async () => [{ frameId: 0, result: [PAGE, PLAYER] }] },
    storage: {
      session: { set: async (items: Record<string, unknown>) => void stored.push(items) },
    },
    runtime: { getURL: (path: string) => path },
    windows: { create: async () => ({}) },
  });
  const sent = await Effect.runPromise(
    ActiveTab.use((tab) => tab.sendPage(shown)).pipe(Effect.provide(ActiveTab.layer)),
  );
  return { sent, stored: JSON.stringify(stored) };
};

test("a page picked by its name is sent as itself; the page button also looks for a player", async () => {
  const named = await send(PAGE);
  expect(named.sent).toBe(true);
  expect(named.stored).toContain(PAGE);
  expect(named.stored).not.toContain(PLAYER);
  expect((await send(null)).stored).toContain(PLAYER);
});

test("a tab that went on to another page sends nothing", async () => {
  // On some sites a field like `t` names the video, so any difference counts.
  for (const shown of ["https://videos.example/watch/6", `${PAGE}?t=2`]) {
    expect(await send(shown)).toEqual({ sent: false, stored: "[]" });
  }
});
