/** Where the files of a torrent are while they arrive, and while they are uploaded afterwards. */
import { existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Where aria2 puts a torrent's files, each named by its number: no name in a torrent reaches it. */
export const arriving = (staging: string): string => join(staging, "files");

/**
 * Where a finished torrent's files stay while they are uploaded, named as
 * {@link arriving} has them. Outside the staging folder, which goes when a job is done.
 */
export const uploadFolder = (staging: string): string =>
  join(dirname(dirname(staging)), "uploading", basename(staging));

/** Deletes what is kept for uploading; the files in the download folder stay. */
export const dropUpload = (staging: string): void =>
  rmSync(uploadFolder(staging), { recursive: true, force: true });

/**
 * Keeps what has arrived for uploading, as second names of the same files: it
 * takes no space, and they may be moved and renamed in the download folder.
 * With it stay the bits of files that were not chosen, as pieces reach into them.
 *
 * @returns Whether it could: some disks have no hard links, and then nothing is kept.
 */
export const keepForUpload = (staging: string): boolean => {
  const target = uploadFolder(staging);
  if (existsSync(target)) return true;
  // Made beside it and renamed, so that what is there is always all of it.
  const making = `${target}.new`;
  try {
    rmSync(making, { recursive: true, force: true });
    mkdirSync(making, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(arriving(staging))) {
      if (/^\d+$/.test(name)) linkSync(join(arriving(staging), name), join(making, name));
    }
    renameSync(making, target);
    return true;
  } catch {
    rmSync(making, { recursive: true, force: true });
    return false;
  }
};
