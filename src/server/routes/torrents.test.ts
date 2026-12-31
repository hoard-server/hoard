import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Layer, ManagedRuntime } from "effect";

import type { Job } from "../../domain/Job.ts";
import { createApp } from "../app.ts";
import { hostGuardLayer } from "../jobs/hostGuard.ts";
import { jobCoreLayer } from "../jobs/service.ts";
import { eventually, fakeEngine, fakeLookup, fakeMetainfos } from "../jobs/testKit.testing.ts";
import {
  call,
  fakePeerPort,
  fakePlugins,
  fakeTools,
  memoryStorage,
  TEST_KEY,
  withOidc,
} from "../testing.ts";
import { magnetLink, readTorrent } from "../torrents/metainfo.ts";
import { TEST_PEERS } from "../torrents/fakeTorrents.testing.ts";
import { madeFiles, makeTorrent } from "../torrents/torrent.testing.ts";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const PACK = makeTorrent(
  "Pack",
  madeFiles({ "a.bin": 1000, "b.bin": 2000 }),
  "http://tracker.test/announce",
);
const metainfo = Buffer.from(PACK).toString("base64");
const magnet = magnetLink(readTorrent(PACK));

/** The real job core and stores over a fake engine, behind the real routes. */
const world = (options: { readonly inspectMillis?: number } = {}) => {
  const downloadDir = mkdtempSync(join(tmpdir(), "hoard-torrent-routes-"));
  cleanups.push(() => rmSync(downloadDir, { recursive: true, force: true }));
  const engine = fakeEngine();
  const peers = fakeMetainfos();
  const runtime = ManagedRuntime.make(
    jobCoreLayer({ downloadDir, secret: "routes-secret-routes-secret-routes", ...options }).pipe(
      Layer.provide([engine.layer, peers.layer]),
      Layer.provideMerge(fakeLookup().layer),
      Layer.provide(hostGuardLayer([], async () => ["93.184.216.34"])),
      Layer.provideMerge(withOidc(memoryStorage)),
      Layer.merge(Layer.mergeAll(fakeTools(), fakePlugins(), fakePeerPort())),
    ),
  );
  cleanups.push(() => runtime.dispose());
  const app = createApp(runtime);
  const send = async (path: string, body?: object, method = "POST") => {
    const response = await call(app, `/api${path}`, {
      key: TEST_KEY,
      ...(body === undefined ? {} : { method, body }),
    });
    return { status: response.status, body: await response.json() };
  };
  return { app, downloadDir, engine, peers, send };
};

describe("the torrent routes", () => {
  test("look at a torrent file, add it with some of its files, and change them", async () => {
    const { engine, send } = world();
    const offer = await send("/torrents/inspect", { metainfo });
    expect(offer).toEqual({ status: 200, body: { info: readTorrent(PACK), metainfo } });

    const added = await send("/torrents", { metainfo, files: [2], category: "music" });
    expect(added).toMatchObject({
      status: 200,
      body: { engine: "torrent", sizeBytes: 2000, category: "music", createdBy: "laptop" },
    });
    const { id } = added.body as Job;
    await eventually(() => engine.running.has(id));

    expect(await send(`/jobs/${id}/files`, { files: null })).toMatchObject({
      status: 200,
      body: { sizeBytes: 3000 },
    });
    expect(await send(`/jobs/${id}/files`)).toEqual({
      status: 200,
      body: { doneBytes: [], chosen: null },
    });
    expect(await send(`/jobs/${id}/torrent`)).toMatchObject({
      status: 200,
      body: { chosen: null, info: { name: "Pack" } },
    });
    expect(await send("/torrents", { magnet })).toEqual({
      status: 409,
      body: {
        error: "TorrentExists",
        detail: "This torrent is in the list already: Pack",
        jobId: id,
      },
    });
  });

  test("answer what a magnet link holds once peers have sent it", async () => {
    const { peers, send } = world();
    peers.send(PACK);
    const offer = await send("/torrents/inspect", { magnet });
    expect(offer).toMatchObject({ status: 200, body: { info: { name: "Pack" }, metainfo } });
  });

  test("download a torrent file from its web address to look at it", async () => {
    const { peers, send } = world();
    peers.send(PACK);
    const link = { url: "https://files.example/pack.torrent" };
    const offer = await send("/torrents/inspect", { link });
    expect(offer).toMatchObject({ status: 200, body: { info: { name: "Pack" }, metainfo } });
    expect(peers.downloaded).toEqual([link.url]);
    expect((await send("/torrents/inspect", { link, magnet })).status).toBe(422);
  });

  test("open a finished download that is a torrent file, and nothing else", async () => {
    const { downloadDir, engine, send } = world();
    const look = (job: string) => send("/torrents/inspect", { job });
    const get = async (id: string) => (await send(`/jobs/${id}`)).body as Job;
    const add = async (name: string) => {
      const { id } = (await send("/jobs", { url: `https://files.example/${name}`, fileName: name }))
        .body as Job;
      await eventually(() => engine.running.has(id));
      return id;
    };
    /** Ends the download with `bytes` in its place, or with nothing there. */
    const finish = async (id: string, bytes: Uint8Array | string | null) => {
      engine.complete(id);
      let job = await get(id);
      while (job.state !== "done") {
        await Bun.sleep(5);
        job = await get(id);
      }
      if (bytes !== null) await Bun.write(join(downloadDir, job.folder, job.fileName ?? ""), bytes);
    };

    const pack = await add("pack.torrent");
    expect(await look(pack)).toMatchObject({ status: 409, body: { error: "InvalidJobState" } });
    await finish(pack, PACK);
    expect(await look(pack)).toEqual({ status: 200, body: { info: readTorrent(PACK), metainfo } });

    const page = await add("page.torrent");
    await finish(page, "<html>Sign in</html>");
    expect(await look(page)).toMatchObject({ status: 422, body: { error: "TorrentRefused" } });

    const gone = await add("gone.torrent");
    await finish(gone, null);
    expect(await look(gone)).toMatchObject({
      status: 422,
      body: { detail: "The file is no longer there" },
    });
    expect((await look("no-such-job")).status).toBe(404);
    expect((await send("/torrents/inspect", { job: pack, magnet })).status).toBe(422);
  });

  test("say with a status of its own that nobody has sent the list of files", async () => {
    const { send } = world({ inspectMillis: 20 });
    expect(await send("/torrents/inspect", { magnet })).toMatchObject({
      status: 424,
      body: { error: "TorrentSilent" },
    });
  });

  test("stop asking for a caller that went away", async () => {
    const { app, peers } = world();
    const gone = new AbortController();
    const answer = app.handle(
      new Request("http://localhost/api/torrents/inspect", {
        method: "POST",
        headers: { authorization: `Bearer ${TEST_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ magnet }),
        signal: gone.signal,
      }),
    );
    await eventually(() => peers.asked.length === 1);
    gone.abort();
    expect((await answer).status).toBe(422);
  });

  test("tell who a torrent exchanges data with, and change its trackers", async () => {
    const { engine, send } = world();
    const { id } = (await send("/torrents", { metainfo })).body as Job;
    await eventually(() => engine.running.has(id));
    expect(await send(`/jobs/${id}/peers`)).toEqual({ status: 200, body: [] });
    engine.uploads.peers.set(id, TEST_PEERS);
    expect(await send(`/jobs/${id}/peers`)).toEqual({ status: 200, body: [...TEST_PEERS] });

    const own = { trackers: ["http://tracker.test/announce"], changed: false };
    expect(await send(`/jobs/${id}/trackers`)).toEqual({ status: 200, body: own });
    const trackers = ["udp://new.test:80"];
    expect(await send(`/jobs/${id}/trackers`, { trackers }, "PUT")).toEqual({
      status: 200,
      body: { trackers, changed: true },
    });
    expect((await send(`/jobs/${id}/trackers`, { trackers: ["x"] }, "PUT")).status).toBe(422);
    expect(await send(`/jobs/${id}/restart`, {})).toMatchObject({ status: 200, body: { id } });
    await eventually(() => engine.started.length === 2);
    expect(engine.started[1]?.torrent?.trackers).toEqual(trackers);
    expect(await send(`/jobs/${id}/trackers`, { trackers: null }, "PUT")).toEqual({
      status: 200,
      body: own,
    });
    expect((await send("/jobs/gone/peers")).status).toBe(404);
  });

  test("say why they refuse", async () => {
    const { send } = world();
    for (const body of [
      {},
      { magnet, metainfo },
      { magnet: "http://a.example" },
      { metainfo: "AA==" },
    ]) {
      expect(await send("/torrents", body)).toMatchObject({
        status: 422,
        body: { error: "TorrentRefused" },
      });
    }
    expect((await send("/torrents", { magnet, files: [1] })).status).toBe(422);
    expect((await send("/torrents", { metainfo, files: [3] })).status).toBe(422);
    const { body } = await send("/jobs", { url: "http://files.example/a.bin" });
    expect((await send(`/jobs/${(body as Job).id}/torrent`)).status).toBe(422);
    expect((await send("/jobs/gone/torrent")).status).toBe(404);
  });

  test("need a caller", async () => {
    const { app } = world();
    for (const path of [
      "/api/torrents",
      "/api/torrents/inspect",
      "/api/jobs/x/files",
      "/api/jobs/x/restart",
    ]) {
      expect((await call(app, path, { method: "POST", body: {} })).status).toBe(401);
    }
    for (const part of ["torrent", "peers", "trackers"]) {
      expect((await call(app, `/api/jobs/x/${part}`)).status).toBe(401);
    }
    const put = { method: "PUT", body: { trackers: null } };
    expect((await call(app, "/api/jobs/x/trackers", put)).status).toBe(401);
  });
});
