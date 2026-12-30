/** Which of a torrent's files a job takes. */
import type { TorrentInfo } from "../../domain/Torrent.ts";
import { BadTorrent } from "./metainfo.ts";

/**
 * A choice as it is stored: each file once, and `null` when it is all of them.
 *
 * @throws {@link BadTorrent} when it is empty or names a file that is not there.
 */
export const checkedChoice = (
  { files }: TorrentInfo,
  chosen: ReadonlyArray<number> | null,
): ReadonlyArray<number> | null => {
  if (chosen === null) return null;
  const wanted = new Set(chosen);
  if (wanted.size === 0) throw new BadTorrent("Choose at least one file");
  const known = files.filter(({ index }) => wanted.has(index)).map(({ index }) => index);
  if (known.length < wanted.size) throw new BadTorrent("The torrent has no such file");
  return known.length === files.length ? null : known;
};
