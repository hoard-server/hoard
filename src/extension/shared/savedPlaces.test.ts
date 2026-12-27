import { afterEach, expect, test } from "bun:test";

import { withPlace } from "./buttonPlace.ts";
import { PLACES_KEY } from "./keys.ts";
import { changePlaces } from "./savedPlaces.ts";

const realChrome: unknown = Reflect.get(globalThis, "chrome");
const realLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
afterEach(() => {
  Reflect.set(globalThis, "chrome", realChrome);
  if (realLocks === undefined) Reflect.deleteProperty(navigator, "locks");
  else Object.defineProperty(navigator, "locks", realLocks);
});

/** Storage that takes a moment, and one lock that its callers wait for in turn. */
const setUp = (stored: Record<string, unknown>) => {
  Reflect.set(globalThis, "chrome", {
    storage: {
      local: {
        get: async (key: string) => {
          const found = key in stored ? { [key]: stored[key] } : {};
          await Bun.sleep(2);
          return found;
        },
        set: async (items: Record<string, unknown>) => {
          await Bun.sleep(2);
          Object.assign(stored, items);
        },
      },
    },
  });
  let last: Promise<unknown> = Promise.resolve();
  const request = (_: string, work: () => Promise<unknown>) => {
    const done = last.then(work);
    last = done.catch(() => undefined);
    return done;
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
};

test("changes made at the same time do not undo each other", async () => {
  const at = (site: string) => ({ site, x: 0, y: 1, on: true });
  const stored: Record<string, unknown> = { [PLACES_KEY]: [at("a.test"), at("b.test")] };
  setUp(stored);
  const kept = await Promise.all([
    changePlaces((places) => withPlace(places, at("c.test"))),
    changePlaces((places) => places.filter(({ site }) => site !== "a.test")),
    changePlaces(() => null),
  ]);
  expect(kept).toEqual([true, true, false]);
  expect(stored[PLACES_KEY]).toEqual([at("b.test"), at("c.test")]);
  await Promise.all([
    changePlaces((places) => withPlace(places, at("d.test"))),
    changePlaces(() => []),
  ]);
  expect(stored[PLACES_KEY]).toEqual([]);
});
