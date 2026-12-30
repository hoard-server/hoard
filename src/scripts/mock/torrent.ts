import { isIPv4, type Socket } from "node:net";
import { join } from "node:path";

import { magnetLink, readTorrent } from "../../server/torrents/metainfo.ts";
import {
  bencode,
  madeFiles,
  makeTorrent,
  startSeeder,
} from "../../server/torrents/torrent.testing.ts";

/** Where the site keeps the torrent's file and its tracker. */
export const TORRENT_PATHS = { file: "/torrent/series.torrent", tracker: "/torrent/announce" };

const NAME = "Mock series, season 1";

/** What the torrent holds. */
export const TORRENT_FILES = madeFiles({
  "Season 1/Episode 1.mkv": 12_000_000,
  "Season 1/Episode 2.mkv": 12_000_000,
  "Extras/Interview.mkv": 3_000_000,
  "Extras/English.srt": 40_000,
  "Read me.txt": 1000,
});

/** Bytes per second the one person who shares it sends, so there is something to watch. */
const UPLOAD = 1024 * 1024;

const announceOf = (origin: string): string => `${origin}${TORRENT_PATHS.tracker}`;

/** The `.torrent` file for somebody who reaches the site at `origin`. */
const torrentFor = (origin: string): Uint8Array =>
  makeTorrent(NAME, TORRENT_FILES, announceOf(origin));

/** Made once: a magnet link differs only in its tracker. */
const INFO = readTorrent(torrentFor("http://mock"));

/**
 * The site's torrent: its file, its magnet link, a tracker for that torrent
 * only, and one client that has all of it. Nothing of it leaves this network.
 */
export class MockTorrent {
  /** Who asked the tracker, by address and port, with what other peers may call them. */
  private readonly peers = new Map<string, { readonly host: string; readonly port: number }>();
  private seeder: Awaited<ReturnType<typeof startSeeder>> | undefined;

  readonly file = torrentFor;

  /** The magnet link, for somebody who reaches the site at `origin`. */
  readonly magnet = (origin: string): string => magnetLink(INFO, [announceOf(origin)]);

  /**
   * The tracker's answer: everybody who asked before. One on this computer is
   * named by the address `socket` reached it at, so a Hoard in Docker finds it too.
   */
  announce(url: URL, socket: Pick<Socket, "localAddress" | "remoteAddress">): Uint8Array {
    const port = Number(url.searchParams.get("port"));
    const plain = (address = ""): string => address.replace(/^::ffff:/, "");
    const host = plain(socket.remoteAddress);
    const key = `${host}:${port}`;
    if (url.searchParams.get("event") === "stopped") this.peers.delete(key);
    else if (Number.isInteger(port) && port > 0 && port < 65_536)
      this.peers.set(key, { host, port });
    const here = plain(socket.localAddress);
    const others = [...this.peers.values()]
      .map((peer) => ({ ...peer, host: peer.host.startsWith("127.") ? here : peer.host }))
      .filter((peer) => isIPv4(peer.host))
      .map((peer) =>
        Buffer.from([...peer.host.split(".").map(Number), peer.port >> 8, peer.port & 255]),
      );
    return bencode({ interval: 1, peers: Buffer.concat(others) });
  }

  /** Starts the client that shares it, with its files in `folder`; `open` to other computers or not. */
  async share(aria2cPath: string, folder: string, origin: string, open: boolean): Promise<void> {
    this.seeder = await startSeeder({
      aria2cPath,
      folder: join(folder, "seed"),
      name: NAME,
      files: TORRENT_FILES,
      torrent: torrentFor(origin),
      announce: announceOf(origin),
      uploadLimit: UPLOAD,
      open,
    });
  }

  /** Stops that client. */
  async close(): Promise<void> {
    await this.seeder?.close();
  }
}
