import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Layer } from "effect";

import type { Job } from "../../domain/Job.ts";
import { findTool } from "../engines/fixture.testing.ts";
import type { CreateTorrent } from "../ports/Jobs.ts";
import { magnetLink, readTorrent } from "../torrents/metainfo.ts";
import {
  freePort,
  madeFiles,
  makeTorrent,
  startSeeder,
  startTracker,
} from "../torrents/torrent.testing.ts";
import { hostGuardLayer } from "./hostGuard.ts";
import { jobsLayerWith } from "./index.ts";
import { jobCoreLayer } from "./service.ts";
import {
  CREATOR,
  eventually,
  fakeEngine,
  fakeLookup,
  fakeMetainfos,
  memoryCategories,
  memoryRepository,
  memorySettings,
  request,
  startJobs,
} from "./testKit.testing.ts";

setDefaultTimeout(60_000);

const SECRET = "torrent-secret-torrent-secret-torrent";
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), "hoard-torrent-jobs-"));
  cleanups.push(() => rmSync(made, { recursive: true, force: true }));
  return made;
};

const FILES = madeFiles({ "readme.txt": 1000, "video/film.mkv": 9000, "video/film.srt": 50 });
const torrentOf = (name: string) => makeTorrent(name, FILES, "http://tracker.test/announce");
const PACK = torrentOf("Pack");

/** A job core over the fake engine; call `start` again to restart it. */
const setup = (options: { concurrency?: number; patience?: number; inspect?: number } = {}) => {
  const downloadDir = folder();
  const repository = memoryRepository();
  const engine = fakeEngine();
  const peers = fakeMetainfos();
  const settings = memorySettings({
    simultaneousDownloads: options.concurrency ?? 3,
    sortIntoFolders: true,
  });
  const start = () => {
    const jobs = startJobs(
      jobCoreLayer({
        downloadDir,
        secret: SECRET,
        storageRetryMillis: 5,
        peersWaitMillis: options.patience ?? 60_000,
        inspectMillis: options.inspect ?? 60_000,
      }).pipe(
        Layer.provide([engine.layer, peers.layer, fakeLookup().layer]),
        Layer.provide(hostGuardLayer([], async () => ["93.184.216.34"])),
        Layer.provide([repository.layer, settings.layer, memoryCategories().layer]),
      ),
    );
    cleanups.push(jobs.dispose);
    return jobs;
  };
  const jobs = start();
  const add = (metainfo: Uint8Array, extra: Partial<CreateTorrent> = {}): Promise<Job> =>
    jobs.run((service) =>
      service.createTorrent({ source: { metainfo }, chosen: null, ...extra }, CREATOR),
    );
  const addMagnet = (magnet: string) =>
    jobs.run((service) => service.createTorrent({ source: { magnet }, chosen: null }, CREATOR));
  const addFile = (name: string) =>
    jobs.run((service) => service.create(request(`http://files.example/${name}`), CREATOR));
  const get = (id: string) => jobs.run((service) => service.get(id));
  /** Reports bytes that came, for a job that runs. */
  const arrives = (id: string, doneBytes: number, speedBps = 100) =>
    engine.progress(id, {
      phase: "downloading",
      fileName: "Pack",
      sizeBytes: 10_050,
      doneBytes,
      speedBps,
    });
  return { repository, engine, peers, jobs, start, add, addMagnet, addFile, get, arrives };
};

describe("adding a torrent", () => {
  test("from its file: a job with its name, size and the largest file's category", async () => {
    const { add, engine } = setup();
    const job = await add(PACK);
    expect(job).toMatchObject({
      engine: "torrent",
      fileName: "Pack",
      sizeBytes: 10_050,
      category: "video",
      state: "queued",
    });
    expect(job.url).toBe(magnetLink(readTorrent(PACK)));
    await eventually(() => engine.running.has(job.id));
    expect(engine.started[0]?.torrent).toEqual({ metainfo: PACK, chosen: null });
  });

  test("takes only the chosen files", async () => {
    const { add, engine, jobs } = setup();
    const job = await add(PACK, { chosen: [1, 1] });
    expect(job).toMatchObject({ sizeBytes: 1000, category: "documents" });
    await eventually(() => engine.running.has(job.id));
    expect(engine.started[0]?.torrent?.chosen).toEqual([1]);
    expect(await jobs.run((service) => service.torrent(job.id))).toMatchObject({
      chosen: [1],
      info: { name: "Pack", files: [{ index: 1 }, { index: 2 }, { index: 3 }] },
    });
  });

  test.each([[[]], [[4]], [[0]]])("refuses the choice %j", async (chosen) => {
    const { add } = setup();
    await expect(add(PACK, { chosen })).rejects.toMatchObject({ _tag: "TorrentRefused" });
  });

  test("refuses what is no torrent", async () => {
    const { add, addMagnet } = setup();
    await expect(add(new Uint8Array([1]))).rejects.toMatchObject({ _tag: "TorrentRefused" });
    await expect(addMagnet("https://a.example")).rejects.toMatchObject({ _tag: "TorrentRefused" });
  });

  test("refuses one an unfinished job downloads, however it was added", async () => {
    const { add, addMagnet, jobs } = setup();
    const job = await add(PACK);
    const link = magnetLink(readTorrent(PACK));
    await expect(add(PACK)).rejects.toMatchObject({ _tag: "TorrentExists", id: job.id });
    await expect(addMagnet(link)).rejects.toMatchObject({ _tag: "TorrentExists" });
    await expect(
      jobs.run((service) => service.inspectTorrent({ magnet: link })),
    ).rejects.toMatchObject({ _tag: "TorrentExists", fileName: "Pack" });
    await jobs.run((service) => service.remove(job.id, { deleteFile: false }));
    expect((await add(PACK)).state).toBe("queued");
  });
});

describe("a magnet link", () => {
  const link = magnetLink({ infoHash: readTorrent(PACK).infoHash, name: "Shown name" });

  test("is a job that finds its list of files first, and keeps it across a restart", async () => {
    const { addMagnet, peers, engine, jobs, start } = setup();
    const job = await addMagnet(link);
    expect(job).toMatchObject({ fileName: "Shown name", sizeBytes: null, category: "other" });
    expect((await jobs.until(job.id, ({ state }) => state === "resolving")).sizeBytes).toBeNull();
    await eventually(() => peers.asked.length === 1);
    await expect(jobs.run((service) => service.chooseFiles(job.id, [1]))).rejects.toMatchObject({
      _tag: "TorrentRefused",
    });

    peers.send(PACK);
    await eventually(() => engine.running.has(job.id));
    expect(await jobs.run((service) => service.get(job.id))).toMatchObject({
      state: "downloading",
      fileName: "Pack",
      sizeBytes: 10_050,
      category: "video",
    });

    await jobs.dispose();
    start();
    await eventually(() => engine.started.length === 2);
    expect(engine.started[1]?.torrent?.metainfo).toEqual(PACK);
    expect(peers.asked).toHaveLength(1);
  });

  test("is looked at without being added", async () => {
    const { peers, jobs } = setup();
    peers.send(PACK);
    const offer = await jobs.run((service) => service.inspectTorrent({ magnet: link }));
    expect(offer.info).toEqual(readTorrent(PACK));
    expect(offer.metainfo).toBe(Buffer.from(PACK).toString("base64"));
    expect(await jobs.run((service) => service.list)).toEqual([]);
  });

  test("nobody answers for is given up on when it is only looked at", async () => {
    const { jobs } = setup({ inspect: 20 });
    await expect(
      jobs.run((service) => service.inspectTorrent({ magnet: link })),
    ).rejects.toMatchObject({ _tag: "TorrentSilent" });
  });
});

describe("the queue", () => {
  test("a torrent nothing arrives for gives its place away, and takes one again later", async () => {
    const { add, addFile, engine, jobs, get, arrives } = setup({ concurrency: 1, patience: 300 });
    const torrent = await add(PACK);
    const file = await addFile("a.bin");
    await eventually(() => engine.running.has(torrent.id));
    arrives(torrent.id, 100);
    await Bun.sleep(50);
    expect((await get(file.id)).state).toBe("queued");

    const waiting = await jobs.until(torrent.id, (job) => job.waitingForPeers === true);
    expect(waiting).toMatchObject({ state: "downloading", speedBps: 0 });
    await eventually(() => engine.running.has(file.id));
    // It was not stopped for that.
    expect(engine.running.has(torrent.id)).toBe(true);

    arrives(torrent.id, 200);
    await jobs.until(torrent.id, (job) => job.waitingForPeers === undefined);
    expect(engine.running.has(file.id)).toBe(true);
    // Both count now, so nothing new starts until both places are free.
    const third = await addFile("b.bin");
    engine.complete(file.id);
    await jobs.until(file.id, ({ state }) => state === "done");
    arrives(torrent.id, 300);
    await Bun.sleep(50);
    expect((await get(third.id)).state).toBe("queued");
  });

  test("the place goes to another job also when the wait could not be stored", async () => {
    const { add, addFile, engine, jobs, repository } = setup({ concurrency: 1, patience: 300 });
    const torrent = await add(PACK);
    await eventually(() => engine.running.has(torrent.id));
    const file = await addFile("a.bin");
    await Bun.sleep(50);
    repository.faults.updates = 1;
    const told = jobs.until(torrent.id, (job) => job.waitingForPeers === true);
    await eventually(() => engine.running.has(file.id));
    expect(repository.faults.updates).toBe(0);
    // Those who watch are told once storing works again.
    await told;
  });

  test("a torrent that is slow but never still keeps its place", async () => {
    const { add, addFile, engine, get, arrives } = setup({ concurrency: 1, patience: 300 });
    const torrent = await add(PACK);
    const file = await addFile("a.bin");
    await eventually(() => engine.running.has(torrent.id));
    for (let n = 1; n <= 12; n += 1) {
      arrives(torrent.id, n, n % 2);
      await Bun.sleep(50);
    }
    expect(await get(torrent.id)).not.toHaveProperty("waitingForPeers");
    expect((await get(file.id)).state).toBe("queued");
  });

  test("a magnet link nobody answers does not hold up the queue either", async () => {
    const { addMagnet, addFile, engine, get } = setup({ concurrency: 1, patience: 100 });
    const job = await addMagnet(magnetLink(readTorrent(PACK)));
    const file = await addFile("a.bin");
    await eventually(() => engine.running.has(file.id));
    expect(await get(job.id)).toMatchObject({ state: "resolving", waitingForPeers: true });
  });

  test("a paused torrent is not waiting for peers", async () => {
    const { add, jobs } = setup({ patience: 50 });
    const job = await add(PACK);
    await jobs.until(job.id, ({ waitingForPeers }) => waitingForPeers === true);
    const paused = await jobs.run((service) => service.pause(job.id));
    expect(paused.state).toBe("paused");
    expect(paused).not.toHaveProperty("waitingForPeers");
  });
});

describe("choosing files later", () => {
  test("a running torrent goes on with the new choice in its own slot", async () => {
    const { add, addFile, engine, jobs, arrives, get } = setup({ concurrency: 1 });
    const job = await add(PACK);
    const next = await addFile("a.bin");
    await eventually(() => engine.running.has(job.id));
    arrives(job.id, 5000);
    await jobs.until(job.id, ({ doneBytes }) => doneBytes === 5000);
    engine.control.arrived = [300, 4700, 0];

    const changed = await jobs.run((service) => service.chooseFiles(job.id, [1]));
    expect(changed).toMatchObject({
      state: "downloading",
      sizeBytes: 1000,
      // Only what is here of that file.
      doneBytes: 300,
      category: "documents",
    });
    await eventually(() => engine.started.length === 2 && engine.running.has(job.id));
    expect(engine.started[1]?.torrent?.chosen).toEqual([1]);
    expect((await get(next.id)).state).toBe("queued");

    // All of them is stored as no choice.
    await jobs.run((service) => service.chooseFiles(job.id, [3, 2, 1]));
    expect((await jobs.run((service) => service.torrent(job.id))).chosen).toBeNull();
  });

  test("a paused torrent stays paused", async () => {
    const { add, engine, jobs } = setup();
    const job = await add(PACK);
    await jobs.run((service) => service.pause(job.id));
    const runs = engine.started.length;
    const changed = await jobs.run((service) => service.chooseFiles(job.id, [2]));
    expect(changed).toMatchObject({ state: "paused", sizeBytes: 9000 });
    expect(engine.started).toHaveLength(runs);
  });

  test("is refused, and changes nothing, when it is not known whether everything arrived", async () => {
    const { add, engine, jobs } = setup();
    const job = await add(PACK);
    await jobs.run((service) => service.pause(job.id));
    engine.control.completedFails = true;
    await expect(jobs.run((service) => service.chooseFiles(job.id, [1]))).rejects.toMatchObject({
      _tag: "TorrentRefused",
    });
    expect((await jobs.run((service) => service.torrent(job.id))).chosen).toBeNull();
  });

  test("is refused once everything arrived, for a finished job and for no torrent", async () => {
    const { add, addFile, engine, jobs, get } = setup();
    const job = await add(PACK);
    await eventually(() => engine.running.has(job.id));
    engine.control.publishFails = true;
    engine.complete(job.id);
    await jobs.until(job.id, ({ state }) => state === "paused");
    const choose = (id: string) => jobs.run((service) => service.chooseFiles(id, [1]));
    await expect(choose(job.id)).rejects.toMatchObject({ _tag: "TorrentRefused" });
    expect((await get(job.id)).sizeBytes).toBe(10_050);

    engine.control.publishFails = false;
    await jobs.run((service) => service.resume(job.id));
    await jobs.until(job.id, ({ state }) => state === "done");
    await expect(choose(job.id)).rejects.toMatchObject({ _tag: "InvalidJobState" });
    await expect(choose((await addFile("a.bin")).id)).rejects.toMatchObject({
      _tag: "TorrentRefused",
    });
  });
});

test("a real magnet link: found, narrowed while it runs, saved, moved and deleted", async () => {
  const aria2cPath = Bun.env["ARIA2C_PATH"]?.startsWith("/")
    ? Bun.env["ARIA2C_PATH"]
    : findTool("aria2/aria2c", "aria2c");
  if (!aria2cPath) throw new Error("aria2c not found: run src/scripts/fetch-tools.sh");
  const files = madeFiles({ "film.mkv": 500_000, "extra.bin": 500_000, "song.mp3": 100_000 });
  const tracker = startTracker();
  cleanups.push(tracker.close);
  const torrent = makeTorrent("Pack", files, tracker.announce);
  const base = folder();
  const seeder = await startSeeder({
    aria2cPath,
    folder: join(base, "seed"),
    name: "Pack",
    files,
    torrent,
    announce: `http://127.0.0.1:${tracker.port}/announce`,
    uploadLimit: 200_000,
  });
  cleanups.push(seeder.close);
  const downloadDir = join(base, "downloads");
  const jobs = startJobs(
    jobsLayerWith(
      {
        downloadDir,
        secret: SECRET,
        aria2cPath,
        ytdlp: { ytdlpPath: "yt-dlp", ffmpegPath: "ffmpeg", jsRuntime: null, cacheDir: base },
        torrents: { port: freePort(), dhtFile: null, trackerIntervalSeconds: 1 },
        allowedHosts: ["tracker.test"],
      },
      { lookup: async () => ["127.0.0.1"] },
    ).pipe(
      Layer.provide([
        memoryRepository().layer,
        memorySettings({ sortIntoFolders: true }).layer,
        memoryCategories().layer,
      ]),
    ),
  );
  cleanups.push(jobs.dispose);

  const magnet = magnetLink(readTorrent(torrent), [tracker.announce]);
  const { id } = await jobs.run((service) =>
    service.createTorrent({ source: { magnet }, chosen: null }, CREATOR),
  );
  await jobs.until(id, ({ doneBytes }) => doneBytes > 0);
  await jobs.run((service) => service.chooseFiles(id, [1, 3]));
  const done = await jobs.until(id, ({ state }) => state === "done");
  expect(done).toMatchObject({ fileName: "Pack", folder: "Video", sizeBytes: 600_000 });
  const saved = join(downloadDir, "Video/Pack");
  for (const { path, bytes } of files.filter((file) => file.path !== "extra.bin")) {
    expect(Buffer.from(bytes).equals(readFileSync(join(saved, path)))).toBe(true);
  }
  expect(existsSync(join(saved, "extra.bin"))).toBe(false);

  const moved = await jobs.run((service) => service.setCategory(id, "music"));
  const there = join(downloadDir, moved.folder, "Pack");
  expect(moved.folder).not.toBe("Video");
  expect(existsSync(join(there, "song.mp3"))).toBe(true);
  expect(await jobs.run((service) => service.remove(id, { deleteFile: true }))).toEqual({
    removed: true,
    file: "deleted",
  });
  expect(existsSync(there)).toBe(false);
});
