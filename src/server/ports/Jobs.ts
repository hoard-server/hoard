import { Context, type Effect, type Stream } from "effect";

import type { CategoryNotFound } from "../../domain/Category.ts";
import type { DiskSpace } from "../../domain/DiskSpace.ts";
import type {
  CreateJob,
  FileRefused,
  InvalidJobState,
  Job,
  JobCreator,
  JobLogEntry,
  JobSpeed,
  JobNotFound,
  RemovedJob,
  UrlRefused,
} from "../../domain/Job.ts";
import type { ResolveRequest } from "../../domain/Resolve.ts";
import type {
  FilesArrived,
  JobTorrent,
  JobTrackers,
  Peer,
  TorrentExists,
  TorrentOffer,
  TorrentRefused,
  TorrentSilent,
} from "../../domain/Torrent.ts";

/** A torrent to look at or to add: its file, or a magnet link that stands for one. */
export type TorrentSource = { readonly metainfo: Uint8Array } | { readonly magnet: string };

/** A torrent to add. */
export interface CreateTorrent {
  readonly source: TorrentSource;
  /** The numbers of the files to take; `null` for all, and for a magnet link's that are not known. */
  readonly chosen: ReadonlyArray<number> | null;
  /** A category's id, which then stays; when absent the largest file's name says. */
  readonly category?: string;
}

/** How a job is removed. */
export interface RemoveOptions {
  /**
   * Also delete the file of a finished job, if it lies inside the download
   * folder. An unfinished job's partial files are always deleted.
   */
  readonly deleteFile: boolean;
}

/** The job core the HTTP routes call. */
export class Jobs extends Context.Service<
  Jobs,
  {
    /** `creator` is a label stored with the job; the job never depends on it. */
    create(
      input: CreateJob,
      creator: JobCreator,
    ): Effect.Effect<Job, UrlRefused | CategoryNotFound>;
    /**
     * What a torrent holds, without adding it. A magnet link's list of files
     * comes from other peers, so this waits a while for it. `link` is the web
     * address of a torrent file, which is fetched; `job` a finished download
     * that is one, which is read from the download folder. Fails when an
     * unfinished job downloads the torrent already.
     */
    inspectTorrent(
      source: TorrentSource | { readonly link: ResolveRequest } | { readonly job: string },
    ): Effect.Effect<
      TorrentOffer,
      TorrentRefused | TorrentExists | TorrentSilent | JobNotFound | InvalidJobState
    >;
    /** As `create`, for a torrent. Fails when an unfinished job downloads it already. */
    createTorrent(
      input: CreateTorrent,
      creator: JobCreator,
    ): Effect.Effect<Job, TorrentRefused | TorrentExists | CategoryNotFound>;
    /** What a torrent job takes. */
    torrent(id: string): Effect.Effect<JobTorrent, JobNotFound | TorrentRefused>;
    /** How much has arrived of each file of a torrent job. */
    filesArrived(id: string): Effect.Effect<FilesArrived, JobNotFound | TorrentRefused>;
    /**
     * Changes which files an unfinished torrent job takes; `null` for all. A
     * running one goes on with them in its own slot. What has arrived of a file
     * left out is not saved, but not lost either: chosen again, it is there.
     */
    chooseFiles(
      id: string,
      chosen: ReadonlyArray<number> | null,
    ): Effect.Effect<Job, JobNotFound | InvalidJobState | TorrentRefused>;
    /** Who a torrent job exchanges data with now; nobody while it does not run. */
    peers(id: string): Effect.Effect<ReadonlyArray<Peer>, JobNotFound | TorrentRefused>;
    /** The trackers a torrent job asks. */
    trackers(id: string): Effect.Effect<JobTrackers, JobNotFound | TorrentRefused>;
    /** Sets them, `null` for the torrent's own. What runs asks them once it is started again. */
    setTrackers(
      id: string,
      trackers: ReadonlyArray<string> | null,
    ): Effect.Effect<JobTrackers, JobNotFound | TorrentRefused>;
    /**
     * Stops what a torrent job runs, a download or an upload, and starts it
     * again from what it has; one that neither downloads nor uploads stays as it is.
     */
    restartTorrent(id: string): Effect.Effect<Job, JobNotFound | TorrentRefused>;
    /** Ends the upload of a finished torrent for good; one that is not uploaded stays as it is. */
    stopUpload(id: string): Effect.Effect<Job, JobNotFound>;
    get(id: string): Effect.Effect<Job, JobNotFound>;
    /** What happened to the job, oldest first: the newest `LIMITS.logEntries` entries. */
    log(id: string): Effect.Effect<ReadonlyArray<JobLogEntry>, JobNotFound>;
    /** How fast the job downloaded, up to now for a running one; no points if never kept. */
    speed(id: string): Effect.Effect<JobSpeed, JobNotFound>;
    /** Newest first. */
    readonly list: Effect.Effect<ReadonlyArray<Job>>;
    pause(id: string): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /** Only paused jobs: a finished job's cookies are gone. */
    resume(id: string): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /**
     * Removes the job in any state. An unfinished one is stopped first and its
     * partial files are deleted; a finished one keeps its file unless
     * `deleteFile`, which deletes the file under its stored name (a file already
     * gone is `missing`). A job that finishes while it is being stopped counts as
     * finished. Fails, changing nothing, when the file may not be deleted.
     */
    remove(
      id: string,
      options: RemoveOptions,
    ): Effect.Effect<RemovedJob, JobNotFound | FileRefused>;
    /**
     * Stops every running download and starts it again in its own slot, from its
     * partial file, so it takes the current settings. Returns how many were
     * stopped and rescheduled: it answers once each new run is forked, before
     * aria2 has relaunched, so the count is not proof that a new process runs.
     * Each restarted download takes the limit stored at the moment it starts; if
     * the settings cannot be read then, the last value read is used (logged). A
     * download whose server cannot resume starts over from the first byte, as
     * any resume does (the engine deletes the partial file and fetches it anew).
     *
     * @param which - `ytdlp` leaves out plain files: aria2 uses none of the
     *   programs updated from the Tools page, and a file whose server cannot
     *   resume would start over for nothing. It leaves out jobs of unknown kind
     *   too: they are being looked up, and their download starts later.
     */
    restartRunning(which: "all" | "ytdlp"): Effect.Effect<number>;
    /**
     * Moves a waiting job in the queue, to just before another one, or to the
     * end for `null`. Before one that has just started is the front.
     */
    move(id: string, before: string | null): Effect.Effect<Job, JobNotFound | InvalidJobState>;
    /**
     * Puts the job in a category, which then stays whatever its file turns out to
     * be. A finished job's file moves to that category's folder while downloads
     * are sorted into folders, with a counter if its name is taken there; one
     * that is gone already is not an error. Fails, changing nothing, when the
     * file may not be moved.
     */
    setCategory(
      id: string,
      category: string,
    ): Effect.Effect<Job, JobNotFound | CategoryNotFound | FileRefused>;
    /** The room on the disk the downloads are kept on. */
    readonly diskSpace: Effect.Effect<DiskSpace>;
    /** Starts waiting jobs if the settings now let more run. */
    readonly settingsChanged: Effect.Effect<void>;
    /** The job now, then every change. Ends once the job is finished or removed. */
    watch(id: string): Stream.Stream<Job, JobNotFound>;
  }
>()("hoard/Jobs") {}
