import { afterEach, expect, test } from "bun:test";

import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import { FEATURES_KEY, RULES_KEY } from "../shared/keys.ts";
import { findStreams } from "./sniff.ts";

const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");

afterEach(() => {
  if (original === undefined) Reflect.deleteProperty(globalThis, "chrome");
  else Object.defineProperty(globalThis, "chrome", original);
});

/** A browser with one tab, on a page no list names yet. */
const browser = (streams: boolean) => {
  const event = { addListener: () => {}, removeListener: () => {}, hasListener: () => false };
  const tab = { id: 1, url: "https://clips.example/watch/7" };
  const local: Record<string, unknown> = { [FEATURES_KEY]: { streams } };
  const badges: Array<string> = [];
  let changed: (changes: Record<string, unknown>) => void = () => {};
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      storage: {
        local: {
          get: async () => local,
          onChanged: { addListener: (listener: typeof changed) => void (changed = listener) },
        },
        session: { get: async () => ({}), remove: async () => {} },
      },
      tabs: { get: async () => tab, query: async () => [tab], onUpdated: event, onRemoved: event },
      action: {
        setBadgeText: async ({ text }: { text: string }) => void badges.push(text),
        setBadgeBackgroundColor: async () => {},
        setBadgeTextColor: async () => {},
      },
      webRequest: { onSendHeaders: event, onHeadersReceived: event },
      runtime: { onMessage: event },
    },
  });
  return {
    badges,
    set: async (key: string, value: unknown) => {
      local[key] = value;
      changed({ [key]: {} });
      await Bun.sleep(5);
    },
  };
};

const named = { ...DEFAULT_CAPTURE_RULES, pageSites: ["clips.example"] };

test("a site added to the video sites counts at once in the tabs that show it", async () => {
  const { badges, set } = browser(true);
  findStreams();
  await set(RULES_KEY, named);
  expect(badges.at(-1)).toBe("1");
  await set(RULES_KEY, { ...named, pageSites: [] });
  expect(badges.at(-1)).toBe("");
});

test("changed rules show no number while streams are not looked for", async () => {
  const { badges, set } = browser(false);
  findStreams();
  await set(RULES_KEY, named);
  expect(badges).not.toContain("1");
});
