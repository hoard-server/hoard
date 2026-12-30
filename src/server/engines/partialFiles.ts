import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { sanitizeFileName } from "../jobs/fileName.ts";
import { errorCode, moveInto } from "../jobs/moveFile.ts";
import { pieceMap } from "./pieceMap.ts";

/** aria2 keeps the state of `name` in `name.aria2` until the file is complete. */
const CONTROL_SUFFIX = ".aria2";

/** What it writes a new state to before that takes the old one's place; one is left when it is killed. */
const NEW_CONTROL_SUFFIX = ".aria2__temp";

/**
 * The private folder a job downloads into. It is on the same filesystem as the
 * download folder, so the finished file moves in one step.
 */
export const stagingDirectory = (directory: string, jobId: string): string => {
  if (!/^[A-Za-z0-9-]+$/.test(jobId)) throw new Error("Job id is not a safe folder name");
  return join(directory, ".hoard", "partial", jobId);
};

/** Whether an earlier attempt of a job left anything to continue. */
export const hasStaged = (staging: string): boolean => {
  try {
    return readdirSync(staging, { recursive: true, withFileTypes: true }).some((entry) =>
      entry.isFile(),
    );
  } catch {
    return false;
  }
};

/** Files in a staging folder that are not control files of another entry. */
const dataFiles = (entries: ReadonlyArray<string>): ReadonlyArray<string> =>
  entries.filter(
    (entry) =>
      ![CONTROL_SUFFIX, NEW_CONTROL_SUFFIX].some(
        (suffix) => entry.endsWith(suffix) && entries.includes(entry.slice(0, -suffix.length)),
      ),
  );

/** The name of the file being downloaded, if aria2 has created it. */
export const partialFileName = (staging: string): string | null =>
  dataFiles(readdirSync(staging))[0] ?? null;

/**
 * The name to show while a file downloads, `null` if it cannot be told. It is
 * only for display, so a folder that cannot be listed must not fail the download.
 */
export const shownFileName = (staging: string): string | null => {
  try {
    return partialFileName(staging);
  } catch {
    return null;
  }
};

/** Which parts of the file have arrived, to show; `null` if it cannot be told. */
export const shownPieces = (staging: string): string | null => {
  const name = shownFileName(staging);
  if (name === null) return null;
  try {
    return pieceMap(readFileSync(join(staging, name + CONTROL_SUFFIX)));
  } catch {
    return null;
  }
};

/**
 * Creates the staging folder and returns the name of a file that can safely be
 * continued. A file without its control file may have holes, because aria2
 * writes several ranges at once, so it is deleted.
 */
export const prepareStaging = (staging: string): string | null => {
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const entries = readdirSync(staging);
  const [name, ...others] = dataFiles(entries);
  if (name !== undefined && others.length === 0 && entries.includes(name + CONTROL_SUFFIX)) {
    return name;
  }
  for (const entry of entries) rmSync(join(staging, entry), { recursive: true, force: true });
  return null;
};

/** Which media the staging folder holds, when a plugin found it. Beside it, as all in it is the download's. */
const mediaPath = (staging: string): string =>
  join(dirname(dirname(staging)), "media", basename(staging));

const removeStaging = (staging: string): void => {
  rmSync(staging, { recursive: true, force: true });
  rmSync(mediaPath(staging), { force: true });
};

/** Deletes the partial download alone, for one that starts over with the same media. */
export const clearStaging = (staging: string): void =>
  rmSync(staging, { recursive: true, force: true });

/**
 * Makes the staging folder one for this media: what an earlier attempt left of
 * another is deleted, as a downloader would go on with it and mix the two.
 *
 * @param media - What tells the media apart; `null` for the job's own address.
 * @returns Whether anything was deleted.
 */
export const stageOnly = (staging: string, media: string | null): boolean => {
  const path = mediaPath(staging);
  const mark = media && new Bun.CryptoHasher("sha256").update(media).digest("hex");
  if ((existsSync(path) ? readFileSync(path, "utf8") : null) === mark) return false;
  const other = hasStaged(staging);
  removeStaging(staging);
  if (mark !== null) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, mark);
  }
  return other;
};

/**
 * The note that a job's transfer is complete. It is outside the staging folder
 * so that it outlives it. Empty until a name is chosen, then `size\nname\nfolder`.
 */
const recordPath = (staging: string): string =>
  join(dirname(dirname(staging)), "finished", basename(staging));

/** Replaces the note in one step, so it is never read half written. */
const writeRecord = (staging: string, text: string): void => {
  const path = recordPath(staging);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
};

/** The note's text, `null` if there is none. A note that cannot be read throws. */
const readRecord = (staging: string): string | null => {
  try {
    return readFileSync(recordPath(staging), "utf8");
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
};

/** A finished file in the download folder. */
export interface PlacedFile {
  readonly fileName: string;
  /** The folder it is in, inside the download folder; empty for that folder itself. */
  readonly folder: string;
  readonly sizeBytes: number;
}

/** The file a job was, or was about to be, published as. */
const recordedFile = (staging: string): PlacedFile | null => {
  // A note from before there were folders ends after the name.
  const [size, fileName, folder = ""] = readRecord(staging)?.split("\n") ?? [];
  return fileName ? { fileName, folder, sizeBytes: Number(size) } : null;
};

/**
 * What is in the staging folder. Only a folder that is not there is empty: one
 * that cannot be listed throws, as an unreadable folder may still hold the file.
 */
const stagedEntries = (staging: string): ReadonlyArray<string> => {
  try {
    return readdirSync(staging);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
};

/** Notes that every byte of the file has arrived. */
export const markComplete = (staging: string): void => writeRecord(staging, "");

/** Whether nothing is left to transfer: the file is staged whole, or published. */
export const isComplete = (staging: string): boolean =>
  readRecord(staging) !== null &&
  (recordedFile(staging) !== null || stagedEntries(staging).length > 0);

/** Whether what `from` held, as in {@link publishStaged}, has been moved to the download folder. */
export const isPublished = (staging: string, from: string): boolean =>
  recordedFile(staging) !== null && stagedEntries(from).length === 0;

/** Deletes a job's partial files and its note, never a published file. */
export const removeJobFiles = (staging: string): void => {
  // The note goes first: without its files it would claim a finished download.
  rmSync(recordPath(staging), { force: true });
  removeStaging(staging);
};

/** Whether two paths are links to one file. */
const sameFile = (first: string, second: string): boolean => {
  if (!existsSync(first) || !existsSync(second)) return false;
  const [a, b] = [lstatSync(first), lstatSync(second)];
  return a.dev === b.dev && a.ino === b.ino;
};

/** The file is published; a folder left behind must not undo that. */
const dropStaging = (staging: string): void => {
  try {
    removeStaging(staging);
  } catch {
    console.warn(`Could not remove the staging folder ${staging}`);
  }
};

/**
 * Moves the finished file into the download folder, or a folder in it, under a
 * free name and removes the staging folder. Synchronous, so it cannot be
 * interrupted halfway. Calling it again, even after a crash, reports the same file.
 *
 * @param staging - The job's staging folder.
 * @param directory - The download folder.
 * @param folderFor - The folder inside it for a file of this name; empty for the download folder.
 * @param from - The folder inside `staging` that holds the one finished file:
 *   `staging` itself for aria2, its `out` folder for yt-dlp, whose work files
 *   stay beside it.
 * @param folderSize - The size of what `from` holds when that is a folder, a
 *   torrent's; without it a folder is refused.
 */
export const publishStaged = (
  staging: string,
  directory: string,
  folderFor: (fileName: string) => string = () => "",
  from: string = staging,
  folderSize: number | null = null,
): PlacedFile => {
  const entries = stagedEntries(from);
  const [entry, ...others] = entries;
  const earlier = recordedFile(staging);
  if (
    earlier &&
    (entry === undefined ||
      sameFile(join(from, entry), join(directory, earlier.folder, earlier.fileName)))
  ) {
    dropStaging(staging);
    return earlier;
  }
  if (entry === undefined || others.length > 0) throw new Error("The download left no single file");
  const source = join(from, entry);
  const stats = lstatSync(source);
  const isFolder = folderSize !== null && stats.isDirectory();
  if (!stats.isFile() && !isFolder) throw new Error("The download is not a regular file");
  const sizeBytes = isFolder ? folderSize : stats.size;

  const name = sanitizeFileName(entry) ?? "download";
  const folder = folderFor(name);
  const fileName = moveInto(source, directory, folder, name, {
    // Noted before the move, so a crash right after it is still recognised.
    before: (tried) => writeRecord(staging, `${sizeBytes}\n${tried}\n${folder}`),
    // The whole staging folder goes next.
    ownsSource: true,
  });
  dropStaging(staging);
  return { fileName, folder, sizeBytes };
};
