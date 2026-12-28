import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";

import {
  CookieJar,
  ExtensionPage,
  FeatureStore,
  HostAccess,
  PendingDownloads,
  SettingsStore,
} from "../shared/Browser.ts";
import { HoardClient } from "../shared/HoardClient.ts";
import { PORTRAIT, sizeFor } from "../shared/windowSize.ts";
import { DownloadWindow, windowProps } from "./components/DownloadWindow.ts";

/** Makes the window tall on a screen too small for the wide one. */
const fitScreen = async (): Promise<void> => {
  if (sizeFor(screen.availWidth) !== PORTRAIT) return;
  const { id, type } = await chrome.windows.getCurrent();
  // Opened in a tab, its size is the browser's.
  if (id !== undefined && type === "popup") await chrome.windows.update(id, { ...PORTRAIT });
};

/** Entry module of the download window: provides the platform only. */
const Main = Layer.suspend(() =>
  BrowserHost.mount(
    DownloadWindow,
    windowProps(window.location.search),
    document.getElementById("root")!,
  ),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      SettingsStore.layer,
      HostAccess.layer,
      PendingDownloads.layer,
      CookieJar.layer,
      ExtensionPage.layer,
      FeatureStore.layer,
      HoardClient.layer,
    ),
  ),
);

// A window Chrome will not resize works as it is.
void fitScreen().catch(() => undefined);

Layer.launch(Main).pipe(Effect.runFork);
