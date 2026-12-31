import { Context, type Effect, Schema, type Stream } from "effect";

import type { Cookie, Engine, LogLevel, Media } from "../../domain/Job.ts";

/** What a `torrent` job downloads. */
export interface TorrentRequest {
  /** The `.torrent` file. */
  readonly metainfo: Uint8Array;
  /** The numbers of the files to take, at least one; `null` for all. */
  readonly chosen: ReadonlyArray<number> | null;
  /** The trackers a person set, in place of its own; its own when left out. */
  readonly trackers?: ReadonlyArray<string>;
  /** Its files are to be uploaded once it is done; read only by `publish`. */
  readonly keep?: boolean;
}

/** What an engine needs to fetch one file. */
export interface EngineRequest {
  readonly jobId: string;
  readonly url: string;
  /** Which engine the job is for; a router passes it to that one. */
  readonly engine: Engine;
  /** What a `ytdlp` job takes; `null` for `aria2`. */
  readonly media: Media | null;
  /** Absolute folder the file must stay inside. */
  readonly directory: string;
  /** Already sanitized; `null` lets the engine choose. */
  readonly fileName: string | null;
  readonly referer: string | null;
  readonly userAgent: string | null;
  /** Sent with every request besides these: a player's own, or what a plugin asked for; checked by then. */
  readonly headers?: Readonly<Record<string, string>>;
  /** A cookie must never reach a host outside its own domain. */
  readonly cookies: ReadonlyArray<Cookie>;
  /** Bytes per second this download may use; `null` for no limit. Read only by `download`. */
  readonly speedLimit: number | null;
  /** Only for the `torrent` engine, which needs it. */
  readonly torrent?: TorrentRequest;
}

/**
 * Where a running job is: looking the page up, transferring, or putting the
 * file together (merging video and sound, embedding tags). The job's state follows it.
 */
export type EnginePhase = "resolving" | "downloading" | "post-processing";

/** A snapshot of a running download. */
export interface EngineProgress {
  /** Absent for an engine that only transfers, which is always `downloading`. */
  readonly phase?: EnginePhase;
  readonly fileName: string | null;
  readonly sizeBytes: number | null;
  readonly doneBytes: number;
  readonly speedBps: number;
  /** As `Job.pieces`; absent when the engine does not know. */
  readonly pieces?: string | null;
  /** Bytes a torrent sent to others since this run began. */
  readonly sentBytes?: number;
  readonly uploadBps?: number;
}

/** A finished download, in its place. */
export interface PublishedFile {
  /** Its name, with a counter if the one it had was taken. */
  readonly fileName: string;
  /** The folder it is in, inside the download folder; empty for that folder itself. */
  readonly folder: string;
  readonly sizeBytes: number;
}

/** The engine could not finish. `reason` must not contain cookies. */
export class EngineError extends Schema.TaggedError<EngineError>()("EngineError", {
  reason: Schema.String,
}) {}

/**
 * The engine could not finish, but what it has must be kept: the media
 * arrived and only putting it together failed (a merge, tags, subtitles), or
 * a later attempt was refused before it fetched anything, or met a site that is
 * down for now. The job is paused with the reason, its files and cookies kept,
 * and a resume tries again from there. `reason` must not contain cookies.
 */
export class ResumableFailure extends Schema.TaggedError<ResumableFailure>()("ResumableFailure", {
  reason: Schema.String,
}) {}

/** Adds a line to the job's log. `text` must not contain cookies, passwords or query strings. */
export type Note = (level: LogLevel, text: string) => void;

/**
 * A way of downloading. Pause, resume and remove belong to the job service:
 * it interrupts the stream, runs it again, or interrupts and discards.
 */
export class DownloadEngine extends Context.Service<
  DownloadEngine,
  {
    /**
     * Transfers, continuing any partial file. The stream ends when every byte
     * has arrived. Interrupting it stops the transfer and keeps the partial file.
     *
     * @param note - Told what is worth knowing afterwards, such as a site's
     *   warning; the reason of a failure is not repeated there.
     */
    download(
      request: EngineRequest,
      note: Note,
    ): Stream.Stream<EngineProgress, EngineError | ResumableFailure>;
    /** Whether a transfer has finished, so only publishing may be left. */
    completed(request: EngineRequest): Effect.Effect<boolean>;
    /**
     * Moves a completed transfer into the download folder, into the folder there
     * that `folderFor` gives for the file's name (empty for none). The caller does
     * not interrupt this. Until `discard`, calling it again reports the same file,
     * also after a restart. A failure keeps the transferred bytes.
     */
    publish(
      request: EngineRequest,
      folderFor: (fileName: string) => string,
    ): Effect.Effect<PublishedFile, EngineError>;
    /**
     * How many bytes have arrived of each file of a torrent, as `TorrentInfo.files`
     * is ordered; none for a job that is not a torrent's.
     */
    arrived(request: EngineRequest): Effect.Effect<ReadonlyArray<number>>;
    /** Deletes what is kept for a job, never a published file. */
    discard(request: EngineRequest): Effect.Effect<void>;
  }
>()("hoard/DownloadEngine") {}
