/** Torrents as the server, the dashboard and the extension speak of them. */
import { Schema } from "effect";

import type { Job } from "./Job.ts";

/** Bounds of what Hoard takes from a torrent. */
export const TORRENT_LIMITS = {
  /** Largest `.torrent` file, in bytes. A request carries it as base64, a third longer. */
  metainfoBytes: 5 * 1024 * 1024,
  files: 20_000,
  /** Folders and the name of one file together, as parts of its path. */
  pathParts: 32,
  /** Longest magnet link, in characters. */
  magnetLength: 8192,
  /** Trackers of one torrent; more only slow the search down. */
  trackers: 50,
  trackerLength: 2048,
} as const;

/** One file a torrent holds. */
export const TorrentFile = Schema.Struct({
  /** Its number in the torrent, from 1; a choice of files names these. */
  index: Schema.Int,
  /** Its path inside the torrent with `/` between the parts, each safe to use as a file name. */
  path: Schema.String,
  sizeBytes: Schema.Finite,
});

/** Decoded form of {@link TorrentFile}. */
export type TorrentFile = typeof TorrentFile.Type;

/** What a torrent holds, as its `.torrent` file says. */
export const TorrentInfo = Schema.Struct({
  /** What tells torrents apart: 40 lower-case hexadecimal digits. */
  infoHash: Schema.String,
  name: Schema.String,
  /** Whether it is a folder of files, even of one; else it is that one file. */
  folder: Schema.Boolean,
  files: Schema.Array(TorrentFile),
});

/** Decoded form of {@link TorrentInfo}. */
export type TorrentInfo = typeof TorrentInfo.Type;

/** A torrent looked at before it is added: what it holds, and the file to add it with. */
export const TorrentOffer = Schema.Struct({
  info: TorrentInfo,
  /** The `.torrent` file as base64, also for a magnet link: adding it needs no second search. */
  metainfo: Schema.String,
});

/** Decoded form of {@link TorrentOffer}. */
export type TorrentOffer = typeof TorrentOffer.Type;

/** What a torrent job takes. */
export const JobTorrent = Schema.Struct({
  /** `null` while a magnet link's list of files has not been found. */
  info: Schema.NullOr(TorrentInfo),
  /** The numbers of the files to take; `null` for all. */
  chosen: Schema.NullOr(Schema.Array(Schema.Int)),
});

/** Decoded form of {@link JobTorrent}. */
export type JobTorrent = typeof JobTorrent.Type;

/** How much has arrived of each file of a torrent job, and which it takes. */
export const FilesArrived = Schema.Struct({
  /** Bytes, in the order of `TorrentInfo.files`; empty while that list is not known. */
  doneBytes: Schema.Array(Schema.Finite),
  /** The files it takes, as `JobTorrent.chosen`: another page may have changed them since. */
  chosen: Schema.NullOr(Schema.Array(Schema.Int)),
});

/** Decoded form of {@link FilesArrived}. */
export type FilesArrived = typeof FilesArrived.Type;

/** Somebody a torrent exchanges data with. */
export const Peer = Schema.Struct({
  /** Its address and port, which tell it apart. */
  address: Schema.String,
  /** The program it says it is; `null` when it says nothing known. */
  program: Schema.NullOr(Schema.String),
  /** How much of the torrent it has, from 0 to 1. */
  share: Schema.Finite,
  /** Bytes per second that come from it. */
  receiveBps: Schema.Finite,
  /** Bytes per second it is sent. */
  sendBps: Schema.Finite,
});

/** Decoded form of {@link Peer}. */
export type Peer = typeof Peer.Type;

/** The trackers a torrent job asks for peers. */
export const JobTrackers = Schema.Struct({
  trackers: Schema.Array(Schema.String),
  /** A person changed them: they are not the torrent's own. */
  changed: Schema.Boolean,
});

/** Decoded form of {@link JobTrackers}. */
export type JobTrackers = typeof JobTrackers.Type;

/** Whether an address can be a tracker's. */
export const isTracker = (address: string): boolean =>
  address.length <= TORRENT_LIMITS.trackerLength &&
  /^(?:https?|udp):\/\/[^\s\u0000-\u001f/]+/i.test(address) &&
  !/[\s\u0000-\u001f]/.test(address) &&
  // A host, and a port there can be.
  URL.canParse(address);

/** An unfinished job downloads this torrent already. */
export class TorrentExists extends Schema.TaggedError<TorrentExists>()("TorrentExists", {
  id: Schema.String,
  /** `null` when it is not known yet. */
  fileName: Schema.NullOr(Schema.String),
}) {}

/** The torrent cannot be used. `reason` is safe to show. */
export class TorrentRefused extends Schema.TaggedError<TorrentRefused>()("TorrentRefused", {
  reason: Schema.String,
}) {}

/** Nobody has sent the list of files a magnet link stands for, in the time there was. */
export class TorrentSilent extends Schema.TaggedError<TorrentSilent>()("TorrentSilent", {}) {}

/** The status that says {@link TorrentSilent}, and nothing else. */
export const SILENT_STATUS = 424;

/** Whether an address is a magnet link, whatever it holds. */
export const isMagnet = (address: string): boolean => /^magnet:\?/i.test(address);

/** The name a magnet link gives its torrent; `null` when it gives none. */
export const magnetName = (link: string): string | null =>
  URL.parse(link)?.searchParams.get("dn")?.trim() || null;

/** Whether a file is a torrent's, from its name and what its server says it is. */
export const isTorrentFile = (fileName: string, contentType: string | null = null): boolean =>
  /\.torrent$/i.test(fileName.trim()) || contentType === "application/x-bittorrent";

/** Whether a job is a finished download of a torrent file, which can be opened. */
export const isDownloadedTorrentFile = ({
  engine,
  state,
  fileName,
}: Pick<Job, "engine" | "state" | "fileName">): boolean =>
  engine !== "torrent" && state === "done" && fileName !== null && isTorrentFile(fileName);

/** The files a job takes; `null` for all. */
export const chosenFiles = (
  { files }: TorrentInfo,
  chosen: ReadonlyArray<number> | null,
): ReadonlyArray<TorrentFile> => {
  if (chosen === null) return files;
  const wanted = new Set(chosen);
  return files.filter(({ index }) => wanted.has(index));
};

/** Their size together. */
export const sizeOf = (files: ReadonlyArray<TorrentFile>): number =>
  files.reduce((total, { sizeBytes }) => total + sizeBytes, 0);

/** The name of the largest file, which says best what a torrent is. */
export const mainFileName = (files: ReadonlyArray<TorrentFile>): string | null => {
  let main: TorrentFile | undefined;
  for (const file of files) {
    if (main === undefined || file.sizeBytes > main.sizeBytes) main = file;
  }
  return main?.path.split("/").at(-1) ?? null;
};

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** A torrent's hash in hexadecimal, from either of the ways links write it; `null` for neither. */
export const hexHash = (written: string): string | null => {
  const hash = written.toLowerCase();
  if (/^[0-9a-f]{40}$/.test(hash)) return hash;
  if (!/^[a-z2-7]{32}$/.test(hash)) return null;
  const bits = [...hash].map((c) => BASE32.indexOf(c).toString(2).padStart(5, "0")).join("");
  return (bits.match(/.{4}/g) ?? []).map((four) => Number.parseInt(four, 2).toString(16)).join("");
};
