import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Exit, Fiber, Stream } from "effect";

import { HostGuard, hostGuardLayer } from "../jobs/hostGuard.ts";
import type { EngineProgress, EngineRequest } from "../ports/DownloadEngine.ts";
import {
  Aria2Lost,
  Aria2Refused,
  makeTorrentClient,
  type TorrentClient,
} from "../torrents/aria2Rpc.ts";
import { readMagnet, readTorrent } from "../torrents/metainfo.ts";
import {
  bencode,
  freePort,
  madeFiles,
  type MadeFile,
  makeHybrid,
  makeTorrent,
  startSeeder,
  startTracker,
} from "../torrents/torrent.testing.ts";
import { askSite, makePeerPort } from "../torrents/peerPort.ts";
import { findTool } from "./fixture.testing.ts";
import { type GuardProxy, startGuardProxy } from "./guardProxy.ts";
import { stagingDirectory } from "./partialFiles.ts";
import { fetchMetainfo, makeTorrentEngine } from "./torrent.ts";

setDefaultTimeout(60_000);

const ARIA2C = Bun.env["ARIA2C_PATH"]?.startsWith("/")
  ? Bun.env["ARIA2C_PATH"]
  : findTool("aria2/aria2c", "aria2c");
if (!ARIA2C) throw new Error("aria2c not found: run src/scripts/fetch-tools.sh");

const root = mkdtempSync(join(tmpdir(), "hoard-torrent-"));
const FILES = madeFiles({
  "a.bin": 700_000,
  "sub/映画.bin": 900_000,
  "empty.txt": 0,
  "c.bin": 500_000,
});

let proxy: GuardProxy;
let tracker: ReturnType<typeof startTracker>;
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

/** A client of the shared aria2, closed after the test. */
const client = (
  extra: { readonly callTimeoutMillis?: number; readonly port?: number } = {},
): TorrentClient => {
  const made = makeTorrentClient(
    { aria2cPath: ARIA2C, port: freePort(), dhtFile: null, trackerIntervalSeconds: 1, ...extra },
    proxy,
  );
  closing.push(() => made.close());
  return made;
};

/** A torrent somebody uploads, and a request to download it into a folder of its own. */
const setup = async (
  options: {
    readonly files?: ReadonlyArray<MadeFile>;
    readonly name?: string;
    readonly single?: boolean;
    readonly uploadLimit?: number;
    readonly hybrid?: boolean;
  } = {},
) => {
  tracker = startTracker();
  closing.push(tracker.close);
  const { files = FILES, name = "Pack", single = false } = options;
  const { torrent, onDisk } =
    options.hybrid === true
      ? makeHybrid(name, files, tracker.announce)
      : { torrent: makeTorrent(name, files, tracker.announce, single), onDisk: files };
  const base = mkdtempSync(join(root, "t-"));
  const seeder = await startSeeder({
    aria2cPath: ARIA2C,
    folder: join(base, "seed"),
    name,
    files: onDisk,
    torrent,
    announce: `http://127.0.0.1:${tracker.port}/announce`,
    single,
    ...(options.uploadLimit === undefined ? {} : { uploadLimit: options.uploadLimit }),
  });
  closing.push(seeder.close);
  const directory = join(base, "downloads");
  const request = (chosen: ReadonlyArray<number> | null = null): EngineRequest => ({
    jobId: "job-1",
    url: "magnet:?xt=urn:btih:0",
    engine: "torrent",
    media: null,
    directory,
    fileName: null,
    referer: null,
    userAgent: null,
    cookies: [],
    speedLimit: null,
    torrent: { metainfo: torrent, chosen },
  });
  return { torrent, directory, request };
};

/** Whether a file holds exactly these bytes. */
const holds = (path: string, bytes: Uint8Array) => readFileSync(path).equals(bytes);
const silent = () => {};

/** The processes of the shared aria2s this test runs, each with its command line. */
const sharedProcesses = () =>
  readdirSync("/proc").flatMap((pid) => {
    try {
      const line = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      const mine =
        line.includes("--conf-path=/dev/stdin") &&
        line.includes(`--stop-with-process=${process.pid}\0`);
      return mine ? [{ pid: Number(pid), line }] : [];
    } catch {
      return [];
    }
  });

describe("the torrent engine", () => {
  test("downloads a torrent through its tracker and saves it as a folder", async () => {
    const { directory, request } = await setup();
    const engine = makeTorrentEngine(client());
    const seen: Array<EngineProgress> = [];
    await Effect.runPromise(
      engine
        .download(request(), silent)
        .pipe(Stream.runForEach((progress) => Effect.sync(() => void seen.push(progress)))),
    );
    expect(await Effect.runPromise(engine.completed(request()))).toBe(true);
    const placed = await Effect.runPromise(engine.publish(request(), () => "Video"));
    expect(placed).toEqual({ fileName: "Pack", folder: "Video", sizeBytes: 2_100_000 });
    for (const { path, bytes } of FILES) {
      expect(holds(join(directory, "Video", "Pack", path), bytes)).toBe(true);
    }
    expect(seen[0]).toMatchObject({ fileName: "Pack", sizeBytes: 2_100_000 });
    expect(existsSync(stagingDirectory(directory, "job-1"))).toBe(false);
    // Asked again, as after a crash, it is the same folder.
    expect(await Effect.runPromise(engine.publish(request(), () => "Video"))).toEqual(placed);
    expect(readdirSync(join(directory, "Video"))).toEqual(["Pack"]);
  });

  test("saves only the chosen files, and gives a taken name a number", async () => {
    const { directory, request } = await setup();
    await Bun.write(join(directory, "Pack", "mine.txt"), "kept");
    const engine = makeTorrentEngine(client());
    expect(await Effect.runPromise(engine.arrived(request([2])))).toEqual([0, 0, 0, 0]);
    let most = 0;
    await Effect.runPromise(
      engine.download(request([2]), silent).pipe(
        Stream.runForEach(() =>
          Effect.map(engine.arrived(request([2])), ([, bytes = 0]) => {
            most = Math.max(most, bytes);
          }),
        ),
      ),
    );
    expect(most).toBeLessThanOrEqual(900_000);
    expect(await Effect.runPromise(engine.arrived(request([2])))).toEqual([0, 900_000, 0, 0]);
    const placed = await Effect.runPromise(engine.publish(request([2]), () => ""));
    expect(placed).toEqual({ fileName: "Pack (1)", folder: "", sizeBytes: 900_000 });
    expect(readdirSync(join(directory, "Pack (1)"), { recursive: true }).toSorted()).toEqual([
      "sub",
      "sub/映画.bin",
    ]);
    expect(holds(join(directory, "Pack (1)", "sub/映画.bin"), FILES[1]!.bytes)).toBe(true);
    expect(readdirSync(join(directory, "Pack"))).toEqual(["mine.txt"]);
  });

  test("downloads a torrent that is of the old and the newer kind, without its filler", async () => {
    const { directory, request } = await setup({
      files: madeFiles({ "a.bin": 200_000, "b.bin": 300_000 }),
      hybrid: true,
    });
    const engine = makeTorrentEngine(client());
    await Effect.runPromise(engine.download(request(), silent).pipe(Stream.runDrain));
    // Nothing in it is named by the torrent, filler neither.
    const arrived = readdirSync(join(stagingDirectory(directory, "job-1"), "files"));
    expect(arrived.filter((name) => !/^\d+(\.aria2)?$/.test(name))).toEqual([]);
    const placed = await Effect.runPromise(engine.publish(request(), () => ""));
    expect(placed).toEqual({ fileName: "Pack", folder: "", sizeBytes: 500_000 });
    expect(readdirSync(join(directory, "Pack")).toSorted()).toEqual(["a.bin", "b.bin"]);
    const [a, b] = madeFiles({ "a.bin": 200_000, "b.bin": 300_000 });
    expect(holds(join(directory, "Pack/a.bin"), a!.bytes)).toBe(true);
    expect(holds(join(directory, "Pack/b.bin"), b!.bytes)).toBe(true);
  });

  test("saves a torrent of one file as that file", async () => {
    const files = madeFiles({ x: 300_000 });
    const { directory, request } = await setup({ files, name: "film.mkv", single: true });
    const engine = makeTorrentEngine(client());
    await Effect.runPromise(engine.download(request(), silent).pipe(Stream.runDrain));
    const placed = await Effect.runPromise(engine.publish(request(), () => ""));
    expect(placed).toEqual({ fileName: "film.mkv", folder: "", sizeBytes: 300_000 });
    expect(holds(join(directory, "film.mkv"), files[0]!.bytes)).toBe(true);
  });

  test("goes on after a pause, also with other files chosen", async () => {
    const { directory, request } = await setup({ uploadLimit: 400_000 });
    const engine = makeTorrentEngine(client());
    /** Runs until this much is here, then stops as a pause does. */
    const until = (bytes: number, chosen: ReadonlyArray<number>) =>
      Effect.runPromise(
        engine.download(request(chosen), silent).pipe(
          Stream.takeUntil(({ doneBytes }) => doneBytes >= bytes),
          Stream.runLast,
        ),
      );
    await until(200_000, [1]);
    // What aria2 wrote down as it stopped, for the file that was chosen.
    const [a, b, empty] = await Effect.runPromise(engine.arrived(request([1])));
    expect(a).toBeGreaterThanOrEqual(150_000);
    expect(a).toBeLessThanOrEqual(700_000);
    expect(b).toBeLessThan(a!);
    expect(empty).toBe(0);
    const first = await Effect.runPromise(
      engine.download(request([1, 4]), silent).pipe(Stream.take(1), Stream.runCollect),
    );
    expect([...first][0]!.doneBytes).toBeGreaterThanOrEqual(150_000);
    await Effect.runPromise(engine.download(request([1, 4]), silent).pipe(Stream.runDrain));
    await Effect.runPromise(engine.publish(request([1, 4]), () => ""));
    expect(holds(join(directory, "Pack/a.bin"), FILES[0]!.bytes)).toBe(true);
    expect(holds(join(directory, "Pack/c.bin"), FILES[3]!.bytes)).toBe(true);
    expect(existsSync(join(directory, "Pack/sub"))).toBe(false);
  });

  test("puts the torrent back when the shared aria2 dies", async () => {
    const { directory, request } = await setup({ uploadLimit: 500_000 });
    const shared = client();
    const engine = makeTorrentEngine(shared);
    const notes: Array<string> = [];
    let killed = false;
    await Effect.runPromise(
      engine
        .download(request(), (_, text) => void notes.push(text))
        .pipe(
          Stream.runForEach(({ doneBytes }) =>
            Effect.promise(async () => {
              if (killed || doneBytes === 0) return;
              killed = true;
              await shared.call("forceShutdown");
            }),
          ),
        ),
    );
    expect(notes).toEqual([expect.stringContaining("starting it again")]);
    await Effect.runPromise(engine.publish(request(), () => ""));
    expect(holds(join(directory, "Pack/a.bin"), FILES[0]!.bytes)).toBe(true);
  });

  test("puts the torrent back when another aria2 took the place of the one it was in", async () => {
    const { request } = await setup();
    const shared = client();
    let asked = 0;
    const engine = makeTorrentEngine({
      ...shared,
      call: async (method, ...rest) => {
        if (method === "tellStatus" && (asked += 1) === 1) throw new Aria2Refused("Unknown GID");
        return shared.call(method, ...rest);
      },
    });
    const notes: Array<string> = [];
    await Effect.runPromise(
      engine.download(request(), (_, text) => void notes.push(text)).pipe(Stream.runDrain),
    );
    expect(notes).toEqual([expect.stringContaining("starting it again")]);
    expect(await Effect.runPromise(engine.completed(request()))).toBe(true);
  });

  test("says where it saved the files also when its own folder could not be removed", async () => {
    const { directory, request } = await setup();
    const engine = makeTorrentEngine(client());
    await Effect.runPromise(engine.download(request(), silent).pipe(Stream.runDrain));
    const placed = await Effect.runPromise(engine.publish(request(), () => ""));
    const staging = stagingDirectory(directory, "job-1");
    for (const left of ["files", "named"]) mkdirSync(join(staging, left), { recursive: true });
    expect(await Effect.runPromise(engine.publish(request(), () => ""))).toEqual(placed);
  });

  test("gets a magnet link's list of files from its peers", async () => {
    const { torrent, directory } = await setup();
    const { infoHash, files } = readTorrent(torrent);
    const magnet = readMagnet(
      `magnet:?xt=urn:btih:${infoHash}&tr=${encodeURIComponent(tracker.announce)}`,
    );
    const got = await Effect.runPromise(fetchMetainfo(client(), magnet, directory));
    expect(readTorrent(got)).toMatchObject({ infoHash, files });
    expect(readdirSync(join(directory, ".hoard/magnets"))).toEqual([]);
  });

  test("stops waiting for a magnet link nobody has, and leaves nothing", async () => {
    const shared = client();
    const directory = mkdtempSync(join(root, "t-"));
    const magnet = readMagnet(`magnet:?xt=urn:btih:${"0".repeat(40)}`);
    const waiting = Effect.runFork(fetchMetainfo(shared, magnet, directory));
    await Bun.sleep(800);
    const exit = await Effect.runPromise(
      Fiber.interrupt(waiting).pipe(Effect.andThen(Fiber.await(waiting))),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(await shared.call("tellActive")).toEqual([]);
    expect(readdirSync(join(directory, ".hoard/magnets"))).toEqual([]);
  });

  test.skipIf(!existsSync("/proc"))("keeps its secret off the command line", async () => {
    const shared = client();
    await shared.call("getVersion");
    const mine = sharedProcesses();
    expect(mine.length).toBeGreaterThan(0);
    for (const { line } of mine) expect(line).not.toContain("rpc-secret");
  });

  test.skipIf(!existsSync("/proc"))("replaces an aria2 that hangs", async () => {
    const shared = client({ callTimeoutMillis: 1000 });
    await shared.call("getVersion");
    const [hung] = sharedProcesses();
    process.kill(hung!.pid, "SIGSTOP");
    await expect(shared.call("getVersion")).rejects.toBeInstanceOf(Aria2Lost);
    expect(await shared.call("getVersion")).toMatchObject({ version: expect.any(String) });
    expect(sharedProcesses().map(({ pid }) => pid)).not.toContain(hung!.pid);
  });

  test("says so when aria2 cannot be started, and leaves no way through the proxy", async () => {
    let open = 0;
    const counting: GuardProxy = {
      ...proxy,
      open: (...given) => {
        open += 1;
        const session = proxy.open(...given);
        return {
          ...session,
          close: () => {
            open -= 1;
            session.close();
          },
        };
      },
    };
    const missing = join(root, "no-aria2c");
    const shared = makeTorrentClient({ aria2cPath: missing, port: 1, dhtFile: null }, counting);
    await expect(shared.call("getVersion")).rejects.toBeInstanceOf(Aria2Lost);
    expect(open).toBe(0);
  });

  test("keeps what arrived when that cannot be noted", async () => {
    const { directory, request } = await setup();
    const engine = makeTorrentEngine(client());
    // A folder is in the note's way.
    const note = join(directory, ".hoard/finished/job-1");
    mkdirSync(note, { recursive: true });
    await Effect.runPromise(engine.download(request(), silent).pipe(Stream.runDrain));
    expect(await Effect.runPromise(engine.completed(request()))).toBe(true);
    rmSync(note, { recursive: true });
    await Effect.runPromise(engine.publish(request(), () => ""));
    expect(holds(join(directory, "Pack/a.bin"), FILES[0]!.bytes)).toBe(true);
  });

  test("asks no tracker or web address inside the network, also not when sent there", async () => {
    let inside = 0;
    const internal = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        inside += 1;
        return new Response("inside");
      },
    });
    let redirected = 0;
    const redirecting = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        redirected += 1;
        return Response.redirect(`http://127.0.0.1:${internal.port}/secret`);
      },
    });
    closing.push(
      () => internal.stop(true),
      () => redirecting.stop(true),
    );
    const direct = `http://127.0.0.1:${internal.port}`;
    const allowed = `http://tracker.test:${redirecting.port}`;
    const engine = makeTorrentEngine(client());
    const attempt = async (address: string, at: number) => {
      const plain = Buffer.from(makeTorrent(`Pack ${at}`, FILES, `${address}/announce`));
      // Its last key, before the end of the dictionary.
      const metainfo = Buffer.concat([
        plain.subarray(0, -1),
        bencode("url-list"),
        bencode(`${address}/seed/`),
        Buffer.from("e"),
      ]);
      const request: EngineRequest = {
        jobId: `job-${at}`,
        url: "magnet:?xt=urn:btih:0",
        engine: "torrent",
        media: null,
        directory: mkdtempSync(join(root, "t-")),
        fileName: null,
        referer: null,
        userAgent: null,
        cookies: [],
        speedLimit: null,
        torrent: { metainfo, chosen: null },
      };
      await Effect.runPromise(
        engine
          .download(request, silent)
          .pipe(Stream.runDrain, Effect.timeoutOption("4 seconds"), Effect.exit),
      );
    };
    await Promise.all([direct, allowed].map(attempt));
    // Both were tried: the tracker and the web address.
    expect(redirected).toBeGreaterThanOrEqual(2);
    expect(inside).toBe(0);
  });

  test("tells whether peers can connect: free, open once a torrent runs, or taken", async () => {
    const port = freePort();
    const shared = client({ port });
    const state = () => shared.withPort(async (now) => now);
    expect(await state()).toBe("free");

    const { request, torrent } = await setup({ uploadLimit: 20_000 });
    const run = Effect.runFork(
      Stream.runDrain(makeTorrentEngine(shared).download(request(), () => {})),
    );
    while ((await state()) !== "open") await Bun.sleep(50);
    await Effect.runPromise(Fiber.interrupt(run));

    // Another program has it, by either of the two ways.
    const other = freePort();
    const waiting = client({ port: other });
    const tcp = Bun.listen({ hostname: "127.0.0.1", port: other, socket: { data: () => {} } });
    expect(await waiting.withPort(async (now) => now)).toBe("taken");
    tcp.stop(true);
    const udp = await Bun.udpSocket({ hostname: "127.0.0.1", port: other });
    expect(await waiting.withPort(async (now) => now)).toBe("taken");
    udp.close();
    // Both are let go of again after a look.
    expect(await waiting.withPort(async (now) => now)).toBe("free");
    // aria2 runs without it: that it runs does not make the port Hoard's.
    const late = await Bun.udpSocket({ hostname: "127.0.0.1", port: other });
    await waiting.call("getVersion");
    expect(await waiting.withPort(async (now) => now)).toBe("taken");
    late.close();
    // Once the other program is gone, the next torrent opens it.
    const metainfo = Buffer.from(torrent).toString("base64");
    await waiting.call("addTorrent", metainfo, [], { dir: root });
    expect(await waiting.withPort(async (now) => now)).toBe("open");

    // Another program has it over IPv4 only: aria2 goes on with IPv6, which the check does not try.
    const half = freePort();
    const older = Bun.listen({ hostname: "0.0.0.0", port: half, socket: { data: () => {} } });
    const without = client({ port: half });
    await without.call("addTorrent", metainfo, [], { dir: root });
    expect(await without.withPort(async (now) => now)).toBe("taken");
    older.stop(true);
  });

  test("a torrent just accepted opens the port before a check holds it, and goes on meanwhile", async () => {
    const { torrent, directory } = await setup({ uploadLimit: 20_000 });
    const shared = client();
    mkdirSync(directory, { recursive: true });
    const metainfo = Buffer.from(torrent).toString("base64");
    const added = shared.call("addTorrent", metainfo, [], { dir: directory });
    await Promise.resolve();
    const site = Promise.withResolvers<void>();
    const state = await new Promise<string>((resolve) => {
      void shared.withPort(async (now) => {
        resolve(now);
        await site.promise;
      });
    });
    expect(state).toBe("open");
    // The site has not answered yet, and the torrent can still be paused.
    expect(await shared.call("remove", String(await added))).toBe(await added);
    site.resolve();
  });

  test("holds a free port for the check from outside, and torrents wait for it", async () => {
    const port = freePort();
    const shared = client({ port });
    const order: Array<string> = [];
    const site = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async ({ url }) => {
        const asked = Number(new URL(url).pathname.slice(1));
        const reachable = await Bun.connect({
          hostname: "127.0.0.1",
          port: asked,
          socket: { data: () => {} },
        }).then(
          () => true,
          () => false,
        );
        await Bun.sleep(100);
        order.push("checked");
        return Response.json({ ip: "192.0.2.1", port: asked, reachable });
      },
    });
    closing.push(() => site.stop(true));
    const address = `http://127.0.0.1:${site.port}`;
    const peerPort = makePeerPort(shared, port, (one) => askSite(one, address));
    const check = Effect.runPromise(peerPort.check);
    const called = shared.call("getVersion").then(() => order.push("called"));
    // Not the public address the site told too.
    expect(await check).toEqual({ reachable: true });
    await called;
    expect(order).toEqual(["checked", "called"]);
    // Nothing listens there any more.
    expect(await askSite(port, address)).toEqual({ reachable: false });

    const answer = async (body: string, status = 200) => {
      const odd = Bun.serve({ port: 0, fetch: () => new Response(body, { status }) });
      closing.push(() => odd.stop(true));
      const failure = await askSite(1, `http://127.0.0.1:${odd.port}`).catch((error) => error);
      return failure.reason;
    };
    expect(await answer("", 429)).toMatch(/asked too often/);
    expect(await answer("<html>")).toMatch(/says nothing about the port/);
    expect(await answer("{}", 500)).toMatch(/says nothing about the port/);
    expect(await answer("x".repeat(100_000))).toMatch(/says nothing about the port/);

    // A site that begins to answer and stops: the port is let go of, and torrents go on.
    const stalls = Bun.serve({
      port: 0,
      idleTimeout: 0,
      fetch: () =>
        new Response(new ReadableStream({ start: (body) => body.enqueue(Buffer.from("{")) })),
    });
    closing.push(() => stalls.stop(true));
    const stalled = makePeerPort(shared, port, (one) =>
      askSite(one, `http://127.0.0.1:${stalls.port}`, 200),
    );
    const failed = Effect.runPromise(Effect.flip(stalled.check));
    const again = Effect.runPromise(Effect.flip(stalled.check));
    const next = shared.call("getVersion");
    // Who asks a second time gets the same answer, and does not wait twice.
    expect(await failed).toMatchObject({ _tag: "PortCheckFailed" });
    expect(await again).toBe(await failed);
    await next;
    expect(await askSite(port, address)).toEqual({ reachable: false });

    // What is on its way to aria2 may start a torrent, which needs the port: it goes first.
    const both: Array<string> = [];
    const first = shared.call("getVersion").then(() => both.push("called"));
    await Promise.resolve();
    await Promise.all([first, shared.withPort(async () => both.push("held"))]);
    expect(both).toEqual(["called", "held"]);

    const taken = Bun.listen({ hostname: "0.0.0.0", port: freePort(), socket: { data: () => {} } });
    const refused = makePeerPort(client({ port: taken.port }), taken.port, () => {
      throw new Error("It must not be asked");
    });
    expect(await Effect.runPromise(Effect.flip(refused.check))).toMatchObject({
      reason: `Hoard can't use port ${taken.port}, so there is nothing to reach.`,
    });
    taken.stop(true);
  });
});
