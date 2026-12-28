import { afterEach, expect, test } from "bun:test";

import type { CaptureRules } from "../../domain/Capture.ts";
import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import { FEATURES_KEY, PAUSED_KEY, RULES_KEY } from "../shared/keys.ts";
import { findStreams } from "./sniff.ts";

const ORIGIN = "chrome-extension://hoard";

const originals = (["chrome", "location"] as const).map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);

afterEach(() => {
  for (const [name, original] of originals) {
    if (original === undefined) Reflect.deleteProperty(globalThis, name);
    else Object.defineProperty(globalThis, name, original);
  }
});

/** A browser with one tab, on a page no list names yet. */
const browser = (streams: boolean, rules?: CaptureRules) => {
  const event = { addListener: () => {}, removeListener: () => {}, hasListener: () => false };
  const tab = { id: 1, url: "https://clips.example/watch/7" };
  const local: Record<string, unknown> = {
    [FEATURES_KEY]: { streams },
    ...(rules && { [RULES_KEY]: rules }),
  };
  const badges: Array<string> = [];
  let message: (sent: unknown, sender: unknown, answer: (ok: boolean) => void) => void = () => {};
  let changed: (changes: Record<string, unknown>) => void = () => {};
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: { origin: ORIGIN },
  });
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
      runtime: {
        onMessage: { addListener: (listener: typeof message) => void (message = listener) },
      },
    },
  });
  return {
    badges,
    clear: () =>
      new Promise<boolean>((done) => message({ clearStreams: 1 }, { origin: ORIGIN }, done)),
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
  await Bun.sleep(5);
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

test("tabs open before the extension started are counted too", async () => {
  const { badges } = browser(true, named);
  findStreams();
  await Bun.sleep(5);
  expect(badges.at(-1)).toBe("1");
});

test("Clear leaves a video's page counted, but not while paused", async () => {
  const { badges, clear, set } = browser(true, named);
  findStreams();
  await Bun.sleep(5);
  expect(await clear()).toBe(true);
  expect(badges.at(-1)).toBe("1");
  await set(PAUSED_KEY, true);
  expect(badges.at(-1)).toBe("");
  expect(await clear()).toBe(true);
  expect(badges.at(-1)).toBe("");
});
