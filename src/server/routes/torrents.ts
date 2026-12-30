import { Effect } from "effect";
import { t } from "elysia";

import type { UrlRefused } from "../../domain/Job.ts";
import type { ResolveRequest } from "../../domain/Resolve.ts";
import { TORRENT_LIMITS, TorrentRefused } from "../../domain/Torrent.ts";
import { Jobs, type TorrentSource } from "../ports/Jobs.ts";
import type { Access } from "./access.ts";
import { cookiesFit, creatorOf, disconnected, resolveBody } from "./jobs.ts";

/** One of the two: a magnet link, or a `.torrent` file as base64. */
const source = {
  magnet: t.Optional(t.String({ maxLength: TORRENT_LIMITS.magnetLength })),
  metainfo: t.Optional(t.String({ maxLength: Math.ceil(TORRENT_LIMITS.metainfoBytes / 3) * 4 })),
};

/** The files to take, by their numbers. */
const files = t.Array(t.Integer({ minimum: 1 }), { maxItems: TORRENT_LIMITS.files });

const createBody = t.Object({
  ...source,
  /** All when left out, as they have to be for a magnet link. */
  files: t.Optional(files),
  /** A category's id, from `GET /api/categories`; left out, the largest file's name says. */
  category: t.Optional(t.String({ maxLength: 64 })),
});

/** The torrent a request names. */
const sourceOf = (body: {
  readonly magnet?: string | undefined;
  readonly metainfo?: string | undefined;
}): Effect.Effect<TorrentSource, TorrentRefused> => {
  const { magnet, metainfo } = body;
  if (magnet !== undefined && metainfo === undefined) return Effect.succeed({ magnet });
  if (metainfo !== undefined && magnet === undefined) {
    return Effect.succeed({ metainfo: new Uint8Array(Buffer.from(metainfo, "base64")) });
  }
  return Effect.fail(new TorrentRefused({ reason: "Send a magnet link or a torrent file" }));
};

/** What to look at: a torrent, the web address of a torrent file, or a download that is one. */
const lookedAt = ({
  link,
  job,
  ...body
}: Parameters<typeof sourceOf>[0] & {
  readonly job?: string | undefined;
  readonly link?: (Omit<ResolveRequest, "cookies"> & Partial<ResolveRequest>) | undefined;
}): Effect.Effect<
  TorrentSource | { readonly link: ResolveRequest } | { readonly job: string },
  TorrentRefused | UrlRefused
> => {
  if (link === undefined && job === undefined) return sourceOf(body);
  if (body.magnet !== undefined || body.metainfo !== undefined) return sourceOf({});
  if (link === undefined) return job === undefined ? sourceOf({}) : Effect.succeed({ job });
  if (job !== undefined) return sourceOf({});
  const request = { ...link, cookies: link.cookies ?? [] };
  return Effect.as(cookiesFit(request.cookies), { link: request });
};

/** A caller that went away waits for no list of files. */
const whileThere = (signal: AbortSignal) =>
  disconnected(signal).pipe(
    Effect.andThen(Effect.fail(new TorrentRefused({ reason: "The request was cancelled" }))),
  );

/**
 * Torrents under `/api`. Once added, a torrent is a job like any other; these
 * are the parts only it has.
 *
 * `POST /api/torrents/inspect` `{magnet}`, `{metainfo}`, `{link}` or `{job}` answers what it
 * holds as `TorrentOffer`, without adding it. For a magnet link it waits up to a
 * minute for other peers to send the list of files, and answers 424
 * `TorrentSilent` when none did. `link` is the web address of a `.torrent` file and
 * what reaches its site, as for `POST /api/jobs/resolve`. `job` is the id of a
 * finished download that is a `.torrent` file: 404 when it is gone, 409
 * `InvalidJobState` when it is not finished.
 *
 * `POST /api/torrents` `{magnet}` or `{metainfo}`, `[files]`, `[category]` adds it and
 * answers the job.
 *
 * `GET /api/jobs/:id/torrent` answers what a torrent job takes, as `JobTorrent`.
 *
 * `GET /api/jobs/:id/files` answers how much of each file has arrived and which it
 * takes, as `FilesArrived`.
 *
 * `POST /api/jobs/:id/files` `{files}`, `null` for all, changes that, also while
 * it runs; 409 `InvalidJobState` once it is finished.
 *
 * `POST /api/jobs/:id/stop-upload` ends the upload of a finished torrent for good and
 * answers the job; one that is not uploaded stays as it is.
 *
 * `GET /api/jobs/:id/peers` answers who it exchanges data with now, as `Peer`s.
 *
 * `GET /api/jobs/:id/trackers` answers its trackers as `JobTrackers`; `PUT` `{trackers}`,
 * `null` for the torrent's own, sets them. What runs asks them only once it is started
 * again, which `POST /api/jobs/:id/restart` does, from what it has.
 *
 * Each answers 422 `TorrentRefused` with the reason for what cannot be used, and
 * the first two 409 `TorrentExists` when an unfinished job downloads it already,
 * with that job's id as `jobId`.
 */
export const torrentRoutes = (access: Access) =>
  access
    .guarded()
    .post(
      "/torrents/inspect",
      async ({ request, set, body, status }) => {
        const result = await access.authorize({ request, set }, "caller", () =>
          lookedAt(body).pipe(
            Effect.flatMap((from) => Jobs.use((jobs) => jobs.inspectTorrent(from))),
            Effect.raceFirst(whileThere(request.signal)),
          ),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      {
        body: t.Object({
          ...source,
          link: t.Optional(resolveBody),
          job: t.Optional(t.String({ maxLength: 64 })),
        }),
      },
    )
    .post(
      "/torrents",
      async ({ request, set, body, status }) => {
        const { files: chosen = null, category } = body;
        const result = await access.authorize({ request, set }, "caller", (who) =>
          sourceOf(body).pipe(
            Effect.flatMap((from) =>
              Jobs.use((jobs) =>
                jobs.createTorrent(
                  { source: from, chosen, ...(category === undefined ? {} : { category }) },
                  creatorOf(who),
                ),
              ),
            ),
          ),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: createBody },
    )
    .get("/jobs/:id/torrent", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.torrent(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/jobs/:id/files", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.filesArrived(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/jobs/:id/peers", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.peers(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/jobs/:id/trackers", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.trackers(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .put(
      "/jobs/:id/trackers",
      async ({ request, set, params, body, status }) => {
        const result = await access.authorize({ request, set }, "caller", () =>
          Jobs.use((jobs) => jobs.setTrackers(params.id, body.trackers)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      {
        body: t.Object({
          trackers: t.Union([
            t.Null(),
            t.Array(t.String({ maxLength: TORRENT_LIMITS.trackerLength }), { maxItems: 200 }),
          ]),
        }),
      },
    )
    .post("/jobs/:id/restart", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.restartTorrent(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post("/jobs/:id/stop-upload", async ({ request, set, params, status }) => {
      const result = await access.authorize({ request, set }, "caller", () =>
        Jobs.use((jobs) => jobs.stopUpload(params.id)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post(
      "/jobs/:id/files",
      async ({ request, set, params, body, status }) => {
        const result = await access.authorize({ request, set }, "caller", () =>
          Jobs.use((jobs) => jobs.chooseFiles(params.id, body.files)),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: t.Object({ files: t.Union([t.Null(), files]) }) },
    );
