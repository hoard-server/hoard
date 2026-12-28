/**
 * The person's choices for this browser: the colour scheme, the sidebar (a
 * narrow rail, folded sections), the speed card, the details panel and how the list looks. Kept in `localStorage`, so
 * they outlive a sign-out, and in a service, so tests need no browser.
 */
import { Context, Effect, Layer, Option, Schema } from "effect";
import { Command } from "effect/ui";

import { completeColumns, DEFAULT_LIST, ListLayout } from "../downloads/listLayout.ts";

/** `system` follows the operating system; the others pin one scheme. */
export const Theme = Schema.Literals(["system", "light", "dark"]);

/** Decoded form of {@link Theme}. */
export type Theme = typeof Theme.Type;

/** The least and most a details panel may measure, in pixels; the page also keeps room for the list. */
export const PANEL_SIZE = { min: 140, max: 2000 } as const;

const PanelSize = Schema.Finite.check(
  Schema.isBetween({ minimum: PANEL_SIZE.min, maximum: PANEL_SIZE.max }),
);

/** The details of a download beside the list: whether they show, where, and how large. */
export const DetailsLayout = Schema.Struct({
  open: Schema.Boolean,
  /** Under the list, or at its right where the window is wide enough. */
  side: Schema.Literals(["bottom", "right"]),
  /** Its height under the list, in pixels. */
  height: PanelSize,
  /** Its width at the right, in pixels. */
  width: PanelSize,
});

/** Decoded form of {@link DetailsLayout}. */
export type DetailsLayout = typeof DetailsLayout.Type;

/** The details as a new browser has them: closed, and under the list once opened. */
export const DEFAULT_DETAILS: DetailsLayout = {
  open: false,
  side: "bottom",
  height: 288,
  width: 416,
};

/** Everything kept. `folded` lists the sidebar sections folded, by key. */
export const Prefs = Schema.Struct({
  theme: Theme,
  collapsed: Schema.Boolean,
  folded: Schema.Array(Schema.String),
  /** The speed card floats over the page; off, the status bar shows the total speed. */
  showSpeed: Schema.Boolean,
  /** The speed card is open, or closed to its round button; `null` until chosen: closed on phones. */
  speedOpen: Schema.NullOr(Schema.Boolean),
  /** The details panel of the downloads page. */
  details: DetailsLayout,
  /** The columns, rows and groups of the downloads list. */
  list: ListLayout,
});

/** Decoded form of {@link Prefs}. */
export type Prefs = typeof Prefs.Type;

/** What a new browser starts with. */
export const DEFAULT_PREFS: Prefs = {
  theme: "system",
  collapsed: false,
  folded: [],
  showSpeed: true,
  speedOpen: null,
  details: DEFAULT_DETAILS,
  list: DEFAULT_LIST,
};

/** The `localStorage` keys. The theme key is read by the inline script in `index.html` too. */
export const STORAGE_KEYS = {
  theme: "hoard:theme",
  collapsed: "hoard:sidebar",
  folded: "hoard:folded",
  showSpeed: "hoard:speed",
  speedOpen: "hoard:speed-card",
  details: "hoard:details",
  list: "hoard:list",
} as const;

/** The parts of `localStorage` used here, so a test can pass a map. */
export interface KeyValues {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const decodeTheme = Schema.decodeUnknownOption(Theme);

/** The folded sections as stored: a JSON array of section keys. */
const FoldedJson = Schema.fromJsonString(Prefs.fields.folded);
const decodeFolded = Schema.decodeUnknownOption(FoldedJson);
const encodeFolded = Schema.encodeSync(FoldedJson);

/** The details panel as stored: a JSON object. */
const DetailsJson = Schema.fromJsonString(DetailsLayout);
const decodeDetails = Schema.decodeUnknownOption(DetailsJson);
const encodeDetails = Schema.encodeSync(DetailsJson);
const DEFAULT_DETAILS_JSON = encodeDetails(DEFAULT_DETAILS);

/** How the list looks as stored: a JSON object. */
const ListJson = Schema.fromJsonString(ListLayout);
const decodeList = Schema.decodeUnknownOption(ListJson);
const encodeList = Schema.encodeSync(ListJson);
const DEFAULT_LIST_JSON = encodeList(DEFAULT_LIST);

/**
 * A storage that never throws. Reaching `localStorage` itself can throw (a
 * `SecurityError` when site data is blocked), and so can a write (a full
 * quota): each call asks `get` for the storage afresh, and a failure reads as
 * nothing stored and a write that is skipped.
 */
export const guardedStorage = (get: () => KeyValues | undefined): KeyValues => ({
  getItem: (key) => {
    try {
      return get()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      get()?.setItem(key, value);
    } catch {
      // Not kept: the choice holds for this page only.
    }
  },
  removeItem: (key) => {
    try {
      get()?.removeItem(key);
    } catch {
      // Not kept: the choice holds for this page only.
    }
  },
});

/** The browser's `localStorage`, guarded. */
export const browserStorage = (): KeyValues =>
  guardedStorage(() => (typeof window === "undefined" ? undefined : window.localStorage));

/**
 * Reads the stored choices. Anything unreadable, or storage that throws
 * (blocked site data), gives the defaults.
 */
export const readPrefs = (storage: KeyValues | undefined): Prefs => {
  try {
    if (storage === undefined) return DEFAULT_PREFS;
    const theme = decodeTheme(storage.getItem(STORAGE_KEYS.theme));
    const card = storage.getItem(STORAGE_KEYS.speedOpen);
    return {
      theme: theme._tag === "Some" ? theme.value : "system",
      collapsed: storage.getItem(STORAGE_KEYS.collapsed) === "collapsed",
      folded: Option.getOrElse(decodeFolded(storage.getItem(STORAGE_KEYS.folded)), () => []),
      showSpeed: storage.getItem(STORAGE_KEYS.showSpeed) !== "hidden",
      speedOpen: card === "open" ? true : card === "closed" ? false : null,
      details: Option.getOrElse(
        decodeDetails(storage.getItem(STORAGE_KEYS.details)),
        () => DEFAULT_DETAILS,
      ),
      list: Option.match(decodeList(storage.getItem(STORAGE_KEYS.list)), {
        onNone: () => DEFAULT_LIST,
        onSome: (list) => ({ ...list, columns: completeColumns(list.columns) }),
      }),
    };
  } catch {
    return DEFAULT_PREFS;
  }
};

/**
 * Stores the choices. A default (`system`, an open sidebar, no folded section, a
 * speed card shown and never opened or closed, details and a list as they come) removes its entry rather than pin a value.
 */
export const writePrefs = (storage: KeyValues, prefs: Prefs): void => {
  if (prefs.theme === "system") storage.removeItem(STORAGE_KEYS.theme);
  else storage.setItem(STORAGE_KEYS.theme, prefs.theme);
  if (prefs.collapsed) storage.setItem(STORAGE_KEYS.collapsed, "collapsed");
  else storage.removeItem(STORAGE_KEYS.collapsed);
  if (prefs.folded.length > 0) storage.setItem(STORAGE_KEYS.folded, encodeFolded(prefs.folded));
  else storage.removeItem(STORAGE_KEYS.folded);
  if (prefs.showSpeed) storage.removeItem(STORAGE_KEYS.showSpeed);
  else storage.setItem(STORAGE_KEYS.showSpeed, "hidden");
  if (prefs.speedOpen === null) storage.removeItem(STORAGE_KEYS.speedOpen);
  else storage.setItem(STORAGE_KEYS.speedOpen, prefs.speedOpen ? "open" : "closed");
  const details = encodeDetails(prefs.details);
  if (details === DEFAULT_DETAILS_JSON) storage.removeItem(STORAGE_KEYS.details);
  else storage.setItem(STORAGE_KEYS.details, details);
  const list = encodeList(prefs.list);
  if (list === DEFAULT_LIST_JSON) storage.removeItem(STORAGE_KEYS.list);
  else storage.setItem(STORAGE_KEYS.list, list);
};

/**
 * Applies a theme to the page through `<meta name="color-scheme">`, which
 * `styles.css` maps to `color-scheme` on `:root`: `light dark` follows the
 * system, `light` or `dark` pins one.
 */
export const applyTheme = (document: Document, theme: Theme): void => {
  const meta = document.querySelector('meta[name="color-scheme"]');
  meta?.setAttribute("content", theme === "system" ? "light dark" : theme);
};

/** Keeps and applies the person's choices. */
export class Preferences extends Context.Service<
  Preferences,
  {
    /** Stores `prefs` and applies the theme. A storage that throws still applies it. */
    save(prefs: Prefs): Effect.Effect<void>;
  }
>()("hoard/web/Preferences") {
  /** The browser's `localStorage` and this page's document. */
  static readonly layerBrowser = Layer.succeed(Preferences, {
    save: (prefs) =>
      Effect.sync(() => {
        applyTheme(document, prefs.theme);
        writePrefs(browserStorage(), prefs);
      }),
  });

  /** Stores into `saved`, newest last, for tests. */
  static readonly layerMemory = (saved: Array<Prefs>) =>
    Layer.succeed(Preferences, { save: (prefs) => Effect.sync(() => void saved.push(prefs)) });
}

/** Stores and applies the choices; nothing comes back. */
export class SavePrefs extends Command.Service<SavePrefs>()("shell/SavePrefs", {
  args: Prefs.fields,
}) {
  /** Runs through {@link Preferences}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const preferences = yield* Preferences;
      return (prefs) => preferences.save(prefs);
    }),
  );
}
