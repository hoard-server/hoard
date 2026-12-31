import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Fiber, Stream } from "effect";

import { HostGuard, hostGuardLayer } from "../jobs/hostGuard.ts";
import type { EngineRequest } from "../ports/DownloadEngine.ts";
import type { UploadProgress } from "../ports/Uploads.ts";
import type { Peer } from "../../domain/Torrent.ts";
import { makeTorrentClient, type TorrentClient } from "../torrents/aria2Rpc.ts";
import { peersOf } from "../torrents/peers.ts";
import {
  freePort,
  madeFiles,
  makeTorrent,
  startSeeder,
  startTracker,
} from "../torrents/torrent.testing.ts";
import { findTool } from "./fixture.testing.ts";
import { type GuardProxy, startGuardProxy } from "./guardProxy.ts";
import { stagingDirectory } from "./partialFiles.ts";
import { makeTorrentEngine } from "./torrent.ts";
import { dropUpload, uploadFolder } from "./torrentFiles.ts";
import { uploadTorrent } from "./torrentUpload.ts";

setDefaultTimeout(60_000);

const ARIA2C = Bun.env["ARIA2C_PATH"]?.startsWith("/")
  ? Bun.env["ARIA2C_PATH"]
  : findTool("aria2/aria2c", "aria2c");
if (!ARIA2C) throw new Error("aria2c not found: run src/scripts/fetch-tools.sh");

const root = mkdtempSync(join(tmpdir(), "hoard-upload-"));
// Neither ends where a piece does, so choosing one leaves bits of the other.
const FILES = madeFiles({ "a.bin": 700_000, "b.bin": 900_000 });

let proxy: GuardProxy;
const closing: Array<() => Promise<void> | void> = [];

beforeAll(async () => {
  const guard = await Effect.runPromise(
    HostGuard.pipe(Effect.provide(hostGuardLayer(["tracker.test"], async () => ["127.0.0.1"]))),
  );
  proxy = await startGuardProxy(guard);
});
afterEach(async () => {
  for (const close of closing.splice(0).toReversed()) await close();
});
afterAll(async () => {
  await proxy.close();
  rmSync(root, { recursive: true, force: true });
});

const client = () => {
  const made = makeTorrentClient(
    { aria2cPath: ARIA2C, port: freePort(), dhtFile: null, trackerIntervalSeconds: 1 },
    proxy,
  );
  closing.push(() => made.close());
  return made;
};

/** A Hoard that has downloaded a torrent whose first uploader is gone since. */
const downloaded = async (chosen: ReadonlyArray<number> | null = null) => {
  const tracker = startTracker();
  closing.push(tracker.close);
  const torrent = makeTorrent("Pack", FILES, tracker.announce);
  const base = mkdtempSync(join(root, "t-"));
  const seeder = await startSeeder({
    aria2cPath: ARIA2C,
    folder: join(base, "seed"),
    name: "Pack",
    files: FILES,
    torrent,
    announce: `http://127.0.0.1:${tracker.port}/announce`,
  });
  closing.push(seeder.close);
  const requestIn = (name: string): EngineRequest => ({
    jobId: "job-1",
    url: "magnet:?xt=urn:btih:0",
    engine: "torrent",
    media: null,
    directory: join(base, name),
    fileName: null,
    referer: null,
    userAgent: null,
    cookies: [],
    speedLimit: null,
    torrent: { metainfo: torrent, chosen, keep: true },
  });
  const request = requestIn("first");
  const shared = client();
  const engine = makeTorrentEngine(shared);
  await Effect.runPromise(Stream.runDrain(engine.download(request, () => {})));
  await Effect.runPromise(engine.publish(request, () => ""));
  await Effect.runPromise(engine.discard(request));
  await seeder.close();
  return { shared, tracker, request, requestIn, library: join(request.directory, "Pack") };
};

const holds = (path: string, bytes: Uint8Array) => readFileSync(path).equals(bytes);

test("a second Hoard gets everything from the first, whose uploader is gone", async () => {
  const { shared, request, requestIn, library } = await downloaded();
  // Slow enough to look at while it goes on.
  await shared.limit({ uploadSpeedLimit: 500_000, mostPeers: 55 });
  expect(await peersOf(shared, request.jobId)).toEqual([]);
  const seen: Array<UploadProgress> = [];
  const upload = Effect.runFork(
    uploadTorrent(shared, request).pipe(
      Stream.runForEach((progress) => Effect.sync(() => void seen.push(progress))),
    ),
  );
  const other = requestIn("second");
  const second = client();
  const engine = makeTorrentEngine(second);
  const download = Effect.runPromise(Stream.runDrain(engine.download(other, () => {})));
  const seenBy = async (from: TorrentClient, wanted: (peer: Peer) => boolean) => {
    for (let tries = 0; tries < 300; tries += 1) {
      const found = (await peersOf(from, "job-1")).find(wanted);
      if (found !== undefined) return found;
      await Bun.sleep(20);
    }
    throw new Error("No such peer");
  };
  const [taker, giver] = await Promise.all([
    seenBy(shared, ({ sendBps }) => sendBps > 0),
    seenBy(second, ({ receiveBps }) => receiveBps > 0),
  ]);
  expect(taker).toMatchObject({ program: expect.stringMatching(/^aria2 \d/), receiveBps: 0 });
  expect(taker.address).toMatch(/^127\.0\.0\.1:\d+$/);
  expect(taker.share).toBeLessThan(1);
  expect(giver).toMatchObject({ share: 1, sendBps: 0 });
  await download;
  expect(await peersOf(second, "job-1")).toEqual([]);
  await Effect.runPromise(engine.publish(other, () => ""));
  for (const { path, bytes } of FILES) {
    expect(holds(join(other.directory, "Pack", path), bytes)).toBe(true);
    expect(holds(join(library, path), bytes)).toBe(true);
  }
  await Bun.sleep(1200);
  await Effect.runPromise(Fiber.interrupt(upload));
  expect(seen.at(-1)?.sentBytes).toBeGreaterThanOrEqual(1_600_000);
  // Nothing of it is left once it is stopped, and the library keeps its files.
  const staging = stagingDirectory(request.directory, request.jobId);
  dropUpload(staging);
  expect(existsSync(uploadFolder(staging))).toBe(false);
  expect(existsSync(join(library, "a.bin"))).toBe(true);
});

test("asks the trackers a person set in place of the torrent's own", async () => {
  const { shared, tracker, request, requestIn } = await downloaded();
  await tracker.close();
  const another = startTracker();
  closing.push(another.close);
  const asking = (each: EngineRequest): EngineRequest => ({
    ...each,
    torrent: { ...each.torrent!, trackers: [another.announce] },
  });
  const upload = Effect.runFork(Stream.runDrain(uploadTorrent(shared, asking(request))));
  const engine = makeTorrentEngine(client());
  await Effect.runPromise(Stream.runDrain(engine.download(asking(requestIn("second")), () => {})));
  await Effect.runPromise(Fiber.interrupt(upload));
});

test("uploads a part of the files, and what was not chosen stays out of the library", async () => {
  const { shared, request, requestIn, library } = await downloaded([1]);
  const upload = Effect.runFork(Stream.runDrain(uploadTorrent(shared, request)));
  const other = requestIn("second");
  const engine = makeTorrentEngine(client());
  await Effect.runPromise(Stream.runDrain(engine.download(other, () => {})));
  await Effect.runPromise(engine.publish(other, () => ""));
  expect(holds(join(other.directory, "Pack", "a.bin"), FILES[0]!.bytes)).toBe(true);
  expect(existsSync(join(library, "b.bin"))).toBe(false);
  await Bun.sleep(1200);
  await Effect.runPromise(Fiber.interrupt(upload));
  // Each run counts from nothing, though aria2 wrote down what the one before it sent.
  const again = await Effect.runPromise(
    uploadTorrent(shared, request).pipe(Stream.take(2), Stream.runCollect),
  );
  expect([...again].map(({ sentBytes }) => sentBytes)).toEqual([0, 0]);
});

test("does not upload, or mend, a file somebody has changed", async () => {
  const { shared, request, library } = await downloaded();
  const mine = new Uint8Array(FILES[0]!.bytes);
  mine[100_000]! ^= 1;
  // In place, as an editor of tags does: it is the same file as the kept one.
  writeFileSync(join(library, "a.bin"), mine);
  const error = await Effect.runPromise(
    Effect.flip(Stream.runDrain(uploadTorrent(shared, request))),
  );
  expect(error).toMatchObject({ reason: "The files have changed since they were downloaded" });
  expect(holds(join(library, "a.bin"), mine)).toBe(true);
});

test("keeps what somebody has added to the end of a file, and does not upload it", async () => {
  const { shared, request, library } = await downloaded();
  const longer = Buffer.concat([FILES[1]!.bytes, Buffer.from("my own notes")]);
  writeFileSync(join(library, "b.bin"), longer);
  const upload = Effect.runPromise(
    Effect.flip(Stream.runDrain(uploadTorrent(shared, request))).pipe(Effect.timeout("5 seconds")),
  ).catch(() => "goes on");
  expect(await upload).toMatchObject({
    reason: "The files have changed since they were downloaded",
  });
  expect(holds(join(library, "b.bin"), longer)).toBe(true);
});
