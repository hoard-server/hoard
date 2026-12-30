/** Uploading a finished torrent to others, over the aria2 that all torrents share. */
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { Effect, Queue, Stream } from "effect";

import { chosenFiles } from "../../domain/Torrent.ts";
import type { EngineRequest } from "../ports/DownloadEngine.ts";
import { UploadEnded, UploadLost, type UploadProgress } from "../ports/Uploads.ts";
import { Aria2Lost, Aria2Refused, type TorrentClient } from "../torrents/aria2Rpc.ts";
import { readLayout, readTorrent } from "../torrents/metainfo.ts";
import { stagingDirectory } from "./partialFiles.ts";
import { failureOf, readGid, running, statusOf, trackerOptions, withDownload } from "./torrent.ts";
import { uploadFolder } from "./torrentFiles.ts";

/** How often an upload is asked how far it is. */
const POLL = "1 second";

const changed = () =>
  new UploadEnded({ reason: "The files have changed since they were downloaded" });

/**
 * Uploads what {@link keepForUpload} kept, until interrupted. Fails when that
 * is not all of the torrent any more: the files are the ones in the download
 * folder, so aria2 must never get to mend one that a person has changed.
 */
export const uploadTorrent = (
  client: TorrentClient,
  request: EngineRequest,
): Stream.Stream<UploadProgress, UploadEnded | UploadLost> =>
  Stream.callback<UploadProgress, UploadEnded | UploadLost>(
    (queue) =>
      Effect.gen(function* () {
        const { torrent } = request;
        const folder = uploadFolder(stagingDirectory(request.directory, request.jobId));
        if (torrent === undefined || !existsSync(folder)) {
          return yield* new UploadEnded({ reason: "The files to upload are no longer there" });
        }
        const { metainfo, chosen } = torrent;
        const { count } = readLayout(metainfo);
        const files = chosenFiles(readTorrent(metainfo), chosen);
        // Even to check a file, aria2 first cuts off what is longer than the torrent says.
        const sizeOf = (index: number) =>
          statSync(join(folder, `${index}`), { throwIfNoEntry: false })?.size;
        if (files.some(({ index, sizeBytes }) => sizeOf(index) !== sizeBytes)) {
          return yield* changed();
        }
        // With a part of the files, aria2 notes how much it has sent, and would go on from
        // there. The upload is counted by run, so each starts at nothing.
        for (const name of readdirSync(folder)) {
          if (name.endsWith(".aria2")) rmSync(join(folder, name), { force: true });
        }
        const start = async (options: Readonly<Record<string, string>>) =>
          readGid(
            await client.call("addTorrent", Buffer.from(metainfo).toString("base64"), [], {
              ...(await client.proxied()),
              dir: folder,
              "select-file": files.map(({ index }) => index).join(","),
              "index-out": Array.from({ length: count }, (_, at) => `${at + 1}=${at + 1}`),
              // Hoard decides when it is enough.
              "seed-ratio": "0.0",
              ...trackerOptions(torrent),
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
                  return yield* changed();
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
            }),
          (gid) =>
            running(
              client,
              request.jobId,
              gid,
              Effect.gen(function* () {
                while (true) {
                  const status = yield* statusOf(client, gid);
                  // It waits for a moment before it starts.
                  if (status.status !== "active" && status.status !== "waiting") {
                    return yield* new UploadEnded({ reason: failureOf(status) });
                  }
                  Queue.offerUnsafe(queue, {
                    sentBytes: status.uploadLength ?? 0,
                    speedBps: status.uploadSpeed ?? 0,
                  });
                  yield* Effect.sleep(POLL);
                }
              }),
            ),
        );
      }).pipe(
        Effect.mapError((error) => {
          if (error instanceof Aria2Lost) return new UploadLost({ reason: error.message });
          return error instanceof Aria2Refused
            ? new UploadEnded({ reason: "aria2 did not accept the torrent" })
            : error;
        }),
      ),
    // Only the latest snapshot matters.
    { bufferSize: 1, strategy: "sliding" },
  );
