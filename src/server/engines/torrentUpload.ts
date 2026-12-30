/** Uploading a finished torrent to others, over the aria2 that all torrents share. */
import { existsSync } from "node:fs";

import { Effect, Queue, Stream } from "effect";

import { chosenFiles } from "../../domain/Torrent.ts";
import { EngineError, type EngineRequest } from "../ports/DownloadEngine.ts";
import { type Aria2Lost, Aria2Refused, type TorrentClient } from "../torrents/aria2Rpc.ts";
import { readLayout, readTorrent } from "../torrents/metainfo.ts";
import { stagingDirectory } from "./partialFiles.ts";
import { failureOf, readGid, statusOf, withDownload } from "./torrent.ts";
import { uploadFolder } from "./torrentFiles.ts";

/** How often an upload is asked how far it is. */
const POLL = "1 second";

/** Bounds of one upload. */
export interface UploadLimits {
  /** Bytes per second it may send; `null` for no limit. */
  readonly speedLimit: number | null;
  /** Peers it talks to at most; `null` for as many as aria2 likes. */
  readonly mostPeers: number | null;
}

/** A snapshot of a running upload. */
export interface UploadProgress {
  /** Bytes sent since this upload began; it begins anew whenever aria2 does. */
  readonly sentBytes: number;
  readonly speedBps: number;
}

/**
 * Uploads what {@link keepForUpload} kept, until interrupted. Fails when that
 * is not all of the torrent any more: the files are the ones in the download
 * folder, so aria2 must never get to mend one that a person has changed.
 */
export const uploadTorrent = (
  client: TorrentClient,
  request: EngineRequest,
  { speedLimit, mostPeers }: UploadLimits,
): Stream.Stream<UploadProgress, EngineError | Aria2Lost> =>
  Stream.callback<UploadProgress, EngineError | Aria2Lost>(
    (queue) =>
      Effect.gen(function* () {
        const { torrent } = request;
        const folder = uploadFolder(stagingDirectory(request.directory, request.jobId));
        if (torrent === undefined || !existsSync(folder)) {
          return yield* new EngineError({ reason: "The files to upload are no longer there" });
        }
        const { metainfo, chosen } = torrent;
        const { count } = readLayout(metainfo);
        const start = async (options: Readonly<Record<string, string>>) =>
          readGid(
            await client.call("addTorrent", Buffer.from(metainfo).toString("base64"), [], {
              ...(await client.proxied()),
              dir: folder,
              "select-file": chosenFiles(readTorrent(metainfo), chosen)
                .map(({ index }) => index)
                .join(","),
              "index-out": Array.from({ length: count }, (_, at) => `${at + 1}=${at + 1}`),
              // Hoard decides when it is enough.
              "seed-ratio": "0.0",
              ...options,
            }),
          );

        // Only reads the files; no peer is met yet.
        yield* withDownload(
          client,
          () => start({ "check-integrity": "true", "hash-check-only": "true" }),
          (gid) =>
            Effect.gen(function* () {
              while (true) {
                const status = yield* statusOf(client, gid);
                if (status.status === "complete" && status.completedLength === status.totalLength) {
                  return;
                }
                if (status.status === "complete" || status.status === "error") {
                  return yield* new EngineError({
                    reason: "The files have changed since they were downloaded",
                  });
                }
                yield* Effect.sleep("250 millis");
              }
            }),
        );

        return yield* withDownload(
          client,
          () =>
            start({
              "bt-seed-unverified": "true",
              ...(speedLimit === null ? {} : { "max-upload-limit": `${speedLimit}` }),
              ...(mostPeers === null ? {} : { "bt-max-peers": `${mostPeers}` }),
            }),
          (gid) =>
            Effect.gen(function* () {
              while (true) {
                const status = yield* statusOf(client, gid);
                if (status.status !== "active") {
                  return yield* new EngineError({ reason: failureOf(status) });
                }
                Queue.offerUnsafe(queue, {
                  sentBytes: status.uploadLength ?? 0,
                  speedBps: status.uploadSpeed ?? 0,
                });
                yield* Effect.sleep(POLL);
              }
            }),
        );
      }).pipe(
        Effect.catchIf(
          (error): error is Aria2Refused => error instanceof Aria2Refused,
          () => Effect.fail(new EngineError({ reason: "aria2 did not accept the torrent" })),
        ),
      ),
    // Only the latest snapshot matters.
    { bufferSize: 1, strategy: "sliding" },
  );
