/**
 * Which files of a torrent to take: the choice, how the list shows it, and what
 * it comes to. Shared by the dashboard and the extension, so both choose alike.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { type Category, detectCategory, OTHER } from "../domain/Category.ts";
import type { JobState } from "../domain/Job.ts";
import { mainFileName, sizeOf, type TorrentFile, type TorrentInfo } from "../domain/Torrent.ts";
import { shortSize } from "./media.ts";

/** The choice of files, and what the list shows of them. */
export const Picks = Schema.Struct({
  /** The numbers of the files that are not taken: at the start, none. */
  skipped: Schema.Array(Schema.Int),
  /** The folders whose files are folded away. */
  folded: Schema.Array(Schema.String),
  /** What the names are searched for. */
  find: Schema.String,
});

/** Decoded form of {@link Picks}. */
export type Picks = typeof Picks.Type;

/** Every file, and all of them in sight. */
export const NO_PICKS: Picks = { skipped: [], folded: [], find: "" };

/** What a person does to the list. */
export const Pick = UiSchema.TaggedEnum({
  ToggledFile: { index: Schema.Int },
  /** A folder's box, or the one for all files with `null`. Only files in sight of the search change. */
  ToggledFiles: { folder: Schema.NullOr(Schema.String) },
  FoldedFolder: { folder: Schema.String },
  Searched: { find: Schema.String },
});

/** Decoded form of {@link Pick}. */
export type Pick = typeof Pick.Type;

/** The folder a file is in, with `/` between its parts; empty for the torrent's own. */
export const folderOf = ({ path }: TorrentFile): string =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** A file's name without its folder. */
export const nameOf = ({ path }: TorrentFile): string => path.slice(path.lastIndexOf("/") + 1);

/** The files the search finds, by any part of their path. */
const found = ({ files }: TorrentInfo, find: string): ReadonlyArray<TorrentFile> => {
  const wanted = find.trim().toLocaleLowerCase();
  return wanted === ""
    ? files
    : files.filter(({ path }) => path.toLocaleLowerCase().includes(wanted));
};

/** The choice after something was done to the list. */
export const applyPick = (picks: Picks, info: TorrentInfo, pick: Pick): Picks =>
  Pick.match(pick, {
    ToggledFile: ({ index }) => ({
      ...picks,
      skipped: picks.skipped.includes(index)
        ? picks.skipped.filter((one) => one !== index)
        : [...picks.skipped, index],
    }),
    ToggledFiles: ({ folder }) => {
      const meant = found(info, picks.find)
        .filter((file) => folder === null || folderOf(file) === folder)
        .map(({ index }) => index);
      const skipped = new Set(picks.skipped);
      // One that is mixed becomes whole first, as a mixed box does.
      const take = meant.some((index) => skipped.has(index));
      for (const index of meant) {
        if (take) skipped.delete(index);
        else skipped.add(index);
      }
      return { ...picks, skipped: [...skipped] };
    },
    FoldedFolder: ({ folder }) => ({
      ...picks,
      folded: picks.folded.includes(folder)
        ? picks.folded.filter((one) => one !== folder)
        : [...picks.folded, folder],
    }),
    Searched: ({ find }) => ({ ...picks, find }),
  });

/** A box's state: all ticked, some, or none. */
export type Ticked = "all" | "some" | "none";

/** One folder as listed, or the files beside the folders when its name is empty. */
export interface FolderRow {
  readonly folder: string;
  readonly ticked: Ticked;
  readonly sizeBytes: number;
  readonly folded: boolean;
  /** Those to draw: none while folded, and not all of a very long list. */
  readonly files: ReadonlyArray<{ readonly file: TorrentFile; readonly taken: boolean }>;
}

/** The list as it is drawn. */
export interface FileRows {
  /** Folders first, then the files beside them. */
  readonly folders: ReadonlyArray<FolderRow>;
  readonly ticked: Ticked;
  /** Files in open folders that {@link MAX_ROWS} left out. */
  readonly hidden: number;
}

/** Files drawn at once: more would make every tick slow. The search reaches the others. */
export const MAX_ROWS = 500;

const tickedOf = (taken: number, all: number): Ticked =>
  taken === 0 ? "none" : taken === all ? "all" : "some";

/** The rows of the list. A search opens every folder it finds something in. */
export const rowsOf = (info: TorrentInfo, picks: Picks): FileRows => {
  const skipped = new Set(picks.skipped);
  const files = found(info, picks.find);
  const byFolder = Map.groupBy(files, folderOf);
  const names = [...byFolder.keys()].filter((name) => name !== "");
  const searching = picks.find.trim() !== "";
  let left = MAX_ROWS;
  let hidden = 0;
  const folders = [...names, ...(byFolder.has("") ? [""] : [])].map((folder): FolderRow => {
    const inside = byFolder.get(folder) ?? [];
    const folded = !searching && picks.folded.includes(folder);
    const drawn = folded ? [] : inside.slice(0, left);
    left -= drawn.length;
    if (!folded) hidden += inside.length - drawn.length;
    return {
      folder,
      ticked: tickedOf(inside.filter(({ index }) => !skipped.has(index)).length, inside.length),
      sizeBytes: sizeOf(inside),
      folded,
      files: drawn.map((file) => ({ file, taken: !skipped.has(file.index) })),
    };
  });
  const taken = files.filter(({ index }) => !skipped.has(index)).length;
  return { folders, ticked: tickedOf(taken, files.length), hidden };
};

/** The files that are taken. */
export const takenFiles = (
  { files }: TorrentInfo,
  { skipped }: Picks,
): ReadonlyArray<TorrentFile> => {
  const left = new Set(skipped);
  return files.filter(({ index }) => !left.has(index));
};

/** The choice as the server takes it: the files' numbers, `null` for all. */
export const sentFiles = (info: TorrentInfo, picks: Picks): ReadonlyArray<number> | null =>
  picks.skipped.length === 0 ? null : takenFiles(info, picks).map(({ index }) => index);

/** The choice a job has, as the list starts from it. */
export const picksOf = ({ files }: TorrentInfo, chosen: ReadonlyArray<number> | null): Picks => {
  if (chosen === null) return NO_PICKS;
  const taken = new Set(chosen);
  const skipped = files.filter(({ index }) => !taken.has(index)).map(({ index }) => index);
  return { ...NO_PICKS, skipped };
};

/** How many files `after` takes that `before` skipped, and the other way round. */
export const changedFiles = (
  before: Picks,
  after: Picks,
): { readonly added: number; readonly dropped: number } => {
  const was = new Set(before.skipped);
  const is = new Set(after.skipped);
  return { added: was.difference(is).size, dropped: is.difference(was).size };
};

/** What a running torrent says while {@link PEERS_HINT} is so: `Job.waitingForPeers`. */
export const PEERS_LABEL = "Waiting for peers";

/** What that means, for who has not met the word. */
export const PEERS_HINT =
  "Peers are the people who share this torrent. None has sent anything for a while. Hoard goes on looking, and other downloads go first meanwhile.";

/** How far a torrent's files are, as the server has it: ticks that are not applied change nothing. */
export interface FilesProgress {
  readonly state: JobState;
  /** The files it downloads. */
  readonly kept: Picks;
  /** Bytes that have arrived, in the order of the files. */
  readonly doneBytes: ReadonlyArray<number>;
}

/** How far a file is, or a folder with what is taken of it. */
export interface FileProgress {
  readonly status:
    "Downloaded" | "Downloading" | "Waiting" | "Paused" | "Skipped" | "Not downloaded";
  readonly doneBytes: number;
  readonly percent: number;
}

const progressOf = (state: JobState, doneBytes: number, sizeBytes: number): FileProgress => {
  if (doneBytes >= sizeBytes) return { status: "Downloaded", doneBytes, percent: 100 };
  // Not rounded up: 100% is for all of it.
  const percent = Math.floor((doneBytes / sizeBytes) * 100);
  const status =
    state === "paused"
      ? "Paused"
      : state === "failed"
        ? "Not downloaded"
        : state === "downloading" && doneBytes > 0
          ? "Downloading"
          : "Waiting";
  return { status, doneBytes, percent };
};

const SKIPPED: FileProgress = { status: "Skipped", doneBytes: 0, percent: 0 };

/** Each file's progress by its number, and each folder's by its name, of the files the search finds. */
export const progressByRow = (
  info: TorrentInfo,
  { state, kept, doneBytes }: FilesProgress,
  find = "",
): {
  readonly files: ReadonlyMap<number, FileProgress>;
  readonly folders: ReadonlyMap<string, FileProgress>;
} => {
  const skipped = new Set(kept.skipped);
  const byFile = new Map<number, FileProgress>();
  const sums = new Map<string, { done: number; size: number; taken: number }>();
  const shown = new Set(found(info, find));
  info.files.forEach((file, at) => {
    if (!shown.has(file)) return;
    const done = doneBytes[at] ?? 0;
    const taken = !skipped.has(file.index);
    byFile.set(file.index, taken ? progressOf(state, done, file.sizeBytes) : SKIPPED);
    const folder = folderOf(file);
    const sum = sums.get(folder) ?? { done: 0, size: 0, taken: 0 };
    if (taken) {
      sum.done += done;
      sum.size += file.sizeBytes;
      sum.taken += 1;
    }
    sums.set(folder, sum);
  });
  const folders = new Map(
    [...sums].map(([folder, { done, size, taken }]) => [
      folder,
      taken === 0 ? SKIPPED : progressOf(state, done, size),
    ]),
  );
  return { files: byFile, folders };
};

/** What the download button says. */
export const torrentLabel = (info: TorrentInfo, picks: Picks): string => {
  const files = takenFiles(info, picks);
  return files.length === 0 ? "Choose a file" : `Download ${shortSize(sizeOf(files))}`;
};

/** The category shown: the one chosen, while it is there, else what the largest file taken says. */
export const torrentCategory = (
  chosen: string | null,
  categories: ReadonlyArray<Category>,
  info: TorrentInfo,
  picks: Picks,
): string =>
  chosen !== null && categories.some(({ id }) => id === chosen)
    ? chosen
    : detectCategory(categories, { fileName: mainFileName(takenFiles(info, picks)) });

/** The category to send, or `null` to leave it to the server, as for any other download. */
export const sentTorrentCategory = (
  chosen: string | null,
  categories: ReadonlyArray<Category> | null,
  info: TorrentInfo,
  picks: Picks,
): string | null => {
  if (categories === null) return null;
  const category = torrentCategory(chosen, categories, info, picks);
  return category === OTHER && chosen !== OTHER ? null : category;
};
