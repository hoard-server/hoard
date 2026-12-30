import { Effect, Option, Schedule, Schema, Stream } from "effect";
import { Query, UiSchema } from "effect/ui";

import { Resolved } from "../../../domain/Resolve.ts";
import { isMagnet, isTorrentFile, SILENT_STATUS, TorrentOffer } from "../../../domain/Torrent.ts";
import {
  CookieJar,
  ExtensionPage,
  HostAccess,
  PendingDownloads,
  SettingsStore,
} from "../../shared/Browser.ts";
import type { PendingDownload } from "../../shared/Settings.ts";
import { ALL_SITES } from "../../shared/url.ts";
import { siteRequest } from "../services/buildJob.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** How far the lookup of a page is. */
export const Lookup = UiSchema.TaggedEnum({
  /** The server is asking the site. */
  Asking: {},
  /** The server runs as many lookups as it allows: this one asks again until it is let in. */
  InLine: {},
  Found: { resolved: Resolved },
  /** A magnet link, a link to a torrent file, or a downloaded one. */
  FoundTorrent: { offer: TorrentOffer },
  /** Nobody sent the list of files a magnet link stands for. */
  Silent: {},
  /** An unfinished job downloads this torrent already. `reason` says so. */
  Running: { jobId: Schema.String, reason: Schema.String },
  /** `reason` is the server's, or the browser's, and safe to show. */
  Failed: { reason: Schema.String },
});

/** Decoded form of {@link Lookup}. */
export type Lookup = typeof Lookup.Type;

/** What the server answers when it runs as many lookups as it allows (`LookupBusy`). */
const BUSY = 429;

/** How often a window that waits its turn asks again. */
export const ASK_AGAIN = "2 seconds";

/**
 * The cookies that may go with a page: only with "Send cookies" on and
 * Chrome's grant for all sites, as for a download. Read at the last moment,
 * straight into the request: they never enter a Model, message or storage.
 */
export const pageCookies = Effect.fnUntraced(function* (pending: PendingDownload) {
  const settings = yield* SettingsStore;
  const access = yield* HostAccess;
  const cookies = yield* CookieJar;
  const wanted = Option.exists(yield* settings.load, (saved) => saved.cookies);
  return wanted && (yield* access.has(ALL_SITES))
    ? yield* cookies.collect(pending.url, pending.storeId, pending.partitionKey)
    : [];
});

/**
 * What the server's lookup says about the page waiting under an id. A lookup
 * runs yt-dlp, or asks other people about a torrent, so it runs once per window: the stream stays open after its
 * answer, as one that ended would be asked again when the window gets the focus.
 */
export class LookupPage extends Query.StreamService<LookupPage>()("extension/LookupPage", {
  args: { id: Schema.String },
  success: Lookup,
  // Nobody waits for it once the form needs no answer: it must not go on asking.
  idleTimeToLive: "0 seconds",
}) {
  /** Asks the server, with what reaches the page's site. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      const page = yield* ExtensionPage;
      const downloads = yield* PendingDownloads;
      const context = yield* Effect.context<SettingsStore | HostAccess | CookieJar>();
      /** One try; `InLine` when the server has no room for it yet. */
      const ask = (id: string) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(id);
          if (Option.isNone(pending)) {
            return Lookup.Failed({ reason: "This download was already sent" });
          }
          const { url, opens } = pending.value;
          if (opens !== undefined) {
            return Lookup.FoundTorrent({ offer: yield* api.inspectTorrent({ job: opens }) });
          }
          if (isMagnet(url)) {
            return Lookup.FoundTorrent({ offer: yield* api.inspectTorrent({ magnet: url }) });
          }
          const cookies = yield* pageCookies(pending.value).pipe(Effect.provideContext(context));
          const request = siteRequest(pending.value, cookies, page.userAgent);
          const resolved = yield* api.resolve(request);
          if (
            resolved.engine === "aria2" &&
            isTorrentFile(resolved.suggestedName, resolved.file?.contentType)
          ) {
            const offer = yield* api.inspectTorrent({
              link: { ...request, cookies: [...request.cookies] },
            });
            return Lookup.FoundTorrent({ offer });
          }
          return Lookup.Found({ resolved });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              error._tag === "ApiError" && error.status === BUSY
                ? Lookup.InLine()
                : error._tag === "ApiError" && error.status === SILENT_STATUS
                  ? Lookup.Silent()
                  : error._tag === "ApiError" && error.jobId !== undefined
                    ? Lookup.Running({ jobId: error.jobId, reason: error.reason })
                    : Lookup.Failed({ reason: error.reason }),
            ),
          ),
        );
      return ({ id }) =>
        Stream.succeed<Lookup>(Lookup.Asking()).pipe(
          Stream.concat(
            Stream.fromEffectSchedule(ask(id), Schedule.spaced(ASK_AGAIN)).pipe(
              Stream.takeUntil((answer) => answer._tag !== "InLine"),
            ),
          ),
          Stream.concat(Stream.never),
        );
    }),
  );
}
