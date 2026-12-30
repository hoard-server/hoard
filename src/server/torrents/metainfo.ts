/** What a `.torrent` file and a magnet link say. */
import {
  hexHash,
  isTracker,
  TORRENT_LIMITS,
  type TorrentFile,
  type TorrentInfo,
} from "../../domain/Torrent.ts";
import { sanitizeFileName } from "../jobs/fileName.ts";
import { type Bencode, type BencodeDictionary, isDictionary, readBencode } from "./bencode.ts";

/** Why a torrent cannot be used, in words that are safe to show. */
export class BadTorrent extends Error {
  override readonly name = "BadTorrent";
}

const utf8 = new TextDecoder();

/** A text of a dictionary; the UTF-8 one where an old program wrote both. */
const textOf = ({ entries }: BencodeDictionary, key: string): string | null => {
  const value = entries.get(`${key}.utf-8`) ?? entries.get(key);
  return value instanceof Uint8Array ? utf8.decode(value) : null;
};

const isSize = (value: Bencode | undefined): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** One part of a path as a name that is safe on disk; a part with nothing left of it is `_`. */
const safePart = (part: string): string => sanitizeFileName(part) ?? "_";

/** A path as a disk may compare it: some tell neither capitals apart nor two ways to write `é`. */
const sameOnDisk = (path: string): string => path.normalize("NFC").toLowerCase();

/** Paths that differ on every disk, also from the folders of others: a taken one gets a number. */
const distinct = (files: ReadonlyArray<TorrentFile>): ReadonlyArray<TorrentFile> => {
  const taken = new Set(
    files.flatMap(({ path }) => {
      const parts = sameOnDisk(path).split("/");
      return parts.slice(1).map((_, at) => parts.slice(0, at + 1).join("/"));
    }),
  );
  /** The next number of each path, so thousands of the same one are not counted from the start. */
  const next = new Map<string, number>();
  return files.map((file) => {
    const key = sameOnDisk(file.path);
    let { path } = file;
    let n = next.get(key) ?? 1;
    for (; taken.has(sameOnDisk(path)); n += 1) {
      const slash = file.path.lastIndexOf("/") + 1;
      path = `${file.path.slice(0, slash)}${n}-${file.path.slice(slash)}`;
    }
    next.set(key, n);
    taken.add(sameOnDisk(path));
    return { ...file, path };
  });
};

/** The files of a torrent of many. Filler between them, which some programs add, is left out. */
const listedFiles = (list: ReadonlyArray<Bencode>): ReadonlyArray<TorrentFile> => {
  if (list.length > TORRENT_LIMITS.files) throw new BadTorrent("The torrent has too many files");
  let total = 0;
  return list.flatMap((entry, at) => {
    if (!isDictionary(entry)) throw new BadTorrent("The torrent's list of files is damaged");
    const { entries } = entry;
    const sizeBytes = entries.get("length");
    const parts = entries.get("path.utf-8") ?? entries.get("path");
    if (
      !isSize(sizeBytes) ||
      !Array.isArray(parts) ||
      parts.length === 0 ||
      parts.length > TORRENT_LIMITS.pathParts
    ) {
      throw new BadTorrent("The torrent's list of files is damaged");
    }
    total += sizeBytes;
    if (!isSize(total)) throw new BadTorrent("The torrent's list of files is damaged");
    if (textOf(entry, "attr")?.includes("p")) return [];
    const path = parts
      .map((part: Bencode) => {
        if (!(part instanceof Uint8Array)) throw new BadTorrent("The torrent's list is damaged");
        return safePart(utf8.decode(part));
      })
      .join("/");
    return [{ index: at + 1, path, sizeBytes }];
  });
};

/**
 * Reads a `.torrent` file.
 *
 * @throws {@link BadTorrent} when it is not one, or one aria2 cannot download.
 */
export const readTorrent = (bytes: Uint8Array): TorrentInfo => {
  if (bytes.length > TORRENT_LIMITS.metainfoBytes) {
    throw new BadTorrent("The torrent file is too large");
  }
  let root: Bencode;
  try {
    root = readBencode(bytes);
  } catch {
    throw new BadTorrent("This is not a torrent file");
  }
  const info = isDictionary(root) ? root.entries.get("info") : undefined;
  const raw = isDictionary(root) ? root.raw.get("info") : undefined;
  if (!isDictionary(info) || raw === undefined) throw new BadTorrent("This is not a torrent file");
  const pieces = info.entries.get("pieces");
  if (!(pieces instanceof Uint8Array)) {
    throw new BadTorrent(
      info.entries.has("file tree")
        ? "This torrent is of the newer kind (v2) only, which aria2 cannot download"
        : "This is not a torrent file",
    );
  }
  const pieceLength = info.entries.get("piece length");
  // A piece's hash is 20 bytes.
  if (!isSize(pieceLength) || pieceLength === 0 || pieces.length % 20 !== 0) {
    throw new BadTorrent("The torrent file is damaged");
  }
  const infoHash = new Bun.CryptoHasher("sha1").update(raw).digest("hex");
  const name = safePart(textOf(info, "name") ?? "");
  const list = info.entries.get("files");
  if (Array.isArray(list)) {
    const files = distinct(listedFiles(list));
    if (files.length === 0) throw new BadTorrent("The torrent has no files");
    return { infoHash, name, folder: true, files };
  }
  const sizeBytes = info.entries.get("length");
  if (!isSize(sizeBytes)) throw new BadTorrent("This is not a torrent file");
  return { infoHash, name, folder: false, files: [{ index: 1, path: name, sizeBytes }] };
};

/** Where a torrent's files lie in it, one after the other. */
export interface TorrentLayout {
  /** Its size with the filler between the files, which {@link readTorrent} leaves out. */
  readonly total: number;
  /** How many files it lists, with the filler; they are numbered from 1. */
  readonly count: number;
  /** As `TorrentInfo.files`, and in that order. */
  readonly files: ReadonlyArray<{ readonly offset: number; readonly sizeBytes: number }>;
}

/** Where the files of a torrent lie; `bytes` is one {@link readTorrent} takes. */
export const readLayout = (bytes: Uint8Array): TorrentLayout => {
  const { files } = readTorrent(bytes);
  const root = readBencode(bytes);
  const info = isDictionary(root) ? root.entries.get("info") : undefined;
  const list = isDictionary(info) ? info.entries.get("files") : undefined;
  if (!Array.isArray(list)) {
    const sizeBytes = files[0]?.sizeBytes ?? 0;
    return { total: sizeBytes, count: 1, files: [{ offset: 0, sizeBytes }] };
  }
  let total = 0;
  const offsets = list.map((entry: Bencode) => {
    const offset = total;
    const size = isDictionary(entry) ? entry.entries.get("length") : 0;
    total += isSize(size) ? size : 0;
    return offset;
  });
  return {
    total,
    count: list.length,
    files: files.map(({ index, sizeBytes }) => ({ offset: offsets[index - 1] ?? 0, sizeBytes })),
  };
};

/** The trackers a `.torrent` file names, those Hoard can ask. */
export const readTrackers = (bytes: Uint8Array): ReadonlyArray<string> => {
  const root = readBencode(bytes);
  if (!isDictionary(root)) return [];
  const tiers = root.entries.get("announce-list");
  const listed = Array.isArray(tiers)
    ? tiers.flatMap((tier: Bencode) => (Array.isArray(tier) ? tier : [tier]))
    : [];
  const named = [root.entries.get("announce"), ...listed].flatMap((each) =>
    each instanceof Uint8Array ? [utf8.decode(each).trim()] : [],
  );
  return [...new Set(named)].filter(isTracker).slice(0, TORRENT_LIMITS.trackers);
};

/** The trackers a magnet link names. */
export const magnetTrackers = (link: string): ReadonlyArray<string> =>
  URL.parse(link)?.searchParams.getAll("tr") ?? [];

/**
 * Trackers as they are stored: each once, without empty lines.
 *
 * @throws {@link BadTorrent} naming the first that is none.
 */
export const checkedTrackers = (typed: ReadonlyArray<string>): ReadonlyArray<string> => {
  // aria2 takes them in one text with commas between them.
  const trackers = [...new Set(typed.map((one) => one.trim().replaceAll(",", "%2C")))].filter(
    (one) => one !== "",
  );
  const wrong = trackers.find((one) => !isTracker(one));
  if (wrong !== undefined) {
    throw new BadTorrent(
      `Not a tracker's address: ${wrong.slice(0, 100)}. It starts with http://, https:// or udp://`,
    );
  }
  if (trackers.length > TORRENT_LIMITS.trackers) {
    throw new BadTorrent(`A torrent can have at most ${TORRENT_LIMITS.trackers} trackers`);
  }
  return trackers;
};

/** What a magnet link says. */
export interface Magnet {
  readonly infoHash: string;
  /** The name it gives; the torrent's own may differ. */
  readonly name: string | null;
  /** The link with only what finds the torrent, for aria2 and to keep. */
  readonly link: string;
}

/** A link that names a torrent, and what helps to find it. */
export const magnetLink = (
  { infoHash, name }: { readonly infoHash: string; readonly name: string | null },
  trackers: ReadonlyArray<string> = [],
): string =>
  [
    `magnet:?xt=urn:btih:${infoHash}`,
    ...(name === null ? [] : [`dn=${encodeURIComponent(name)}`]),
    ...trackers.map((tracker) => `tr=${encodeURIComponent(tracker)}`),
  ].join("&");

/**
 * Reads a magnet link. Its trackers are kept; peers and web addresses it
 * names are not, so a link cannot point Hoard at an address of its choice.
 *
 * @throws {@link BadTorrent} when it is not a link to a torrent Hoard can download.
 */
export const readMagnet = (address: string): Magnet => {
  const url = address.length <= TORRENT_LIMITS.magnetLength ? URL.parse(address) : null;
  if (url?.protocol !== "magnet:") throw new BadTorrent("This is not a magnet link");
  const topics = url.searchParams.getAll("xt");
  const infoHash = topics
    .map((topic) => hexHash(/^urn:btih:(.+)$/i.exec(topic)?.[1] ?? ""))
    .find((hash) => hash !== null);
  if (infoHash === undefined || infoHash === null) {
    throw new BadTorrent(
      topics.some((topic) => /^urn:btmh:/i.test(topic))
        ? "This torrent is of the newer kind (v2) only, which aria2 cannot download"
        : "The magnet link does not name a torrent",
    );
  }
  const shown = url.searchParams.get("dn");
  const name = shown === null ? null : sanitizeFileName(shown);
  const trackers = [...new Set(url.searchParams.getAll("tr"))]
    .filter(isTracker)
    .slice(0, TORRENT_LIMITS.trackers);
  return { infoHash, name, link: magnetLink({ infoHash, name }, trackers) };
};
