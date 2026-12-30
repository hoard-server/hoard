/** Made-up torrents for the tests: nothing here leaves this machine. */
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { content } from "../engines/fixture.testing.ts";
import { childEnvironment } from "../engines/aria2.ts";

/** What {@link bencode} writes. */
export type Plain = number | string | Uint8Array | ReadonlyArray<Plain> | PlainDictionary;
/** A dictionary for {@link bencode}. */
export interface PlainDictionary {
  readonly [key: string]: Plain;
}

/** Writes bencode. */
export const bencode = (value: Plain): Buffer => {
  if (typeof value === "number") return Buffer.from(`i${value}e`);
  if (typeof value === "string") return bencode(new TextEncoder().encode(value));
  if (value instanceof Uint8Array) return Buffer.concat([Buffer.from(`${value.length}:`), value]);
  if (Array.isArray(value)) {
    return Buffer.concat([Buffer.from("l"), ...value.map(bencode), Buffer.from("e")]);
  }
  const entries = Object.entries(value as PlainDictionary).toSorted(([a], [b]) => (a < b ? -1 : 1));
  return Buffer.concat([
    Buffer.from("d"),
    ...entries.flatMap(([key, each]) => [bencode(key), bencode(each)]),
    Buffer.from("e"),
  ]);
};

/** A file to put in a torrent. */
export interface MadeFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Files with repeatable content of these sizes. */
export const madeFiles = (sizes: Readonly<Record<string, number>>): ReadonlyArray<MadeFile> =>
  Object.entries(sizes).map(([path, size], at) => ({
    path,
    // Each its own bytes, so files that are swapped are noticed.
    bytes: content(size + at * 7).slice(at * 7),
  }));

const PIECE = 64 * 1024;

/** A `.torrent` of these files, in a folder `name`; of one file alone when `single`. */
export const makeTorrent = (
  name: string,
  files: ReadonlyArray<MadeFile>,
  announce: string,
  single = false,
): Uint8Array => {
  const all = Buffer.concat(files.map(({ bytes }) => bytes));
  const pieces: Array<Uint8Array> = [];
  for (let at = 0; at < all.length; at += PIECE) {
    pieces.push(
      new Uint8Array(
        new Bun.CryptoHasher("sha1").update(all.subarray(at, at + PIECE)).digest().buffer,
      ),
    );
  }
  return bencode({
    announce,
    info: {
      name,
      "piece length": PIECE,
      pieces: Buffer.concat(pieces),
      ...(single
        ? { length: all.length }
        : {
            files: files.map(({ path, bytes }) => ({
              length: bytes.length,
              path: path.split("/"),
            })),
          }),
    },
  });
};

/**
 * {@link makeTorrent} for both kinds of client: the old list with filler, so
 * that every file starts a piece, and the newer tree beside it. `onDisk` is
 * what somebody who uploads it needs. The hashes of the tree are made up, as
 * a client of the old kind does not read them.
 */
export const makeHybrid = (
  name: string,
  files: ReadonlyArray<MadeFile>,
  announce: string,
): { readonly torrent: Uint8Array; readonly onDisk: ReadonlyArray<MadeFile> } => {
  const onDisk = files.flatMap((file) => {
    const size = (PIECE - (file.bytes.length % PIECE)) % PIECE;
    return size === 0 ? [file] : [file, { path: `.pad/${size}`, bytes: new Uint8Array(size) }];
  });
  const all = Buffer.concat(onDisk.map(({ bytes }) => bytes));
  const pieces = Array.from({ length: Math.ceil(all.length / PIECE) }, (_, at) =>
    new Bun.CryptoHasher("sha1").update(all.subarray(at * PIECE, (at + 1) * PIECE)).digest(),
  );
  const torrent = bencode({
    announce,
    info: {
      name,
      "piece length": PIECE,
      pieces: Buffer.concat(pieces),
      "meta version": 2,
      files: onDisk.map(({ path, bytes }) => ({
        length: bytes.length,
        path: path.split("/"),
        ...(path.startsWith(".pad/") ? { attr: "p" } : {}),
      })),
      "file tree": Object.fromEntries(
        files.map(({ path, bytes }) => [
          path,
          { "": { length: bytes.length, "pieces root": new Uint8Array(32).fill(1) } },
        ]),
      ),
    },
  });
  return { torrent, onDisk };
};

/** A tracker that tells every peer of all the others. */
export const startTracker = () => {
  const ports = new Set<number>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => {
      const query = new URL(request.url).searchParams;
      const port = Number(query.get("port"));
      if (query.get("event") === "stopped") ports.delete(port);
      else ports.add(port);
      const peers = [...ports].map((one) => Buffer.from([127, 0, 0, 1, one >> 8, one & 255]));
      return new Response(new Uint8Array(bencode({ interval: 1, peers: Buffer.concat(peers) })));
    },
  });
  return {
    port: server.port ?? 0,
    announce: `http://tracker.test:${server.port}/announce`,
    close: () => server.stop(true),
  };
};

/** A port nobody listens on right now. */
export const freePort = (): number => {
  // Below 32768, where systems take the ports of outgoing connections from: one
  // of those could have it by the time aria2 opens it.
  for (let tries = 0; tries < 100; tries += 1) {
    const port = 20_000 + Math.floor(Math.random() * 12_000);
    try {
      Bun.listen({ hostname: "0.0.0.0", port, socket: { data: () => {} } }).stop(true);
      return port;
    } catch {
      // Taken: another one.
    }
  }
  throw new Error("No free port found");
};

/**
 * Another person's client that has all of a torrent and uploads it.
 *
 * @param announce - The tracker by an address this machine can reach.
 */
export const startSeeder = async (options: {
  readonly aria2cPath: string;
  readonly folder: string;
  readonly name: string;
  readonly files: ReadonlyArray<MadeFile>;
  readonly torrent: Uint8Array;
  readonly announce: string;
  readonly single?: boolean;
  readonly uploadLimit?: number;
  /** Other computers may connect to it too; else only this one. */
  readonly open?: boolean;
}) => {
  const { folder, name, files } = options;
  for (const { path, bytes } of files) {
    await Bun.write(join(folder, options.single === true ? name : join(name, path)), bytes);
  }
  const torrentPath = join(dirname(folder), `${name}-seed.torrent`);
  mkdirSync(dirname(torrentPath), { recursive: true });
  await Bun.write(torrentPath, options.torrent);
  const child = Bun.spawn(
    [
      options.aria2cPath,
      "--no-conf=true",
      `--dir=${folder}`,
      `--listen-port=${freePort()}`,
      ...(options.open === true ? [] : ["--interface=127.0.0.1"]),
      "--enable-dht=false",
      "--disable-ipv6=true",
      "--check-integrity=true",
      "--seed-ratio=0",
      "--bt-exclude-tracker=*",
      `--bt-tracker=${options.announce}`,
      "--bt-tracker-interval=1",
      `--max-upload-limit=${options.uploadLimit ?? 0}`,
      `--stop-with-process=${process.pid}`,
      torrentPath,
    ],
    { stdio: ["ignore", "ignore", "ignore"], env: childEnvironment() },
  );
  return {
    close: async () => {
      child.kill("SIGKILL");
      await child.exited;
    },
  };
};
