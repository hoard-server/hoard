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
import { UploadEnded, UploadLost } from "../ports/Uploads.ts";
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
const setup = (
  options: {
    concurrency?: number;
    patience?: number;
    inspect?: number;
    ratio?: number;
  } = {},
) => {
  const downloadDir = folder();
  const repository = memoryRepository();
  const engine = fakeEngine();
  const peers = fakeMetainfos();
  const settings = memorySettings({
    simultaneousDownloads: options.concurrency ?? 3,
    sortIntoFolders: true,
    uploadRatio: options.ratio ?? null,
  });
  const start = () => {
    const jobs = startJobs(
      jobCoreLayer({
        downloadDir,
        secret: SECRET,
        storageRetryMillis: 5,
        peersWaitMillis: options.patience ?? 60_000,
        inspectMillis: options.inspect ?? 60_000,
        uploadRetryMillis: 5,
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
  return {
    settings,
    repository,
    engine,
    peers,
    jobs,
    start,
    add,
    addMagnet,
    addFile,
    get,
    arrives,
  };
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

describe("trackers", () => {
  const OWN = "http://tracker.test/announce";
  const NEW = "udp://new.test:80";

  test("are the torrent's own until changed, and what runs asks new ones once restarted", async () => {
    const { add, engine, jobs } = setup();
    const { id } = await add(PACK);
    await eventually(() => engine.running.has(id));
    const read = () => jobs.run((service) => service.trackers(id));
    expect(await read()).toEqual({ trackers: [OWN], changed: false });

    const set = await jobs.run((service) => service.setTrackers(id, [OWN, NEW]));
    expect(set).toEqual({ trackers: [OWN, NEW], changed: true });
    expect(engine.started).toHaveLength(1);
    await jobs.run((service) => service.restartTorrent(id));
    await eventually(() => engine.started.length === 2 && engine.running.has(id));
    expect(engine.started[1]?.torrent?.trackers).toEqual([OWN, NEW]);

    expect(await jobs.run((service) => service.setTrackers(id, null))).toEqual({
      trackers: [OWN],
      changed: false,
    });
    await expect(jobs.run((service) => service.setTrackers(id, ["x"]))).rejects.toMatchObject({
      _tag: "TorrentRefused",
    });
  });

  test("of a magnet link nobody has answered are asked too", async () => {
    const { addMagnet, peers, jobs } = setup();
    const link = `${magnetLink(readTorrent(PACK))}&tr=${encodeURIComponent(OWN)}`;
    const { id } = await addMagnet(link);
    expect(await jobs.run((service) => service.trackers(id))).toEqual({
      trackers: [OWN],
      changed: false,
    });
    await jobs.run((service) => service.setTrackers(id, [NEW]));
    await jobs.run((service) => service.restartTorrent(id));
    await eventually(() => peers.asked.at(-1)?.includes(encodeURIComponent(NEW)) === true);
    expect(peers.asked.at(-1)).not.toContain(encodeURIComponent(OWN));
  });

  test("are nothing a plain download has", async () => {
    const { addFile, jobs } = setup();
    const { id } = await addFile("a.bin");
    for (const call of [
      jobs.run((service) => service.trackers(id)),
      jobs.run((service) => service.setTrackers(id, null)),
      jobs.run((service) => service.restartTorrent(id)),
      jobs.run((service) => service.peers(id)),
    ]) {
      await expect(call).rejects.toMatchObject({ _tag: "TorrentRefused" });
    }
  });
});

describe("uploading", () => {
  /** A torrent of 10,050 bytes that has just been saved. */
  const finished = async (ratio?: number) => {
    const kit = setup(ratio === undefined ? {} : { ratio });
    const job = await kit.add(PACK);
    await eventually(() => kit.engine.running.has(job.id));
    kit.arrives(job.id, 10_050);
    await kit.jobs.until(job.id, ({ doneBytes }) => doneBytes === 10_050);
    kit.engine.complete(job.id);
    await kit.jobs.until(job.id, ({ state }) => state === "done");
    return { ...kit, id: job.id, uploads: kit.engine.uploads };
  };
  const uploading = async (ratio: number) => {
    const kit = await finished(ratio);
    await eventually(() => kit.uploads.running.has(kit.id));
    return kit;
  };

  test("does not happen unless the settings say so", async () => {
    const { uploads, get, id } = await finished();
    await Bun.sleep(50);
    expect(uploads.started).toEqual([]);
    // Something may be kept from a try to save it when the settings still asked for uploading.
    expect(uploads.dropped).toEqual([id]);
    expect(await get(id)).not.toHaveProperty("uploading");
  });

  test("goes on until the ratio is reached, and takes no place in the queue", async () => {
    const { uploads, get, id, addFile, engine, settings } = await uploading(2);
    settings.control.current = { ...settings.control.current, simultaneousDownloads: 1 };
    const file = await addFile("a.bin");
    await eventually(() => engine.running.has(file.id));
    uploads.sends(id, 15_000, 700);
    await eventually(() => uploads.running.has(id));
    await Bun.sleep(30);
    expect(await get(id)).toMatchObject({
      state: "done",
      uploading: true,
      uploadedBytes: 15_000,
      uploadBps: 700,
    });
    uploads.sends(id, 20_100);
    await eventually(() => uploads.dropped.includes(id));
    const after = await get(id);
    expect(after.uploadedBytes).toBe(20_100);
    expect(after).not.toHaveProperty("uploading");
    expect(after).not.toHaveProperty("uploadBps");
  });

  test("gives up when aria2 stops each time before anything is sent", async () => {
    const { uploads, id, jobs } = await uploading(3);
    for (let start = 1; start <= 6; start += 1) {
      await eventually(() => uploads.started.length === start && uploads.running.has(id));
      uploads.sends(id, 0);
      await Bun.sleep(20);
      uploads.fail(id, new UploadLost({ reason: "aria2 has stopped" }));
    }
    await Bun.sleep(60);
    expect(uploads.started).toHaveLength(6);
    const log = await jobs.run((service) => service.log(id));
    expect(JSON.stringify(log)).toContain("it is uploaded again after a restart");
    await jobs.run((service) => service.restartTorrent(id));
    await eventually(() => uploads.running.has(id));
  });

  test("counts on after a restart and after aria2 stopped", async () => {
    const { uploads, id, jobs, start } = await uploading(3);
    uploads.sends(id, 6000);
    await Bun.sleep(30);
    await jobs.dispose();
    const again = start();
    await eventually(() => uploads.started.length === 2 && uploads.running.has(id));
    uploads.sends(id, 1000);
    await Bun.sleep(30);
    uploads.fail(id, new UploadLost({ reason: "aria2 has stopped" }));
    await eventually(() => uploads.started.length === 3 && uploads.running.has(id));
    uploads.sends(id, 500);
    await Bun.sleep(30);
    expect((await again.run((service) => service.get(id))).uploadedBytes).toBe(7500);
    expect(uploads.dropped).toEqual([]);
  });

  test("ends when the files changed, and says so in the log", async () => {
    const { uploads, get, id, jobs } = await uploading(2);
    uploads.fail(id, new UploadEnded({ reason: "The files have changed" }));
    await eventually(() => uploads.dropped.includes(id));
    expect(await get(id)).not.toHaveProperty("uploading");
    const log = await jobs.run((service) => service.log(id));
    expect(log.at(-1)).toMatchObject({
      level: "warning",
      text: "Uploading stopped: The files have changed",
    });
  });

  test("is stopped by a person for good, and by removing the job", async () => {
    const one = await uploading(2);
    const stopped = await one.jobs.run((service) => service.stopUpload(one.id));
    expect(stopped).not.toHaveProperty("uploading");
    expect(one.uploads.running.has(one.id)).toBe(false);
    expect(one.uploads.dropped).toEqual([one.id]);
    // Asked again, it deletes what the first time may have left.
    await one.jobs.run((service) => service.stopUpload(one.id));
    expect(one.uploads.dropped).toEqual([one.id, one.id]);
    await one.jobs.dispose();
    one.start();
    await Bun.sleep(50);
    expect(one.uploads.started).toHaveLength(1);

    const other = await uploading(2);
    await other.jobs.run((service) => service.remove(other.id, { deleteFile: false }));
    expect(other.uploads.running.has(other.id)).toBe(false);
    expect(other.uploads.dropped).toEqual([other.id]);
  });

  test("tells how fast it went, also after a restart", async () => {
    const { uploads, id, jobs, start } = await uploading(3);
    expect(await jobs.run((service) => service.speed(id))).not.toHaveProperty("upload");
    uploads.sends(id, 0, 0);
    await Bun.sleep(30);
    uploads.sends(id, 6000, 700);
    await Bun.sleep(30);
    const { upload, peakBps } = await jobs.run((service) => service.speed(id));
    expect(upload?.peakBps).toBe(700);
    expect(peakBps).toBe(100);
    await jobs.dispose();
    const again = start();
    await eventually(() => uploads.started.length === 2);
    expect((await again.run((service) => service.speed(id))).upload?.peakBps).toBe(700);
  });

  test("starts again from what it has when asked, and does nothing for a torrent at rest", async () => {
    const { uploads, id, jobs } = await uploading(3);
    uploads.sends(id, 6000);
    await Bun.sleep(30);
    await jobs.run((service) => service.restartTorrent(id));
    await eventually(() => uploads.started.length === 2 && uploads.running.has(id));
    uploads.sends(id, 500);
    await Bun.sleep(30);
    expect((await jobs.run((service) => service.get(id))).uploadedBytes).toBe(6500);
    expect(uploads.dropped).toEqual([]);
    await jobs.run((service) => service.stopUpload(id));
    await jobs.run((service) => service.restartTorrent(id));
    await Bun.sleep(30);
    expect(uploads.started).toHaveLength(2);
  });

  test("keeps the same torrent from being added again meanwhile", async () => {
    const { add, id, jobs } = await uploading(2);
    await expect(add(PACK)).rejects.toMatchObject({ _tag: "TorrentExists", id });
    await jobs.run((service) => service.stopUpload(id));
    expect((await add(PACK)).state).toBe("queued");
  });

  test("ends at the next look when the setting is turned off, and bounds are passed on", async () => {
    const { uploads, id, jobs, settings } = await uploading(50);
    settings.control.current = {
      ...settings.control.current,
      uploadRatio: null,
      uploadSpeedLimit: 4096,
      mostPeers: 9,
    };
    await jobs.run((service) => service.settingsChanged);
    expect(uploads.limits).toEqual({ uploadSpeedLimit: 4096, mostPeers: 9 });
    uploads.sends(id, 1);
    await eventually(() => uploads.dropped.includes(id));
  });

  test("counts once what is sent while it still downloads, whatever aria2 goes on from", async () => {
    const { add, engine, get, jobs } = setup({ ratio: 2 });
    const { id } = await add(PACK);
    const sends = async (sentBytes: number) => {
      await eventually(() => engine.running.has(id));
      engine.progress(id, {
        phase: "downloading",
        fileName: "Pack",
        sizeBytes: 10_050,
        doneBytes: 4000,
        speedBps: 10,
        sentBytes,
        uploadBps: 30,
      });
      await Bun.sleep(50);
      return (await get(id)).uploadedBytes;
    };
    expect(await sends(300)).toBe(300);
    expect(await get(id)).toMatchObject({ uploadBps: 30 });
    await jobs.run((service) => service.pause(id));
    await jobs.run((service) => service.resume(id));
    // Its count of all runs, with what was sent after the last look.
    expect(await sends(350)).toBe(350);
    expect(await sends(400)).toBe(400);
    // aria2 was started anew from an older note.
    expect(await sends(100)).toBe(400);
    expect(await sends(150)).toBe(450);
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
