/** The torrent engine, over the aria2 that all torrents share. */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { Effect, Queue, Schema, Stream } from "effect";

import {
  chosenFiles,
  sizeOf,
  TORRENT_LIMITS,
  type TorrentFile,
  type TorrentInfo,
} from "../../domain/Torrent.ts";
import {
  type DownloadEngine,
  EngineError,
  type EngineProgress,
  type EngineRequest,
  type Note,
  ResumableFailure,
} from "../ports/DownloadEngine.ts";
import { Aria2Lost, Aria2Refused, type TorrentClient } from "../torrents/aria2Rpc.ts";
import { type Magnet, readLayout, readTorrent } from "../torrents/metainfo.ts";
import {
  isComplete,
  isPublished,
  markComplete,
  publishStaged,
  removeJobFiles,
  stagingDirectory,
} from "./partialFiles.ts";
import { arriving, keepForUpload } from "./torrentFiles.ts";
import { type Arrived, bytesOf, mapOf, readBitfield, readControl } from "./pieceMap.ts";

/** How often a running torrent is asked how far it is. */
const POLL = "1 second";

/** How many times a torrent is put back after the shared aria2 was lost, before it is paused. */
const MOST_LOST = 5;

/** aria2's error codes worth words of their own; the numbers are those of its exit statuses. */
const REASONS: Readonly<Record<string, string>> = {
  "9": "Not enough disk space",
  "12": "This torrent is being downloaded already",
  "15": "Could not open a file of the torrent",
  "16": "Could not create a file of the torrent",
  "17": "The disk could not be read or written",
  "18": "Could not create a folder for the torrent",
};

/** What `aria2.tellStatus` answers, as far as it is used. Its numbers are texts. */
const Status = Schema.Struct({
  status: Schema.Literals(["active", "waiting", "paused", "error", "complete", "removed"]),
  totalLength: Schema.FiniteFromString,
  completedLength: Schema.FiniteFromString,
  downloadSpeed: Schema.FiniteFromString,
  pieceLength: Schema.optionalKey(Schema.FiniteFromString),
  numPieces: Schema.optionalKey(Schema.FiniteFromString),
  bitfield: Schema.optionalKey(Schema.String),
  errorCode: Schema.optionalKey(Schema.String),
  uploadLength: Schema.optionalKey(Schema.FiniteFromString),
  uploadSpeed: Schema.optionalKey(Schema.FiniteFromString),
});
type Status = typeof Status.Type;

const readStatus = Schema.decodeUnknownSync(Status);
/** The number aria2 gives a download. */
export const readGid = Schema.decodeUnknownSync(Schema.String);
const STATUS_KEYS = Object.keys(Status.fields);

/** Where the finished files get their names, before they move to the download folder. */
const named = (staging: string): string => join(staging, "named");

/** Stops one download and forgets it. What it has stays on the disk. */
const drop = async (client: TorrentClient, gid: string): Promise<void> => {
  try {
    await client.call("forceRemove", gid);
  } catch {
    // It has ended by itself, or aria2 is gone.
  }
  // Its state is saved as it goes, so wait until it has.
  for (let n = 0; n < 100; n += 1) {
    try {
      const { status } = readStatus(await client.call("tellStatus", gid, STATUS_KEYS));
      if (status === "removed" || status === "complete" || status === "error") {
        await client.call("removeDownloadResult", gid);
        return;
      }
    } catch {
      return;
    }
    await Bun.sleep(50);
  }
};

/** Runs `use` on what `add` started; however it ends, aria2 lets go of it. */
export const withDownload = <A, E>(
  client: TorrentClient,
  add: () => Promise<string>,
  use: (gid: string) => Effect.Effect<A, E>,
): Effect.Effect<A, E | Aria2Lost | Aria2Refused> =>
  Effect.acquireUseRelease(Effect.tryPromise({ try: add, catch: known }), use, (gid) =>
    Effect.promise(() => drop(client, gid)),
  );

/** Runs `use` while it is known which of aria2's downloads is the job's, so its peers can be asked for. */
export const running = <A, E>(
  client: TorrentClient,
  jobId: string,
  gid: string,
  use: Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.acquireUseRelease(
    Effect.sync(() => client.runs.set(jobId, gid)),
    () => use,
    () =>
      Effect.sync(() => {
        // Not the number of a run that began since.
        if (client.runs.get(jobId) === gid) client.runs.delete(jobId);
      }),
  );

/** The trackers a person set, in place of the torrent's own. */
export const trackerOptions = (
  torrent: EngineRequest["torrent"],
): Readonly<Record<string, string>> =>
  torrent?.trackers === undefined
    ? {}
    : { "bt-exclude-tracker": "*", "bt-tracker": torrent.trackers.join(",") };

/** aria2's own two errors; anything else is a mistake of Hoard's. */
const known = (error: unknown): Aria2Lost | Aria2Refused => {
  if (error instanceof Aria2Lost || error instanceof Aria2Refused) return error;
  throw error;
};

/** How far a download is. */
export const statusOf = (client: TorrentClient, gid: string) =>
  Effect.tryPromise({
    try: async () => readStatus(await client.call("tellStatus", gid, STATUS_KEYS)),
    catch: (error) =>
      // One that does not know the download has taken the place of the one it was given to.
      known(error) instanceof Aria2Refused ? new Aria2Lost("aria2 has stopped") : known(error),
  });

/** Why a download failed, in words. */
export const failureOf = ({ errorCode }: Status): string =>
  REASONS[errorCode ?? ""] ?? `aria2 failed with status ${errorCode ?? "unknown"}`;

/**
 * Gets a magnet link's `.torrent` from its peers. It may never come: the
 * caller sets how long to wait, and interrupts.
 *
 * @param directory - The download folder; only Hoard's own folder in it is used.
 */
export const fetchMetainfo = (
  client: TorrentClient,
  { link, infoHash }: Magnet,
  directory: string,
): Effect.Effect<Uint8Array, EngineError> => {
  const folder = join(directory, ".hoard", "magnets", crypto.randomUUID());
  const saved = join(folder, `${infoHash}.torrent`);
  return withDownload(
    client,
    async () => {
      // aria2 does not make this folder, and says nothing when it cannot save there.
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const options = {
        ...(await client.proxied()),
        dir: folder,
        "bt-metadata-only": "true",
        "bt-save-metadata": "true",
      };
      return readGid(await client.call("addUri", [link], options));
    },
    (gid) =>
      Effect.gen(function* () {
        while (true) {
          const status = yield* statusOf(client, gid);
          if (status.status === "error") {
            return yield* new EngineError({ reason: failureOf(status) });
          }
          if (status.status === "complete" && existsSync(saved)) break;
          yield* Effect.sleep("250 millis");
        }
        const bytes = yield* Effect.sync(() => new Uint8Array(readFileSync(saved)));
        if (bytes.length > TORRENT_LIMITS.metainfoBytes) {
          return yield* new EngineError({ reason: "The torrent file is too large" });
        }
        return bytes;
      }),
  ).pipe(
    Effect.mapError((error) =>
      error instanceof EngineError
        ? error
        : new EngineError({ reason: "Could not get the torrent's list of files" }),
    ),
    Effect.ensuring(Effect.sync(() => rmSync(folder, { recursive: true, force: true }))),
  );
};

/** What had arrived when aria2 last wrote it down, as it does when it stops. */
const writtenDown = (staging: string): Arrived | null => {
  try {
    const folder = arriving(staging);
    const control = readdirSync(folder).find((name) => name.endsWith(".aria2"));
    return control === undefined ? null : readControl(readFileSync(join(folder, control)));
  } catch {
    // Nothing has arrived yet, or it is being written just now.
    return null;
  }
};

/** Gives the chosen files their names. Called again after a crash, it goes on where it was. */
const nameFiles = (staging: string, info: TorrentInfo, files: ReadonlyArray<TorrentFile>) => {
  const root = info.folder ? join(named(staging), info.name) : named(staging);
  for (const { index, path, sizeBytes } of files) {
    const from = join(arriving(staging), `${index}`);
    const to = join(root, path);
    if (existsSync(from)) {
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
    } else if (!existsSync(to)) {
      if (sizeBytes > 0) throw new Error("A file of the torrent is missing");
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, "");
    }
  }
};

/** The torrent engine. */
export const makeTorrentEngine = (client: TorrentClient): DownloadEngine["Service"] => {
  /** What has arrived of each job that runs. */
  const live = new Map<string, Arrived>();
  /** Finished transfers whose note could not be written; forgotten on restart. */
  const unnoted = new Set<string>();

  const stagingOf = ({ directory, jobId }: EngineRequest) => stagingDirectory(directory, jobId);

  /** A failed note must not fail the transfer, which would delete the bytes. */
  const noteComplete = (request: EngineRequest) => {
    try {
      markComplete(stagingOf(request));
    } catch {
      unnoted.add(request.jobId);
      console.warn(`Could not note that job ${request.jobId} has downloaded`);
    }
  };

  const hasAll = (request: EngineRequest): boolean =>
    unnoted.has(request.jobId) || isComplete(stagingOf(request));

  /** What a job takes of its torrent, or why it cannot. */
  const planOf = ({ torrent }: EngineRequest) => {
    if (torrent === undefined) throw new Error("A torrent job without its torrent");
    const info = readTorrent(torrent.metainfo);
    const files = chosenFiles(info, torrent.chosen);
    if (files.length === 0) throw new Error("A torrent job without files");
    return { info, files, metainfo: torrent.metainfo };
  };

  const add = async (request: EngineRequest): Promise<string> => {
    const { files, metainfo } = planOf(request);
    const { count } = readLayout(metainfo);
    const folder = arriving(stagingOf(request));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const options = {
      ...(await client.proxied()),
      dir: folder,
      "select-file": files.map(({ index }) => index).join(","),
      "index-out": Array.from({ length: count }, (_, at) => `${at + 1}=${at + 1}`),
      // Stops as soon as the chosen files are here.
      "seed-time": "0",
      continue: "true",
      ...trackerOptions(request.torrent),
      "allow-overwrite": "true",
      ...(request.speedLimit === null ? {} : { "max-download-limit": `${request.speedLimit}` }),
    };
    return readGid(
      await client.call("addTorrent", Buffer.from(metainfo).toString("base64"), [], options),
    );
  };

  /** Follows one download to its end. */
  const follow = (
    request: EngineRequest,
    gid: string,
    show: (progress: EngineProgress) => void,
  ): Effect.Effect<void, EngineError | Aria2Lost | Aria2Refused> =>
    Effect.gen(function* () {
      const { info, files, metainfo } = planOf(request);
      const sizeBytes = sizeOf(files);
      const { total } = readLayout(metainfo);
      while (true) {
        const status = yield* statusOf(client, gid);
        if (status.status === "complete") {
          noteComplete(request);
          return;
        }
        if (status.status === "error") return yield* new EngineError({ reason: failureOf(status) });
        const { totalLength, completedLength, pieceLength, bitfield } = status;
        // aria2 counts whole pieces, which reach into files that were not chosen.
        const arrived =
          bitfield === undefined || pieceLength === undefined
            ? null
            : readBitfield(bitfield, pieceLength, total);
        if (arrived !== null) live.set(request.jobId, arrived);
        const share = totalLength > 0 ? completedLength / totalLength : 0;
        show({
          phase: "downloading",
          fileName: info.name,
          sizeBytes,
          doneBytes: Math.min(sizeBytes, Math.floor(share * sizeBytes)),
          speedBps: status.downloadSpeed,
          pieces: arrived && mapOf(arrived),
          sentBytes: status.uploadLength ?? 0,
          uploadBps: status.uploadSpeed ?? 0,
        });
        yield* Effect.sleep(POLL);
      }
    }).pipe(Effect.ensuring(Effect.sync(() => live.delete(request.jobId))));

  const download = (request: EngineRequest, note: Note) =>
    Stream.callback<EngineProgress, EngineError | ResumableFailure>(
      (queue) =>
        Effect.gen(function* () {
          let latest: EngineProgress | null = null;
          const show = (progress: EngineProgress) => {
            latest = progress;
            Queue.offerUnsafe(queue, progress);
          };
          for (let lost = 0; ; lost += 1) {
            const ended = yield* withDownload(
              client,
              () => add(request),
              (gid) => running(client, request.jobId, gid, follow(request, gid, show)),
            ).pipe(
              Effect.as(null),
              Effect.catchIf(
                (error): error is Aria2Lost | Aria2Refused => !(error instanceof EngineError),
                (error) => Effect.succeed(error),
              ),
            );
            if (ended === null) return yield* Queue.end(queue);
            if (ended instanceof Aria2Refused) {
              return yield* new EngineError({ reason: "aria2 did not accept the torrent" });
            }
            // The server may be shutting down too: let it interrupt first.
            yield* Effect.sleep("2 seconds");
            if (lost >= MOST_LOST) return yield* new ResumableFailure({ reason: ended.message });
            note("warning", `${ended.message}; starting it again`);
            if (latest !== null) show({ ...(latest as EngineProgress), speedBps: 0 });
          }
        }),
      // Only the latest snapshot matters.
      { bufferSize: 1, strategy: "sliding" },
    );

  return {
    download,
    completed: (request) => Effect.sync(() => hasAll(request)),
    publish: (request, folderFor) =>
      Effect.try({
        try: () => {
          const staging = stagingOf(request);
          const { info, files } = planOf(request);
          // Not when it was published before: then its files are not here any more.
          if (!isPublished(staging, named(staging))) {
            if (request.torrent?.keep === true) keepForUpload(staging);
            nameFiles(staging, info, files);
          }
          return publishStaged(
            staging,
            request.directory,
            folderFor,
            named(staging),
            sizeOf(files),
          );
        },
        catch: () => new EngineError({ reason: "Could not save the files to the download folder" }),
      }),
    arrived: (request) =>
      Effect.sync(() => {
        const { info, files, metainfo } = planOf(request);
        if (hasAll(request)) {
          const here = new Set(files.map(({ index }) => index));
          return info.files.map(({ index, sizeBytes }) => (here.has(index) ? sizeBytes : 0));
        }
        const arrived = live.get(request.jobId) ?? writtenDown(stagingOf(request));
        return arrived === null
          ? info.files.map(() => 0)
          : bytesOf(arrived, readLayout(metainfo).files);
      }),
    discard: (request) =>
      Effect.sync(() => {
        unnoted.delete(request.jobId);
        removeJobFiles(stagingOf(request));
      }),
  };
};
