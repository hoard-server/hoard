/** Who a torrent exchanges data with, as aria2 tells it. */
import { Schema } from "effect";

import type { Peer } from "../../domain/Torrent.ts";
import type { TorrentClient } from "./aria2Rpc.ts";

const Peers = Schema.Array(
  Schema.Struct({
    peerId: Schema.String,
    ip: Schema.String,
    port: Schema.String,
    bitfield: Schema.String,
    downloadSpeed: Schema.FiniteFromString,
    uploadSpeed: Schema.FiniteFromString,
    seeder: Schema.String,
  }),
);
const readPeers = Schema.decodeUnknownSync(Peers);
const readPieces = Schema.decodeUnknownSync(
  Schema.Struct({ numPieces: Schema.optionalKey(Schema.FiniteFromString) }),
);

/** Programs by the two letters their peer ids start with, as `-qB5100-`. */
const PROGRAMS: Readonly<Record<string, string>> = {
  AZ: "Vuze",
  BI: "BiglyBT",
  BT: "BitTorrent",
  DE: "Deluge",
  FD: "Free Download Manager",
  KT: "KTorrent",
  LT: "libtorrent",
  UM: "µTorrent",
  UT: "µTorrent",
  WW: "WebTorrent",
  XL: "Xunlei",
  lt: "rTorrent",
  qB: "qBittorrent",
  TR: "Transmission",
};

/** A program and its version, from the id a peer gives itself; `null` for one not known. */
export const programOf = (peerId: string): string | null => {
  const id = unescape(peerId);
  const aria2 = /^A2-(\d+)-(\d+)-(\d+)-/.exec(id);
  if (aria2 !== null) return `aria2 ${aria2.slice(1).join(".")}`;
  const [, letters = "", version = ""] = /^-([A-Za-z]{2})([0-9A-Za-z]{4})-/.exec(id) ?? [];
  const name = PROGRAMS[letters];
  if (name === undefined) return null;
  if (letters === "TR") {
    // Three digits up to version 3: 2.94 is `2940`, 4.0.5 is `4050`.
    return /^[0-3]/.test(version)
      ? `${name} ${version[0]}.${version.slice(1, 3)}`
      : `${name} ${[...version.slice(0, 3)].join(".")}`;
  }
  const parts = [...version.slice(0, 3)].map((digit) => Number.parseInt(digit, 36));
  return `${name} ${parts.join(".")}`;
};

/** How many of the bits of a text of hexadecimal digits are set. */
const countBits = (digits: string): number => {
  let count = 0;
  for (const digit of digits) {
    for (let bits = Number.parseInt(digit, 16) || 0; bits > 0; bits >>= 1) count += bits & 1;
  }
  return count;
};

/** The peers of what a job runs now; none when it runs nothing, or aria2 does not answer. */
export const peersOf = async (
  client: TorrentClient,
  jobId: string,
): Promise<ReadonlyArray<Peer>> => {
  const gid = client.runs.get(jobId);
  if (gid === undefined) return [];
  try {
    const [peers, { numPieces = 0 }] = await Promise.all([
      client.call("getPeers", gid).then((answer) => readPeers(answer)),
      client.call("tellStatus", gid, ["numPieces"]).then((answer) => readPieces(answer)),
    ]);
    return peers.map(({ peerId, ip, port, bitfield, downloadSpeed, uploadSpeed, seeder }) => ({
      address: ip.includes(":") ? `[${ip}]:${port}` : `${ip}:${port}`,
      program: programOf(peerId),
      share:
        seeder === "true" ? 1 : numPieces === 0 ? 0 : Math.min(1, countBits(bitfield) / numPieces),
      receiveBps: downloadSpeed,
      sendBps: uploadSpeed,
    }));
  } catch {
    // It ended just now.
    return [];
  }
};
