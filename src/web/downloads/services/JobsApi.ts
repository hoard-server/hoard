import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { DiskSpace } from "../../../domain/DiskSpace.ts";
import {
  type Job,
  type JobLogEntry,
  type JobSpeed,
  type AddressEngine,
  type Media,
  type RemovedJob,
  wireMedia,
} from "../../../domain/Job.ts";
import type { Resolved } from "../../../domain/Resolve.ts";
import type {
  FilesArrived,
  JobTorrent,
  JobTrackers,
  Peer,
  TorrentOffer,
} from "../../../domain/Torrent.ts";
import { type NewTorrent, type TorrentToInspect, torrentBody } from "../../../client/torrents.ts";
import { type Explain, request } from "../../shared/request.ts";

/** A change that runs at once: pause, resume, or upload no more. */
export type RunAction = "pause" | "resume" | "stop-upload";

/** What a new download from the dashboard carries. */
export interface NewJob {
  readonly url: string;
  /** Blank lets the server pick the name. */
  readonly fileName: string;
  /** A category's id, or `null` to leave it to the server. */
  readonly category: string | null;
  readonly engine: AddressEngine;
  /** What a streaming download takes; `null` for a direct file. */
  readonly media: Media | null;
}

/** What a refused download means. */
const explainCreate: Explain = ({ status, error, detail }) => {
  if (error === "UrlRefused" && detail !== null) {
    return detail.endsWith("private or local address")
      ? `${detail}. Hoard only downloads from the public internet, unless the server's ALLOWED_HOSTS lists the host.`
      : `${detail}.`;
  }
  if (status === 422) {
    return "That address or file name can't be used. The address must start with http:// or https://, and the file name must be at most 255 characters.";
  }
  return null;
};

/** Words from the server as a sentence. */
const withStop = (words: string): string => (/[.!?]$/.test(words) ? words : `${words}.`);

/** What a refused lookup means: the server's words for a refused address or page. */
const explainResolve: Explain = ({ status, error, detail }) => {
  if (error === "UrlRefused" && detail !== null)
    return explainCreate({ status, error, detail, retryAfterSeconds: null });
  if (error === "LookupFailed" && detail !== null) return withStop(detail);
  if (status === 429) return "Hoard is looking other addresses up. Try again in a moment.";
  return null;
};

/** What a refused torrent means: the server's words. */
const explainTorrent: Explain = ({ status, error, detail, retryAfterSeconds }) => {
  if (error === "UrlRefused") return explainCreate({ status, error, detail, retryAfterSeconds });
  if (error?.startsWith("Torrent") === true && detail !== null) return withStop(detail);
  if (status === 413) return "This torrent file is too large to send.";
  return null;
};

/** What a refused change of a torrent's files means. */
const explainFiles: Explain = (refusal) => {
  if (refusal.status === 409) return "This download has ended, so its files can't be changed.";
  if (refusal.status === 404) return "That download is gone from the server.";
  return explainTorrent(refusal);
};

/** What a refused pause, resume or move means. */
const explainControl: Explain = ({ status, detail }) => {
  if (status === 409 && detail !== null) return `${detail}. The list shows its state now.`;
  if (status === 404) return "That download is gone from the server.";
  return null;
};

/** What a refused change of category means. A 409 is a file that could not go along: nothing changed. */
const explainCategory: Explain = ({ status, error, detail }) => {
  if (status === 409 && detail !== null) return `${detail}. The download keeps its category.`;
  if (error === "CategoryNotFound") return "That category is deleted already. Pick another one.";
  if (status === 404) return "That download is gone from the server.";
  return null;
};

/** What a refused removal means. A 409 is a file Hoard may not delete: nothing changed. */
const explainRemove: Explain = ({ status, detail }) => {
  if (status === 409 && detail !== null) return `${detail}. The download stays in the list.`;
  if (status === 404) return "That download is gone from the server already.";
  return null;
};

/** The server's job routes, for the signed-in admin. */
export class JobsApi extends Context.Service<
  JobsApi,
  {
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<Job>, ApiError>;
    /** The room on the disk downloads are kept on. */
    readonly disk: Effect.Effect<DiskSpace, ApiError>;
    /** What happened to a job, oldest first. */
    log(id: string): Effect.Effect<ReadonlyArray<JobLogEntry>, ApiError>;
    /** How fast a job downloaded, from its start. */
    speed(id: string): Effect.Effect<JobSpeed, ApiError>;
    create(input: NewJob): Effect.Effect<Job, ApiError>;
    /** Looks an address up: a page with what can be taken from it, or a file with its size. */
    resolve(url: string): Effect.Effect<Resolved, ApiError>;
    /** What a torrent holds. For a magnet link this may take a minute, and interrupting ends it. */
    inspectTorrent(torrent: TorrentToInspect): Effect.Effect<TorrentOffer, ApiError>;
    addTorrent(torrent: NewTorrent): Effect.Effect<Job, ApiError>;
    /** What a torrent holds, and which of its files are downloaded. */
    torrent(id: string): Effect.Effect<JobTorrent, ApiError>;
    /** How much of each of its files has arrived. */
    filesArrived(id: string): Effect.Effect<FilesArrived, ApiError>;
    /** Changes which files an unfinished torrent downloads; `null` for all. */
    chooseFiles(id: string, files: ReadonlyArray<number> | null): Effect.Effect<Job, ApiError>;
    /** Who a torrent exchanges data with now. */
    peers(id: string): Effect.Effect<ReadonlyArray<Peer>, ApiError>;
    /** The trackers a torrent asks. */
    trackers(id: string): Effect.Effect<JobTrackers, ApiError>;
    /** Changes them; `null` for the torrent's own. */
    setTrackers(
      id: string,
      trackers: ReadonlyArray<string> | null,
    ): Effect.Effect<JobTrackers, ApiError>;
    /** Stops a torrent that runs and starts it again from what it has. */
    restart(id: string): Effect.Effect<Job, ApiError>;
    control(id: string, action: RunAction): Effect.Effect<Job, ApiError>;
    /** Moves a waiting job to just before another one, or to the end for `null`. */
    move(id: string, before: string | null): Effect.Effect<Job, ApiError>;
    /** Puts a job in a category; a finished one's file moves to its folder, while that is on. */
    setCategory(id: string, category: string): Effect.Effect<Job, ApiError>;
    /**
     * Removes a job. An unfinished one is stopped and its partial files are
     * deleted; a finished one keeps its file unless `deleteFile`.
     */
    remove(id: string, deleteFile: boolean): Effect.Effect<RemovedJob, ApiError>;
  }
>()("hoard/web/JobsApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    JobsApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        list: request(() => client.api.jobs.get()),
        disk: request(() => client.api.disk.get()),
        log: (id) => request(() => client.api.jobs({ id }).log.get()),
        speed: (id) => request(() => client.api.jobs({ id }).speed.get()),
        create: ({ url, fileName, category, engine, media }) => {
          const name = fileName.trim();
          return request(
            () =>
              client.api.jobs.post({
                url: url.trim(),
                cookies: [],
                engine,
                ...(media === null ? {} : { media: wireMedia(media) }),
                ...(category === null ? {} : { category }),
                ...(name === "" ? {} : { fileName: name }),
              }),
            explainCreate,
          );
        },
        resolve: (url) =>
          request(
            () => client.api.jobs.resolve.post({ url: url.trim(), cookies: [] }),
            explainResolve,
          ),
        inspectTorrent: (torrent) =>
          request(
            (signal) => client.api.torrents.inspect.post(torrent, { fetch: { signal } }),
            explainTorrent,
          ),
        addTorrent: (torrent) =>
          request(() => client.api.torrents.post(torrentBody(torrent)), explainTorrent),
        torrent: (id) => request(() => client.api.jobs({ id }).torrent.get(), explainFiles),
        filesArrived: (id) => request(() => client.api.jobs({ id }).files.get(), explainFiles),
        chooseFiles: (id, files) =>
          request(
            () => client.api.jobs({ id }).files.post({ files: files && [...files] }),
            explainFiles,
          ),
        peers: (id) => request(() => client.api.jobs({ id }).peers.get(), explainFiles),
        trackers: (id) => request(() => client.api.jobs({ id }).trackers.get(), explainFiles),
        setTrackers: (id, trackers) =>
          request(
            () => client.api.jobs({ id }).trackers.put({ trackers: trackers && [...trackers] }),
            explainFiles,
          ),
        restart: (id) => request(() => client.api.jobs({ id }).restart.post(), explainFiles),
        control: (id, action) =>
          request(() => client.api.jobs({ id })[action].post(), explainControl),
        move: (id, before) =>
          request(() => client.api.jobs({ id }).move.post({ before }), explainControl),
        setCategory: (id, category) =>
          request(() => client.api.jobs({ id }).category.post({ category }), explainCategory),
        remove: (id, deleteFile) =>
          request(
            () =>
              client.api
                .jobs({ id })
                .delete(undefined, { query: { deleteFile: deleteFile ? "true" : "false" } }),
            explainRemove,
          ),
      };
    }),
  );
}
