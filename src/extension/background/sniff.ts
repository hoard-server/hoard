/**
 * Finding streams: reads the head of what each tab loads, never its body, and
 * notes the addresses worth offering in session storage, which Chrome keeps in
 * memory. Runs only while "Find streams" is on and the pause switch is not.
 */
import { DEFAULT_CAPTURE_RULES, isVideoPage } from "../../domain/captureMatch.ts";
import { forgetStreams, streamsOf } from "../shared/handoffWindow.ts";
import { FEATURES_KEY, PAUSED_KEY, RULES_KEY, streamsKey, tabOf } from "../shared/keys.ts";
import type { PageMessage } from "../shared/pageMessages.ts";
import type { SentHeaders } from "../shared/Settings.ts";
import {
  addFound,
  badgeText,
  classify,
  type FoundStream,
  movedTo,
  type NotedStream,
  pageOf,
  isVideoFile,
  subtitleFormat,
  videoEnding,
  wholeSize,
} from "../shared/streams.ts";
import { type Stored } from "./stored.ts";

/** Tints the number on the toolbar icon as the brand. */
const BADGE = { background: "#047857", text: "#ffffff" } as const;

/** One write at a time, so two answers cannot overwrite each other's. */
let writes: Promise<void> = Promise.resolve();

const enqueue = (write: () => Promise<void>): void => {
  // A tab closed meanwhile rejects; the next write goes on.
  writes = writes.then(write).catch(() => undefined);
};

/** Whether streams may be caught now. */
const isOn = async (): Promise<boolean> => {
  const items = await chrome.storage.local.get([FEATURES_KEY, PAUSED_KEY]);
  const features = items[FEATURES_KEY] as { readonly streams?: unknown } | undefined;
  return features?.streams === true && items[PAUSED_KEY] !== true;
};

/** Counts what the popup offers for a tab: its page's own video, or what was found on it. */
const show = async (tabId: number, found: ReadonlyArray<FoundStream>): Promise<void> => {
  const [{ url = "" }, { [RULES_KEY]: rules = DEFAULT_CAPTURE_RULES }] = await Promise.all([
    chrome.tabs.get(tabId),
    chrome.storage.local.get<Stored>(RULES_KEY),
  ]);
  const text = badgeText(found, isVideoPage(rules.pageSites, url));
  if (text !== "") {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE.background });
    await chrome.action.setBadgeTextColor({ tabId, color: BADGE.text });
  }
  await chrome.action.setBadgeText({ tabId, text });
};

const keep = async (tabId: number, found: ReadonlyArray<NotedStream>): Promise<void> => {
  await chrome.storage.session.set({ [streamsKey(tabId)]: found });
  await show(tabId, found);
};

const note = async (tabId: number, next: FoundStream, at: number): Promise<void> => {
  if (!(await isOn())) return;
  const found = await streamsOf(tabId);
  const { url = "" } = await chrome.tabs.get(tabId);
  const more = addFound(found, { ...next, page: pageOf(url), at });
  if (more !== found) await keep(tabId, more);
};

const forget = async (tabId: number): Promise<void> => {
  await chrome.storage.session.remove(streamsKey(tabId));
};

/** Forgets what a frame loaded, such as an embedded player that moved on to another video. */
const forgetFrame = async (tabId: number, frameId: number): Promise<void> => {
  const found = await streamsOf(tabId);
  const left = found.filter((one) => one.frameId !== frameId);
  if (left.length < found.length) await keep(tabId, left);
};

/**
 * The tab's address changed, with a new page or, as many players do for the
 * next video, without. A loaded page counts again too: Chrome takes the number
 * away as a page is reloaded.
 */
const onUpdated = (tabId: number, { url, status }: chrome.tabs.OnUpdatedInfo): void => {
  if (url === undefined && status !== "complete") return;
  const now = Date.now();
  enqueue(async () => {
    const found = await streamsOf(tabId);
    const left = url === undefined ? found : movedTo(found, pageOf(url), now);
    await (left === found ? show(tabId, found) : keep(tabId, left));
  });
};

/** Forgets every tab's: once nothing is caught, new pages would not clear them. */
const forgetAll = async (): Promise<void> => {
  const kept = Object.keys(await chrome.storage.session.get())
    .map(tabOf)
    .filter((tabId) => tabId !== null);
  for (const tabId of kept) await forget(tabId);
  // A page that is a video has a number, and nothing kept.
  for (const { id: tabId } of await chrome.tabs.query({})) {
    if (tabId === undefined) continue;
    // The tab may be gone already.
    await chrome.action.setBadgeText({ tabId, text: "" }).catch(() => undefined);
  }
};

/** Counts for the tabs that are open already, once finding is turned on. */
const showAll = async (): Promise<void> => {
  for (const { id } of await chrome.tabs.query({ discarded: false })) {
    if (id !== undefined) await show(id, await streamsOf(id)).catch(() => undefined);
  }
};

const headerOf = (
  headers: ReadonlyArray<chrome.webRequest.HttpHeader> | undefined,
  name: string,
): string | undefined => headers?.find((header) => header.name.toLowerCase() === name)?.value;

/** Requests whose answer is awaited; one that never comes must not stay. */
const MAX_ASKED = 500;

/**
 * What each request under way said about where it comes from. Lost when Chrome
 * stops the worker, and then the stream is noted without it.
 */
const asked = new Map<string, SentHeaders>();

const onSend = ({
  tabId,
  requestId,
  requestHeaders,
}: chrome.webRequest.OnSendHeadersDetails): void => {
  if (tabId < 0) return;
  // A redirect asks again under the same id: the last request is the one answered.
  asked.delete(requestId);
  asked.set(requestId, {
    origin: headerOf(requestHeaders, "origin") ?? null,
    referer: headerOf(requestHeaders, "referer") ?? null,
  });
  for (const id of asked.keys()) {
    if (asked.size <= MAX_ASKED) break;
    asked.delete(id);
  }
};

const onHeaders = (details: chrome.webRequest.OnHeadersReceivedDetails): undefined => {
  const { tabId, url, frameId, documentId, statusCode, type, initiator, requestId } = details;
  const sent = asked.get(requestId);
  asked.delete(requestId);
  if (tabId < 0) return;
  if (type === "main_frame" || type === "sub_frame") {
    // A new document makes the old list stale; a redirect, no content or a file is none.
    const file = /^\s*attachment/i.test(
      headerOf(details.responseHeaders, "content-disposition") ?? "",
    );
    if (statusCode !== 204 && !(statusCode >= 300 && statusCode < 400) && !file) {
      enqueue(() => (type === "main_frame" ? forgetStreams(tabId) : forgetFrame(tabId, frameId)));
    }
    return;
  }
  if (statusCode < 200 || statusCode >= 300) return;
  const contentType = headerOf(details.responseHeaders, "content-type");
  const size = wholeSize(
    headerOf(details.responseHeaders, "content-range"),
    headerOf(details.responseHeaders, "content-length"),
    statusCode === 206,
  );
  const kind =
    classify(url, contentType) ??
    (type === "media" && isVideoFile(url, contentType, size) ? "video" : null);
  if (kind === null) return;
  const origin = initiator === undefined || initiator === "null" ? null : initiator;
  const more = {
    ...(kind === "subtitle" ? { format: subtitleFormat(url, contentType) } : {}),
    ...(kind === "video" ? { ending: videoEnding(contentType) ?? "mp4" } : {}),
    ...(kind === "video" && size !== null ? { bytes: size } : {}),
  };
  const now = Date.now();
  enqueue(() =>
    note(tabId, { url, kind, frameId, documentId, origin, ...(sent && { sent }), ...more }, now),
  );
};

const listen = (): void => {
  if (chrome.webRequest.onHeadersReceived.hasListener(onHeaders)) return;
  chrome.webRequest.onSendHeaders.addListener(
    onSend,
    { urls: ["http://*/*", "https://*/*"], types: ["xmlhttprequest", "media", "other"] },
    // Chrome leaves `Origin` and `Referer` out unless asked.
    ["requestHeaders", "extraHeaders"],
  );
  chrome.webRequest.onHeadersReceived.addListener(
    onHeaders,
    {
      urls: ["http://*/*", "https://*/*"],
      types: ["main_frame", "sub_frame", "xmlhttprequest", "media", "other"],
    },
    ["responseHeaders"],
  );
  chrome.tabs.onUpdated.addListener(onUpdated);
};

/** Listens only while there is something to catch, so Chrome lets the worker sleep otherwise. */
const follow = async (): Promise<void> => {
  if (await isOn()) return listen();
  chrome.webRequest.onSendHeaders.removeListener(onSend);
  asked.clear();
  chrome.webRequest.onHeadersReceived.removeListener(onHeaders);
  chrome.tabs.onUpdated.removeListener(onUpdated);
  enqueue(forgetAll);
};

/**
 * Starts finding streams. Call it as the worker starts: Chrome hands the
 * answer that woke it only to a listener added at once, before the settings are read.
 */
export const findStreams = (): void => {
  listen();
  const count = async (): Promise<void> => {
    if (await isOn()) enqueue(showAll);
  };
  // Tabs loaded before the extension was, too.
  void follow().then(count);
  chrome.storage.local.onChanged.addListener((changes) => {
    const turned = FEATURES_KEY in changes || PAUSED_KEY in changes;
    // The rules name the sites whose pages count as a video.
    if (!turned && !(RULES_KEY in changes)) return;
    void (turned ? follow() : Promise.resolve()).then(count);
  });
  chrome.runtime.onMessage.addListener((message: PageMessage, sender, answer) => {
    // The extension's own pages only: a script in a page has a tab and a web address.
    if (!("clearStreams" in message) || sender.origin !== location.origin) return false;
    enqueue(() =>
      forgetStreams(message.clearStreams)
        // A page that is a video still counts, but nothing does while paused.
        .then(async () => {
          if (await isOn()) await show(message.clearStreams, []);
        })
        .then(
          () => answer(true),
          () => answer(false),
        ),
    );
    return true;
  });
  chrome.tabs.onRemoved.addListener((tabId) => enqueue(() => forget(tabId)));
};
