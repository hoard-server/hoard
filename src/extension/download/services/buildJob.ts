import type { Cookie, CreateJob, AddressEngine, Media } from "../../../domain/Job.ts";
import type { ResolveRequest } from "../../../domain/Resolve.ts";
import type { PendingDownload, SubtitleFile } from "../../shared/Settings.ts";
import { subtitleFileName } from "../../shared/streams.ts";
import { cleanText, isDownloadable, MAX_LINE, referrerFor } from "../../shared/url.ts";

/** What the user confirmed. */
export interface Confirmed {
  readonly fileName: string;
  /** A category's id, or `null` to leave it to the server. */
  readonly category: string | null;
}

/** What the user chose to take. */
export interface PageChoice {
  /** As its lookup said: `aria2` for an address that is a file. */
  readonly engine: AddressEngine;
  /** Only for `ytdlp`. */
  readonly media: Media | null;
}

/**
 * The address without its fragment, which is never part of a request, and
 * what reaches its site: the referer as an origin, the browser's user agent
 * and the cookies. A stream is asked for as its player did. Else a link or stream refers as the frame it is in, or the page; a page
 * sent as itself as the page that holds it.
 */
export const siteRequest = (
  pending: PendingDownload,
  cookies: ReadonlyArray<Cookie>,
  userAgent: string,
): ResolveRequest => {
  const url = new URL(pending.url);
  url.hash = "";
  // A frame without a web address, such as `about:blank`, refers as its page.
  const document =
    pending.kind !== "page" && pending.frameUrl !== null && isDownloadable(pending.frameUrl)
      ? pending.frameUrl
      : pending.pageUrl;
  const { sent } = pending;
  // A player that sends no referer has a reason to: some servers refuse one.
  const referer =
    sent?.referer === null ? undefined : referrerFor(sent?.referer ?? document, url.href);
  return {
    url: url.href,
    cookies,
    userAgent: cleanText(userAgent).slice(0, MAX_LINE),
    ...(referer === undefined ? {} : { referer }),
    ...(sent?.origin ? { origin: sent.origin } : {}),
  };
};

/** The job to send: its engine and, for a streaming site, what to take. */
export const buildJob = (
  pending: PendingDownload,
  { fileName, category }: Confirmed,
  { engine, media }: PageChoice,
  cookies: ReadonlyArray<Cookie>,
  userAgent: string,
): CreateJob => {
  const name = cleanText(fileName).trim();
  return {
    ...siteRequest(pending, cookies, userAgent),
    engine,
    ...(engine === "ytdlp" && media !== null ? { media } : {}),
    ...(category === null ? {} : { category }),
    ...(name === "" ? {} : { fileName: name }),
  };
};

/** A subtitle file as a download of its own: from the document that loaded it, with its cookies. */
export const subtitlePending = (
  pending: PendingDownload,
  { url, frameUrl, partitionKey, sent }: SubtitleFile,
): PendingDownload => {
  const { sent: _streams, ...rest } = pending;
  return { ...rest, url, frameUrl, partitionKey, ...(sent === undefined ? {} : { sent }) };
};

/**
 * The job for a separate subtitle file: saved as it is, named after its video
 * and in the same category, so a player finds it beside the video.
 *
 * @param pending - The stream the page loaded it with.
 * @param file - The subtitle.
 * @param video - What was confirmed for the video.
 */
export const buildSubtitleJob = (
  pending: PendingDownload,
  file: SubtitleFile,
  video: Confirmed,
  cookies: ReadonlyArray<Cookie>,
  userAgent: string,
): CreateJob =>
  buildJob(
    subtitlePending(pending, file),
    { fileName: subtitleFileName(cleanText(video.fileName), file), category: video.category },
    { engine: "aria2", media: null },
    cookies,
    userAgent,
  );
