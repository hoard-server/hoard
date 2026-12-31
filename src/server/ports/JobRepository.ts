import { Context, type Effect, type Option } from "effect";

import type { Job, JobLogEntry, JobNotFound, JobSpeed } from "../../domain/Job.ts";

/** A job as stored: the public fields plus what the engine needs. */
export interface JobRecord extends Omit<
  Job,
  "pieces" | "waitingForPeers" | "uploadedBytes" | "uploading" | "uploadBps"
> {
  /** As `Job.pieces`, kept until the next snapshot; `null` when not known. */
  readonly pieces: string | null;
  /** Bytes a torrent has sent to others, over all its runs. */
  readonly uploadedBytes: number;
  /** A finished torrent that is still uploaded. */
  readonly uploading: boolean;
  readonly referer: string | null;
  /** The `Origin` header to send; `null` for none. */
  readonly origin: string | null;
  readonly userAgent: string | null;
  /** A person chose the category, so finding out the file's name does not change it. */
  readonly categoryChosen: boolean;
  /** Encrypted cookies; `null` when there are none or the job is finished. */
  readonly cookies: Uint8Array | null;
}

/** A job in a listing: its cookie blob stays in storage. */
export interface ListedJob extends Omit<JobRecord, "cookies"> {
  readonly hasCookies: boolean;
}

/**
 * Fields that can change after a job is added. Who added it never changes; its
 * engine and media change only once, when an `auto` job is settled.
 */
export type JobPatch = Partial<
  Omit<JobRecord, "id" | "createdAt" | "createdBy" | "createdByKeyId">
>;

/** What a torrent job downloads. */
export interface StoredTorrent {
  /** As `TorrentInfo.infoHash`. */
  readonly infoHash: string;
  /** The `.torrent` file; `null` until a magnet link's is found. */
  readonly metainfo: Uint8Array | null;
  /** The numbers of the files to take; `null` for all. */
  readonly chosen: ReadonlyArray<number> | null;
  /** The trackers a person set, in place of the torrent's own; `null` for those. */
  readonly trackers: ReadonlyArray<string> | null;
  /** How fast it was uploaded; `null` until it was. */
  readonly uploadSpeed: JobSpeed | null;
}

/** Persistent job storage. Storage failures are defects. */
export class JobRepository extends Context.Service<
  JobRepository,
  {
    /** `torrent` is stored with a torrent job, both or neither. */
    insert(record: JobRecord, torrent?: StoredTorrent): Effect.Effect<void>;
    find(id: string): Effect.Effect<Option.Option<JobRecord>>;
    /** Oldest first. */
    readonly list: Effect.Effect<ReadonlyArray<ListedJob>>;
    update(id: string, patch: JobPatch): Effect.Effect<JobRecord, JobNotFound>;
    /** Stores the jobs' places in the queue, all or none; a job that is gone is skipped. */
    reorder(places: ReadonlyArray<Pick<Job, "id" | "queuePosition">>): Effect.Effect<void>;
    /**
     * Adds to the job's log and drops its oldest entries beyond `LIMITS.logEntries`.
     * The job must exist.
     */
    appendLog(id: string, entry: Omit<JobLogEntry, "id">): Effect.Effect<void>;
    /** The job's log, oldest first; empty for a job that is gone. */
    log(id: string): Effect.Effect<ReadonlyArray<JobLogEntry>>;
    /** Stores how fast the job downloaded, in place of what was kept before. The job must exist. */
    saveSpeed(id: string, speed: JobSpeed): Effect.Effect<void>;
    /** How fast the job downloaded, if that was ever kept. */
    speed(id: string): Effect.Effect<Option.Option<JobSpeed>>;
    /** What a torrent job downloads; none for any other job. */
    torrent(id: string): Effect.Effect<Option.Option<StoredTorrent>>;
    /** Changes what a torrent job downloads. */
    updateTorrent(id: string, patch: Partial<Omit<StoredTorrent, "infoHash">>): Effect.Effect<void>;
    /** The ids of the jobs that download this torrent, in any state. */
    jobsOfTorrent(infoHash: string): Effect.Effect<ReadonlyArray<string>>;
    /** Deletes the job's record, its cookies, log, speed and torrent included. `false` when there was none. */
    remove(id: string): Effect.Effect<boolean>;
  }
>()("hoard/JobRepository") {}
