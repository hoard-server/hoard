import { expect, test } from "bun:test";

import type { TorrentClient } from "./aria2Rpc.ts";
import { peersOf, programOf } from "./peers.ts";

test("names the program a peer says it is", () => {
  const named = {
    "-qB5100-abcdefghijkl": "qBittorrent 5.1.0",
    "-TR2940-abcdefghijkl": "Transmission 2.94",
    "-TR4050-abcdefghijkl": "Transmission 4.0.5",
    "-DE13F0-abcdefghijkl": "Deluge 1.3.15",
    "-lt0D80-abcdefghijkl": "rTorrent 0.13.8",
    "A2-1-37-0-abcdefghij": "aria2 1.37.0",
    "%2DUT355W%2D%00%ff%12abcdefghi": "µTorrent 3.5.5",
    "%2DUT3550%2D%00%ff%12abcdefghi": "µTorrent 3.5.5",
    "-XX1000-abcdefghijkl": null,
    "": null,
  };
  for (const [id, program] of Object.entries(named))
    expect([id, programOf(id)]).toEqual([id, program]);
});

test("tells how much each peer has, from the pieces it says it has", async () => {
  const peer = { peerId: "", port: "6881", downloadSpeed: "5", uploadSpeed: "7", seeder: "false" };
  const answers: Record<string, unknown> = {
    getPeers: [
      { ...peer, ip: "203.0.113.7", bitfield: "f0c0" },
      { ...peer, ip: "2001:db8::1", bitfield: "0000", seeder: "true" },
    ],
    tellStatus: { numPieces: "12" },
  };
  const client = {
    runs: new Map([["job", "gid"]]),
    call: async (method: string) => answers[method],
  } as unknown as TorrentClient;
  expect(await peersOf(client, "job")).toEqual([
    { address: "203.0.113.7:6881", program: null, share: 0.5, receiveBps: 5, sendBps: 7 },
    { address: "[2001:db8::1]:6881", program: null, share: 1, receiveBps: 5, sendBps: 7 },
  ]);
  expect(await peersOf(client, "other")).toEqual([]);
  // It ended between the two questions.
  answers["tellStatus"] = null;
  expect(await peersOf(client, "job")).toEqual([]);
});
