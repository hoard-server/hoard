import { Context, Effect, Layer, Option, Redacted, Schema, Struct } from "effect";

import { CaptureRules } from "../../domain/Capture.ts";
import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import type { Cookie } from "../../domain/Job.ts";
import type { SitePlace } from "./buttonPlace.ts";
import { changePlaces } from "./savedPlaces.ts";
import { selectCookies } from "./cookies.ts";
import {
  confirmInWindow,
  framesOf,
  partitionOf,
  storeOf,
  streamHandoff,
  streamsOf,
} from "./handoffWindow.ts";
import type { Features } from "./featureModel.ts";
import { grantedFeatures, type OptionalApi } from "./grants.ts";
import {
  FEATURES_KEY,
  PAUSED_KEY,
  pendingKey,
  PLACES_KEY,
  RULES_KEY,
  SETTINGS_KEY,
} from "./keys.ts";
import {
  Features as FeaturesSchema,
  type PartitionKey,
  PendingDownload,
  type Settings,
} from "./Settings.ts";
import type { PageMessage } from "./pageMessages.ts";
import { pageOf, type FoundStream, pickedFrom, type StreamPick } from "./streams.ts";
import { isDownloadable } from "./url.ts";
import { heightFor, type WindowStep } from "./windowSize.ts";

/** A browser API call that failed. `reason` never contains cookies or keys. */
export class BrowserError extends Schema.TaggedError<BrowserError>()("BrowserError", {
  reason: Schema.String,
}) {}

/** Wraps a `chrome.*` promise. */
const call = <A>(run: () => Promise<A>): Effect.Effect<A, BrowserError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new BrowserError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  });

/** Settings as written to storage, with the key in the clear. */
const StoredSettings = Schema.Struct({
  server: Schema.String,
  apiKey: Schema.String,
  // Absent in settings saved before the choice was kept: cookies stay off.
  cookies: Schema.optionalKey(Schema.Boolean),
});

/** The saved settings. */
export class SettingsStore extends Context.Service<
  SettingsStore,
  {
    /** `None` until the options page has saved. */
    readonly load: Effect.Effect<Option.Option<Settings>, BrowserError>;
    save(settings: Settings): Effect.Effect<void, BrowserError>;
    /** Forgets the settings, as on first use. */
    readonly clear: Effect.Effect<void, BrowserError>;
  }
>()("extension/SettingsStore") {
  /** Implementation over `chrome.storage.local`. */
  static readonly layer = Layer.succeed(SettingsStore, {
    load: call(() => chrome.storage.local.get(SETTINGS_KEY)).pipe(
      Effect.map((items) =>
        Option.map(
          Schema.decodeUnknownOption(StoredSettings)(items[SETTINGS_KEY]),
          ({ server, apiKey, cookies }) => ({
            server,
            apiKey: Redacted.make(apiKey),
            cookies: cookies ?? false,
          }),
        ),
      ),
    ),
    save: ({ server, apiKey, cookies }) =>
      call(() =>
        chrome.storage.local.set({
          [SETTINGS_KEY]: { server, apiKey: Redacted.value(apiKey), cookies },
        }),
      ),
    clear: call(() => chrome.storage.local.remove(SETTINGS_KEY)),
  });
}

/**
 * The popup's pause switch for automatic capture: catching streams and taking
 * over Chrome's downloads, which later features add and must check. It never
 * stops a download the user sends by hand, such as Download with Hoard.
 */
export class CaptureSwitch extends Context.Service<
  CaptureSwitch,
  {
    /** `false` until the switch is first turned off. */
    readonly paused: Effect.Effect<boolean, BrowserError>;
    setPaused(paused: boolean): Effect.Effect<void, BrowserError>;
  }
>()("extension/CaptureSwitch") {
  /** Implementation over `chrome.storage.local`, which the service worker watches. */
  static readonly layer = Layer.succeed(CaptureSwitch, {
    paused: call(() => chrome.storage.local.get(PAUSED_KEY)).pipe(
      Effect.map((items) => items[PAUSED_KEY] === true),
    ),
    setPaused: (paused) => call(() => chrome.storage.local.set({ [PAUSED_KEY]: paused })),
  });
}

/** Features as stored: a version from before one was added knows nothing of it. */
const StoredFeatures = FeaturesSchema.mapFields(Struct.map(Schema.optionalKey));

/**
 * The automatic features. One counts as on when it is saved as on and Chrome
 * still grants what it needs, all sites and for downloads their API: access can
 * be taken back in Chrome's own pages.
 */
export class FeatureStore extends Context.Service<
  FeatureStore,
  {
    readonly load: Effect.Effect<Features, BrowserError>;
    save(features: Features): Effect.Effect<void, BrowserError>;
  }
>()("extension/FeatureStore") {
  /** Implementation over `chrome.storage.local`, which the service worker watches. */
  static readonly layer = Layer.succeed(FeatureStore, {
    load: call(async () => {
      const items = await chrome.storage.local.get(FEATURES_KEY);
      const stored = Schema.decodeUnknownOption(StoredFeatures)(items[FEATURES_KEY]);
      return grantedFeatures(Option.getOrUndefined(stored));
    }),
    save: (features) => call(() => chrome.storage.local.set({ [FEATURES_KEY]: features })),
  });
}

/** The capture rules this browser applies: its own copy, so the server need not answer. */
export class RulesStore extends Context.Service<
  RulesStore,
  {
    /** The defaults until rules were saved or synced. */
    readonly load: Effect.Effect<CaptureRules, BrowserError>;
    save(rules: CaptureRules): Effect.Effect<void, BrowserError>;
    /** Back to the defaults. */
    readonly clear: Effect.Effect<void, BrowserError>;
  }
>()("extension/RulesStore") {
  /** Implementation over `chrome.storage.local`, which the service worker reads. */
  static readonly layer = Layer.succeed(RulesStore, {
    load: call(() => chrome.storage.local.get(RULES_KEY)).pipe(
      Effect.map((items) =>
        Option.getOrElse(
          Schema.decodeUnknownOption(CaptureRules)(items[RULES_KEY]),
          () => DEFAULT_CAPTURE_RULES,
        ),
      ),
    ),
    save: (rules) => call(() => chrome.storage.local.set({ [RULES_KEY]: rules })),
    clear: call(() => chrome.storage.local.remove(RULES_KEY)),
  });
}

const SitePlaces = Schema.Array(
  Schema.Struct({ site: Schema.String, x: Schema.Finite, y: Schema.Finite, on: Schema.Boolean }),
);

const loadPlaces = async (): Promise<ReadonlyArray<SitePlace>> => {
  const items = await chrome.storage.local.get(PLACES_KEY);
  return Option.getOrElse(Schema.decodeUnknownOption(SitePlaces)(items[PLACES_KEY]), () => []);
};

/** The sites where the button on videos was moved. The service worker adds them. */
export class PlaceStore extends Context.Service<
  PlaceStore,
  {
    readonly load: Effect.Effect<ReadonlyArray<SitePlace>, BrowserError>;
    /** Uses a site's place, or only remembers it. */
    turn(site: string, on: boolean): Effect.Effect<void, BrowserError>;
    remove(site: string): Effect.Effect<void, BrowserError>;
    readonly clear: Effect.Effect<void, BrowserError>;
  }
>()("extension/PlaceStore") {
  /** Implementation over `chrome.storage.local`, which the service worker watches. */
  static readonly layer = Layer.succeed(PlaceStore, {
    load: call(loadPlaces),
    turn: (site, on) =>
      call(async () => {
        await changePlaces((places) =>
          places.map((one) => (one.site === site ? { ...one, on } : one)),
        );
      }),
    remove: (site) =>
      call(async () => {
        await changePlaces((places) => places.filter((place) => place.site !== site));
      }),
    clear: call(async () => {
      await changePlaces(() => []);
    }),
  });
}

/**
 * The tab the popup was opened over. Chrome shows its address to the popup
 * for that click alone (`activeTab`), so no access to sites is needed.
 */
export class ActiveTab extends Context.Service<
  ActiveTab,
  {
    /**
     * Hands the tab's page to the download window, as "Send page to Hoard"
     * does. `false` when the tab holds no web page, such as a new tab, or no
     * longer the page `shown`: a site may have gone on to its next video. A page
     * named by `shown` is sent as itself, without looking for a player in it.
     */
    sendPage(shown: string | null): Effect.Effect<boolean, BrowserError>;
    /** The tab's web page; `null` when it holds none. */
    readonly page: Effect.Effect<
      { readonly url: string; readonly title: string } | null,
      BrowserError
    >;
    /** The streams and subtitles found on the tab's page. */
    readonly found: Effect.Effect<ReadonlyArray<FoundStream>, BrowserError>;
    /** Forgets them, until the page loads more. */
    readonly clearFound: Effect.Effect<void, BrowserError>;
    /** Hands one of them to the download window. `false` when the page is gone meanwhile. */
    sendStream(picked: StreamPick): Effect.Effect<boolean, BrowserError>;
  }
>()("extension/ActiveTab") {
  /** Implementation over `chrome.tabs`, the cookie stores and session storage. */
  static readonly layer = Layer.succeed(ActiveTab, {
    sendPage: (shown) =>
      call(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        const url = tab?.url;
        if (url === undefined || !isDownloadable(url)) return false;
        if (shown !== null && pageOf(url) !== pageOf(shown)) return false;
        const [storeId, partitionKey, frames] = await Promise.all([
          storeOf(tab?.id),
          // The page is the tab's top frame.
          partitionOf(tab?.id, 0),
          shown === null ? framesOf(tab?.id) : [],
        ]);
        await confirmInWindow({
          kind: "page",
          url,
          pageUrl: url,
          frameUrl: null,
          storeId,
          partitionKey,
          title: tab?.title ?? "",
          frames,
        });
        return true;
      }),
    page: call(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const url = tab?.url;
      return url === undefined || !isDownloadable(url) ? null : { url, title: tab?.title ?? "" };
    }),
    found: call(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      // A tab that went to a page of the browser's own keeps the old list, which is not its.
      return tab?.id === undefined || !isDownloadable(tab.url ?? "") ? [] : streamsOf(tab.id);
    }),
    clearFound: call(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined) return;
      // The worker writes the list, so it clears it too, after what it is writing now.
      const message: PageMessage = { clearStreams: tab.id };
      if ((await chrome.runtime.sendMessage(message)) !== true) {
        throw new Error("Chrome could not clear the list");
      }
    }),
    sendStream: (picked) =>
      call(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id === undefined) return false;
        const found = await streamsOf(tab.id);
        const stream = pickedFrom(found, picked);
        if (stream === undefined) return false;
        await confirmInWindow(await streamHandoff(tab, stream, found));
        return true;
      }),
  });
}

/** Host permissions the user has granted. */
export class HostAccess extends Context.Service<
  HostAccess,
  {
    has(origins: ReadonlyArray<string>): Effect.Effect<boolean, BrowserError>;
    /** Every site pattern the extension holds access to, as Chrome lists them. */
    readonly granted: Effect.Effect<ReadonlyArray<string>, BrowserError>;
    /**
     * Asks the user. Chrome only allows this shortly after a click, so run it
     * before anything slow.
     */
    request(
      origins: ReadonlyArray<string>,
      /** Also ask for these APIs, in the same question. */
      apis?: ReadonlyArray<OptionalApi>,
    ): Effect.Effect<boolean, BrowserError>;
    /** Gives APIs back; one that was never given is no error. */
    removeApis(apis: ReadonlyArray<OptionalApi>): Effect.Effect<void, BrowserError>;
    /** Gives access back. `false` when Chrome says it did not; it may also say `true` and keep it. */
    remove(origins: ReadonlyArray<string>): Effect.Effect<boolean, BrowserError>;
  }
>()("extension/HostAccess") {
  /** Implementation over `chrome.permissions`. */
  static readonly layer = Layer.succeed(HostAccess, {
    has: (origins) => call(() => chrome.permissions.contains({ origins: [...origins] })),
    granted: call(() => chrome.permissions.getAll()).pipe(
      Effect.map((permissions) => permissions.origins ?? []),
    ),
    request: (origins, apis = []) =>
      call(() =>
        chrome.permissions.request({ origins: [...origins], permissions: [...apis] }),
      ).pipe(
        // Chrome keeps the old manifest when the extension's files are replaced under it.
        Effect.mapError((error) =>
          error.reason.includes("specified in the manifest")
            ? new BrowserError({
                reason:
                  "Chrome is still running the version from before an update. Press Reload on Hoard's card in chrome://extensions, then open this page again.",
              })
            : error,
        ),
      ),
    removeApis: (apis) =>
      call(async () => {
        for (const api of apis) {
          if (await chrome.permissions.contains({ permissions: [api] })) {
            await chrome.permissions.remove({ permissions: [api] });
          }
        }
      }),
    remove: (origins) => call(() => chrome.permissions.remove({ origins: [...origins] })),
  });
}

/** Downloads the context menu handed over, waiting for confirmation. */
export class PendingDownloads extends Context.Service<
  PendingDownloads,
  {
    get(id: string): Effect.Effect<Option.Option<PendingDownload>, BrowserError>;
    /** Replaces what waits under an id. */
    set(id: string, pending: PendingDownload): Effect.Effect<void, BrowserError>;
    remove(id: string): Effect.Effect<void, BrowserError>;
  }
>()("extension/PendingDownloads") {
  /** Implementation over `chrome.storage.session`. */
  static readonly layer = Layer.succeed(PendingDownloads, {
    get: (id) =>
      call(() => chrome.storage.session.get(pendingKey(id))).pipe(
        Effect.map((items) => Schema.decodeUnknownOption(PendingDownload)(items[pendingKey(id)])),
      ),
    set: (id, pending) => call(() => chrome.storage.session.set({ [pendingKey(id)]: pending })),
    remove: (id) => call(() => chrome.storage.session.remove(pendingKey(id))),
  });
}

/** The browser's cookies for an address. */
export class CookieJar extends Context.Service<
  CookieJar,
  {
    /** See {@link selectCookies} for which partitioned cookies are included. */
    collect(
      url: string,
      storeId: string | null,
      partitionKey: PartitionKey | null,
    ): Effect.Effect<ReadonlyArray<Cookie>, BrowserError>;
  }
>()("extension/CookieJar") {
  /** Implementation over `chrome.cookies`. */
  static readonly layer = Layer.succeed(CookieJar, {
    collect: (url, storeId, partitionKey) => {
      const base = { url, ...(storeId === null ? {} : { storeId }) };
      // Without a partition key Chrome returns the unpartitioned cookies, and
      // with one, those of that partition: both are asked for and merged.
      const asked = [
        call(() => chrome.cookies.getAll(base)),
        ...(partitionKey === null
          ? []
          : [call(() => chrome.cookies.getAll({ ...base, partitionKey }))]),
      ];
      return Effect.all(asked).pipe(
        Effect.map((found) => selectCookies(found.flat(), partitionKey)),
      );
    },
  });
}

/** Things only an extension page (the window, the popup, the options page) can do. */
export class ExtensionPage extends Context.Service<
  ExtensionPage,
  {
    readonly userAgent: string;
    readonly openSettings: Effect.Effect<void, BrowserError>;
    /** Opens an address in a new tab, such as the dashboard. */
    openTab(url: string): Effect.Effect<void, BrowserError>;
    /**
     * Downloads an address with Chrome itself. As the extension starts it, the
     * capture leaves it alone.
     */
    saveInBrowser(url: string): Effect.Effect<void, BrowserError>;
    readonly close: Effect.Effect<void>;
    /** Shows a notification of the system's own. */
    notify(title: string, message: string): Effect.Effect<void, BrowserError>;
    /** Makes a reload of this window show the job, and what went wrong beside it. */
    showsJob(jobId: string, notice: string | null): Effect.Effect<void>;
    /** Gives this window the height for what it shows, unless someone resized it. */
    fitStep(step: WindowStep): Effect.Effect<void, BrowserError>;
  }
>()("extension/ExtensionPage") {
  /** Implementation over the running page. */
  static readonly layer = Layer.sync(ExtensionPage, () => ({
    userAgent: navigator.userAgent,
    openSettings: call(() => chrome.runtime.openOptionsPage()),
    openTab: (url) => call(() => chrome.tabs.create({ url })).pipe(Effect.asVoid),
    saveInBrowser: (url) => call(() => chrome.downloads.download({ url })).pipe(Effect.asVoid),
    close: Effect.sync(() => window.close()),
    notify: (title, message) =>
      call(() =>
        chrome.notifications.create({
          type: "basic",
          iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
          title,
          message,
        }),
      ).pipe(Effect.asVoid),
    showsJob: (jobId, notice) =>
      Effect.sync(() => {
        const query = new URLSearchParams({ job: jobId, ...(notice === null ? {} : { notice }) });
        history.replaceState(null, "", `?${query}`);
      }),
    fitStep: (step) =>
      call(async () => {
        const { id, type, state, width = 0, height = 0 } = await chrome.windows.getCurrent();
        // In a tab, or maximized, the size is not this page's to change.
        if (id === undefined || type !== "popup" || state !== "normal") return;
        const next = heightFor(step, { width, height });
        if (next !== null) await chrome.windows.update(id, { height: next });
      }),
  }));
}
