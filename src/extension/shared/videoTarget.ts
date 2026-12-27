/** What the button on a video downloads. Pure, for the service worker. */
import type { CaptureRules } from "../../domain/Capture.ts";
import { onSite } from "../../domain/captureMatch.ts";
import { type FoundStream, offer } from "./streams.ts";

/** The video that was pressed, and where it is. */
export interface PressedVideo {
  /** What it plays: an address, a `blob:` of the page's own making, or empty. */
  readonly src: string;
  readonly frameId: number;
  /** The document it was pressed in; the frame may show another by now. */
  readonly documentId?: string | undefined;
  /** The document the video is in. */
  readonly frameUrl: string;
  /** The tab's page. */
  readonly pageUrl: string;
}

/** What to hand to the download window. */
export type VideoTarget =
  | { readonly kind: "page" | "link"; readonly url: string }
  | { readonly kind: "stream"; readonly stream: FoundStream };

/**
 * A site known for its videos is looked up by its page, which offers every
 * quality. Elsewhere it is the video's own file, with what was noted as it loaded, else a stream its frame loaded,
 * else one the tab loaded, and as a last try the page.
 */
export const videoTarget = (
  video: PressedVideo,
  rules: CaptureRules,
  found: ReadonlyArray<FoundStream>,
): VideoTarget => {
  const { src, frameId, documentId, frameUrl, pageUrl } = video;
  // A player embedded from such a site is looked up by its own address.
  for (const url of [frameUrl, pageUrl]) {
    if (onSite(rules.pageSites, url)) return { kind: "page", url };
  }
  // One of the page that came after has that page's cookies.
  const there = found.filter(
    (one) =>
      one.frameId !== frameId ||
      one.documentId === undefined ||
      documentId === undefined ||
      one.documentId === documentId,
  );
  if (/^https?:/i.test(src)) {
    const files = there.filter((one) => one.url === src);
    const file = files.find((one) => one.frameId === frameId) ?? files[0];
    return file === undefined ? { kind: "link", url: src } : { kind: "stream", stream: file };
  }
  // This one plays no file, so a file is another video, such as an advertisement.
  const pieced = there.filter((one) => one.kind !== "video");
  const own = offer(pieced.filter((one) => one.frameId === frameId));
  const stream = own.streams.at(-1) ?? offer(pieced).streams.at(-1);
  return stream === undefined ? { kind: "page", url: pageUrl } : { kind: "stream", stream };
};
