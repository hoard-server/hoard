/** What the dashboard and the extension send about torrents. */
import type { Cookie } from "../domain/Job.ts";
import type { ResolveRequest } from "../domain/Resolve.ts";

/**
 * A torrent to look at: a magnet link, a torrent file as base64, the web address
 * of one, or the id of a finished download that is one.
 */
export type TorrentToInspect =
  | { readonly magnet: string }
  | { readonly metainfo: string }
  | { readonly job: string }
  | { readonly link: Omit<ResolveRequest, "cookies"> & { readonly cookies: Array<Cookie> } };

/** A torrent to download. */
export interface NewTorrent {
  readonly source: { readonly magnet: string } | { readonly metainfo: string };
  /** The numbers of the files to take; `null` for all, as it has to be for a magnet link. */
  readonly files: ReadonlyArray<number> | null;
  /** A category's id, or `null` to leave it to the server. */
  readonly category: string | null;
}

/** The body that adds a torrent. */
export const torrentBody = ({ source, files, category }: NewTorrent) => ({
  ...source,
  ...(files === null ? {} : { files: [...files] }),
  ...(category === null ? {} : { category }),
});
