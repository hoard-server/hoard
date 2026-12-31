/** The torrent half of the in-memory jobs the tests of routes and clients run on. */
import { Effect } from "effect";

import { BUILT_IN_CATEGORIES, detectCategory } from "../../domain/Category.ts";
import { InvalidJobState, isFinished, type Job, JobNotFound } from "../../domain/Job.ts";
import { lastPlace } from "../../domain/queue.ts";
import {
  chosenFiles,
  type JobTorrent,
  mainFileName,
  type Peer,
  sizeOf,
  TorrentExists,
  TorrentRefused,
  TorrentSilent,
} from "../../domain/Torrent.ts";
import type { Jobs, TorrentSource } from "../ports/Jobs.ts";
import { checkedChoice } from "./choice.ts";
import {
  BadTorrent,
  checkedTrackers,
  magnetLink,
  readMagnet,
  readTorrent,
  readTrackers,
} from "./metainfo.ts";
import { madeFiles, makeTorrent } from "./torrent.testing.ts";

/** A torrent of two episodes, a subtitle in a folder and a text file. */
export const TEST_TORRENT = makeTorrent(
  "A series",
  madeFiles({
    "Season 1/Episode 1.mkv": 400_000,
    "Season 1/Episode 2.mkv": 300_000,
    "Subtitles/English.srt": 2000,
    "Read me.txt": 1000,
  }),
  "http://tracker.test/announce",
);

/** Who a running torrent exchanges data with. */
export const TEST_PEERS: ReadonlyArray<Peer> = [
  {
    address: "203.0.113.7:6881",
    program: "qBittorrent 5.1.0",
    share: 1,
    receiveBps: 2_000_000,
    sendBps: 0,
  },
  {
    address: "203.0.113.8:51413",
    program: null,
    share: 0.25,
    receiveBps: 0,
    sendBps: 300_000,
  },
];

/** Its magnet link: the only one somebody answers. */
export const TEST_MAGNET = magnetLink(readTorrent(TEST_TORRENT));

/** The magnet link of a torrent nobody sends the files of. */
export const SILENT_MAGNET = magnetLink({ infoHash: "a".repeat(40), name: "Forgotten" });

const reading = <A>(read: () => A) =>
  Effect.try({
    try: read,
    catch: (error) =>
      new TorrentRefused({ reason: error instanceof BadTorrent ? error.message : String(error) }),
  });

/** What a torrent is, as far as its source says. */
const identify = (source: TorrentSource) =>
  reading(() => {
    if ("magnet" in source) return { ...readMagnet(source.magnet), info: null };
    const info = readTorrent(source.metainfo);
    return { infoHash: info.infoHash, name: info.name, link: magnetLink(info), info };
  });

/**
 * The torrent methods over `jobs`. A web address of a torrent file is
 * {@link TEST_TORRENT}, unless it holds `/broken`, and so is every finished download.
 */
export const fakeTorrents = (
  jobs: Map<string, Job>,
): Pick<
  Jobs["Service"],
  | "inspectTorrent"
  | "createTorrent"
  | "torrent"
  | "filesArrived"
  | "chooseFiles"
  | "stopUpload"
  | "peers"
  | "trackers"
  | "setTrackers"
  | "restartTorrent"
> => {
  const kept = new Map<string, JobTorrent & { readonly infoHash: string }>();
  const trackers = new Map<string, ReadonlyArray<string>>();
  const trackersOf = (id: string) => ({
    trackers: trackers.get(id) ?? readTrackers(TEST_TORRENT),
    changed: trackers.has(id),
  });
  const refuseSame = (infoHash: string) => {
    for (const [id, torrent] of kept) {
      const job = jobs.get(id);
      if (torrent.infoHash === infoHash && job !== undefined && !isFinished(job.state)) {
        return Effect.fail(new TorrentExists({ id, fileName: job.fileName }));
      }
    }
    return Effect.void;
  };
  const find = (id: string) =>
    Effect.gen(function* () {
      const job = jobs.get(id);
      if (job === undefined) return yield* new JobNotFound({ id });
      const torrent = kept.get(id);
      if (torrent === undefined) return yield* new TorrentRefused({ reason: "Not a torrent" });
      return { job, torrent };
    });
  return {
    inspectTorrent: (from) =>
      Effect.gen(function* () {
        if ("link" in from && from.link.url.includes("/broken")) {
          return yield* new TorrentRefused({ reason: "files.example answered 404, not the file" });
        }
        if ("job" in from) {
          const job = jobs.get(from.job);
          if (job === undefined) return yield* new JobNotFound({ id: from.job });
          if (job.state !== "done") return yield* new InvalidJobState(job);
        }
        const source = "link" in from || "job" in from ? { metainfo: TEST_TORRENT } : from;
        const { infoHash, info } = yield* identify(source);
        yield* refuseSame(infoHash);
        if (info === null && infoHash !== readTorrent(TEST_TORRENT).infoHash) {
          return yield* new TorrentSilent({});
        }
        const metainfo = "metainfo" in source ? source.metainfo : TEST_TORRENT;
        return {
          info: info ?? readTorrent(metainfo),
          metainfo: Buffer.from(metainfo).toString("base64"),
        };
      }),
    createTorrent: ({ source, chosen: wanted, category }, creator) =>
      Effect.gen(function* () {
        const { infoHash, name, link, info } = yield* identify(source);
        yield* refuseSame(infoHash);
        if (info === null && wanted !== null) {
          return yield* new TorrentRefused({ reason: "The list of files is not known yet" });
        }
        const chosen = info && (yield* reading(() => checkedChoice(info, wanted)));
        const files = info && chosenFiles(info, chosen);
        const job: Job = {
          id: crypto.randomUUID(),
          url: link,
          engine: "torrent",
          media: null,
          fileName: name,
          state: "queued",
          category:
            category ??
            detectCategory(BUILT_IN_CATEGORIES, {
              fileName: files === null ? name : mainFileName(files),
            }),
          folder: "",
          sizeBytes: files && sizeOf(files),
          doneBytes: 0,
          speedBps: 0,
          error: null,
          createdAt: new Date().toISOString(),
          ...creator,
          finishedAt: null,
          queuePosition: lastPlace([...jobs.values()]),
        };
        jobs.set(job.id, job);
        kept.set(job.id, { infoHash, info, chosen });
        return job;
      }),
    torrent: (id) => Effect.map(find(id), ({ torrent: { info, chosen } }) => ({ info, chosen })),
    peers: (id) =>
      Effect.map(find(id), ({ job }) =>
        job.state === "downloading" || job.uploading === true ? TEST_PEERS : [],
      ),
    trackers: (id) => Effect.map(find(id), () => trackersOf(id)),
    setTrackers: (id, wanted) =>
      Effect.gen(function* () {
        yield* find(id);
        const set = wanted && (yield* reading(() => checkedTrackers(wanted)));
        if (set === null) trackers.delete(id);
        else trackers.set(id, set);
        return trackersOf(id);
      }),
    restartTorrent: (id) => Effect.map(find(id), ({ job }) => job),
    stopUpload: (id) =>
      Effect.gen(function* () {
        const job = jobs.get(id);
        if (job === undefined) return yield* new JobNotFound({ id });
        const { uploading: _uploading, uploadBps: _uploadBps, ...stopped } = job;
        jobs.set(id, stopped);
        return stopped;
      }),
    // What the job has, one chosen file after the other.
    filesArrived: (id) =>
      Effect.map(find(id), ({ job, torrent: { info, chosen } }) => {
        const taken = new Set(info && chosenFiles(info, chosen));
        let left = job.doneBytes;
        const doneBytes = (info?.files ?? []).map((file) => {
          const bytes = taken.has(file) ? Math.min(left, file.sizeBytes) : 0;
          left -= bytes;
          return bytes;
        });
        return { doneBytes, chosen };
      }),
    chooseFiles: (id, wanted) =>
      Effect.gen(function* () {
        const { job, torrent } = yield* find(id);
        if (isFinished(job.state)) return yield* new InvalidJobState({ id, state: job.state });
        const { info } = torrent;
        if (info === null) {
          return yield* new TorrentRefused({ reason: "The list of files is not known yet" });
        }
        const chosen = yield* reading(() => checkedChoice(info, wanted));
        const next = { ...job, sizeBytes: sizeOf(chosenFiles(info, chosen)) };
        jobs.set(id, next);
        kept.set(id, { ...torrent, chosen });
        return next;
      }),
  };
};
