import { Context, type Effect, Schema, type Stream } from "effect";

import type { Peer } from "../../domain/Torrent.ts";
import type { EngineRequest } from "./DownloadEngine.ts";

/** A snapshot of a running upload. */
export interface UploadProgress {
  /** Bytes sent since this upload began; it begins anew whenever its program does. */
  readonly sentBytes: number;
  readonly speedBps: number;
}

/** The torrent cannot be uploaded any more. `reason` is safe to show. */
export class UploadEnded extends Schema.TaggedError<UploadEnded>()("UploadEnded", {
  reason: Schema.String,
}) {}

/** The program that uploads has stopped: trying again may go well. */
export class UploadLost extends Schema.TaggedError<UploadLost>()("UploadLost", {
  reason: Schema.String,
}) {}

/** Bounds of all torrents together. */
export interface TorrentLimits {
  /** Bytes per second sent to peers, by all torrents together; `null` for no limit. */
  readonly uploadSpeedLimit: number | null;
  /** Peers each torrent talks to at most; torrents that run already keep theirs. */
  readonly mostPeers: number;
}

/** What torrents do with others: uploading once finished, from what `publish` kept, and who the peers are. */
export class Uploads extends Context.Service<
  Uploads,
  {
    /** Uploads until interrupted; it never ends by itself but in failure. */
    upload(request: EngineRequest): Stream.Stream<UploadProgress, UploadEnded | UploadLost>;
    /** Deletes what was kept for uploading, never a file in the download folder. */
    drop(request: Pick<EngineRequest, "directory" | "jobId">): Effect.Effect<void>;
    /** Who the job's torrent exchanges data with now; nobody while it does not run. */
    peers(jobId: string): Effect.Effect<ReadonlyArray<Peer>>;
    /** Sets the bounds, also of what runs. */
    limit(limits: TorrentLimits): Effect.Effect<void>;
  }
>()("hoard/Uploads") {}
