import { describe, expect, test } from "bun:test";

import { DEFAULT_LIST, moveColumn, showColumn } from "../downloads/listLayout.ts";
import {
  DEFAULT_PREFS,
  browserStorage,
  guardedStorage,
  type KeyValues,
  readPrefs,
  STORAGE_KEYS,
  writePrefs,
} from "./Preferences.ts";

/** A `localStorage` over a map. */
const memory = (): KeyValues & { readonly map: Map<string, string> } => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
};

describe("preferences", () => {
  test("round-trip through storage", () => {
    const storage = memory();
    writePrefs(storage, { ...DEFAULT_PREFS, theme: "dark", collapsed: true, folded: [] });
    expect(readPrefs(storage)).toEqual({
      ...DEFAULT_PREFS,
      theme: "dark",
      collapsed: true,
      folded: [],
    });
  });

  test("the defaults store nothing, so the system keeps deciding", () => {
    const storage = memory();
    writePrefs(storage, { ...DEFAULT_PREFS, theme: "light", collapsed: true, folded: [] });
    writePrefs(storage, DEFAULT_PREFS);
    expect(storage.map.size).toBe(0);
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
  });

  test("folded sections round-trip, and none folded removes the key", () => {
    const storage = memory();
    writePrefs(storage, {
      ...DEFAULT_PREFS,
      theme: "system",
      collapsed: false,
      folded: ["settings", "downloads"],
    });
    expect(storage.map.get(STORAGE_KEYS.folded)).toBe('["settings","downloads"]');
    expect(readPrefs(storage).folded).toEqual(["settings", "downloads"]);
    writePrefs(storage, { ...DEFAULT_PREFS, theme: "system", collapsed: false, folded: [] });
    expect(storage.map.has(STORAGE_KEYS.folded)).toBe(false);
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
  });

  test("the speed card's choices round-trip; never chosen stores nothing, and nonsense is that", () => {
    const storage = memory();
    for (const speedOpen of [true, false, null]) {
      for (const showSpeed of [true, false]) {
        writePrefs(storage, { ...DEFAULT_PREFS, showSpeed, speedOpen });
        expect(readPrefs(storage)).toEqual({ ...DEFAULT_PREFS, showSpeed, speedOpen });
      }
    }
    writePrefs(storage, DEFAULT_PREFS);
    expect(storage.map.size).toBe(0);
    storage.setItem(STORAGE_KEYS.showSpeed, "yes");
    storage.setItem(STORAGE_KEYS.speedOpen, "half");
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
  });

  test("the details panel round-trips, and one that makes no sense is the default", () => {
    const storage = memory();
    const details = { open: true, side: "right", height: 200, width: 500 } as const;
    writePrefs(storage, { ...DEFAULT_PREFS, details });
    expect(readPrefs(storage)).toEqual({ ...DEFAULT_PREFS, details });
    for (const stored of ["open", '{"open":true}', JSON.stringify({ ...details, height: 1 })]) {
      storage.setItem(STORAGE_KEYS.details, stored);
      expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
    }
    writePrefs(storage, DEFAULT_PREFS);
    expect(storage.map.size).toBe(0);
  });

  test("the list's layout round-trips; an older one gets the newer columns, nonsense is the default", () => {
    const storage = memory();
    const list = {
      columns: moveColumn(showColumn(DEFAULT_LIST.columns, "site", true), "site", "size"),
      rows: "small",
      group: "date",
    } as const;
    writePrefs(storage, { ...DEFAULT_PREFS, list });
    expect(readPrefs(storage)).toEqual({ ...DEFAULT_PREFS, list });
    storage.setItem(STORAGE_KEYS.list, JSON.stringify({ ...list, columns: [list.columns[0]] }));
    expect(readPrefs(storage).list.columns).toEqual([
      ...list.columns.slice(0, 1),
      ...DEFAULT_LIST.columns.filter(({ key }) => key !== "site"),
    ]);
    const narrow = [{ key: "size", shown: true, width: 1 }];
    for (const stored of [
      "small",
      JSON.stringify({ ...list, columns: [{ key: "size", shown: true, width: 100.7 }] }),
      '{"rows":"small"}',
      JSON.stringify({ ...list, columns: narrow }),
    ]) {
      storage.setItem(STORAGE_KEYS.list, stored);
      expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
    }
    writePrefs(storage, DEFAULT_PREFS);
    expect(storage.map.size).toBe(0);
  });

  test("unreadable folded sections unfold everything, and keep the other choices", () => {
    const storage = memory();
    writePrefs(storage, { ...DEFAULT_PREFS, theme: "dark", collapsed: true, folded: [] });
    for (const stored of ["settings", "[1, 2]", '{"downloads":true}', '["settings"']) {
      storage.setItem(STORAGE_KEYS.folded, stored);
      expect(readPrefs(storage)).toEqual({
        ...DEFAULT_PREFS,
        theme: "dark",
        collapsed: true,
        folded: [],
      });
    }
  });

  test("anything unreadable gives the defaults", () => {
    const storage = memory();
    storage.setItem(STORAGE_KEYS.theme, "sepia");
    expect(readPrefs(storage)).toEqual(DEFAULT_PREFS);
    expect(readPrefs(undefined)).toEqual(DEFAULT_PREFS);
    const blocked: KeyValues = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(readPrefs(blocked)).toEqual(DEFAULT_PREFS);
  });

  test("storage that can't be reached gives the defaults, and saving is skipped quietly", () => {
    const denied = guardedStorage(() => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    });
    expect(readPrefs(denied)).toEqual(DEFAULT_PREFS);
    expect(() =>
      writePrefs(denied, { ...DEFAULT_PREFS, theme: "dark", collapsed: true, folded: [] }),
    ).not.toThrow();
  });

  test("a full storage skips the save, and what was stored is still read", () => {
    const storage = memory();
    writePrefs(storage, { ...DEFAULT_PREFS, theme: "dark", collapsed: false, folded: [] });
    const full = guardedStorage(() => ({
      ...storage,
      setItem: () => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      },
    }));
    expect(() =>
      writePrefs(full, { ...DEFAULT_PREFS, theme: "light", collapsed: true, folded: [] }),
    ).not.toThrow();
    expect(readPrefs(full)).toEqual({
      ...DEFAULT_PREFS,
      theme: "dark",
      collapsed: false,
      folded: [],
    });
  });

  test("a page whose localStorage throws on access still starts with the defaults", () => {
    // As the entry module runs: `window.localStorage` itself throws where site data is blocked.
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: Object.defineProperty({}, "localStorage", {
        get: () => {
          throw new DOMException("The operation is insecure.", "SecurityError");
        },
      }),
    });
    try {
      expect(readPrefs(browserStorage())).toEqual(DEFAULT_PREFS);
      expect(() =>
        writePrefs(browserStorage(), {
          ...DEFAULT_PREFS,
          theme: "dark",
          collapsed: true,
          folded: [],
        }),
      ).not.toThrow();
    } finally {
      Reflect.deleteProperty(globalThis, "window");
    }
  });
});
