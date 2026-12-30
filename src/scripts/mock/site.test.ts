import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import tailwind from "bun-plugin-tailwind";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { GROUPS, MAGNET, SIZES } from "./cases.ts";
import { contentOf } from "./content.ts";
import { addressOf, indexPage } from "./page.ts";
import { MockSite, otherOriginOf } from "./site.ts";
import { MockTorrent, TORRENT_FILES } from "./torrent.ts";
import { readMagnet, readTorrent } from "../../server/torrents/metainfo.ts";

const ROOT = resolve(import.meta.dir, "../../..");

let folder = "";
let site: MockSite;
let base = "";

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "mock-site-"));
  for (const name of ["clip.mp4", "master.m3u8", "film.mpd", "film.mp4"]) {
    await Bun.write(join(folder, name), name);
  }
  site = new MockSite({ media: folder });
  base = await site.start();
});

afterAll(async () => {
  await site.close();
  rmSync(folder, { recursive: true, force: true });
});

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { headers, redirect: "manual" });

describe("the content", () => {
  test("a part is the same as that part of the whole", () => {
    const whole = contentOf(0, 20_000);
    expect(whole.length).toBe(20_000);
    expect(contentOf(5000, 13_001)).toEqual(whole.slice(5000, 13_001));
    expect(contentOf(7, 7).length).toBe(0);
  });

  test("a shifted part is not", () => {
    expect(contentOf(4096, 8192)).not.toEqual(contentOf(0, 4096));
  });
});

describe("the site", () => {
  test("answers every address its page lists", async () => {
    // Only the head is read: some of the files are large, or slow.
    const lost = await Promise.all(
      GROUPS.flatMap(({ cases }) => cases).map(async (item) => {
        if (item.path === MAGNET) return [];
        const answer = await fetch(`${base}${addressOf(item)}`, {
          method: item.form ? "POST" : "GET",
          redirect: "manual",
        });
        await answer.body?.cancel();
        return answer.status === 404 && item.path !== "/trouble/404/file.bin" ? [item.path] : [];
      }),
    );
    expect(lost.flat()).toEqual([]);
  });

  test("sends the part that was asked for", async () => {
    const middle = await get("/files/small.bin", { range: "bytes=1000-4999" });
    expect(middle.status).toBe(206);
    expect(middle.headers.get("content-range")).toBe(`bytes 1000-4999/${SIZES.small}`);
    expect(await middle.bytes()).toEqual(contentOf(1000, 5000).slice());
    const end = await get("/files/small.bin", { range: "bytes=-10" });
    expect(await end.bytes()).toEqual(contentOf(SIZES.small - 10, SIZES.small).slice());
    expect((await get("/files/small.bin", { range: `bytes=${SIZES.small}-` })).status).toBe(416);
  });

  test("lets only the signed-in page have the file behind the login", async () => {
    expect((await get("/files/report.bin")).status).toBe(403);
    const cookie = (await get("/library")).headers.get("set-cookie")?.split(";")[0] ?? "";
    expect((await get("/files/report.bin", { cookie })).status).toBe(403);
    const signedIn = await get("/files/report.bin", { cookie, referer: `${base}/` });
    expect(signedIn.status).toBe(200);
    await signedIn.body?.cancel();
  });

  test("counts the requests of each address by itself", async () => {
    const statuses = async (path: string) => {
      const seen: number[] = [];
      for (let time = 0; time < 3; time += 1) seen.push((await get(path)).status);
      return seen;
    };
    expect(await statuses("/access/once/once.bin?id=a")).toEqual([200, 403, 403]);
    expect(await statuses("/access/once/once.bin?id=b")).toEqual([200, 403, 403]);
    expect(await statuses("/trouble/busy/busy.bin?id=a")).toEqual([503, 503, 200]);
  });

  test("refuses an expired link", async () => {
    const past = `/access/expires/expires.bin?until=${Date.now() - 1}`;
    expect((await get(past)).status).toBe(403);
  });

  test("gives a stream only to its own player on the other host", async () => {
    const page = await (await get("/stream/page.html")).text();
    const other = /fetch\("(http:\/\/localhost:\d+)\/stream\/"/.exec(page)?.[1] ?? "";
    expect(other).not.toBe("");
    const ask = (origin: string) =>
      fetch(`${other}/stream/master.m3u8`, { headers: { origin } }).then(({ status }) => status);
    expect(await ask(base)).toBe(200);
    expect(await ask(other)).toBe(403);
  });

  test("knows its other host at any address and port", () => {
    const other = (address: string, first: number) =>
      otherOriginOf(new URL(address), [first, first + 1]);
    expect(other("http://127.0.0.1:5070/x", 5070)).toBe("http://localhost:5071");
    expect(other("http://localhost:5071/x", 5070)).toBe("http://127.0.0.1:5070");
    expect(other("http://192.168.1.2:5070/x", 5070)).toBe("http://192.168.1.2:5071");
    expect(other("http://[::1]:5070/x", 5070)).toBe("http://[::1]:5071");
    // Browsers leave port 80 out of an address, and out of the Origin header.
    expect(other("http://127.0.0.1/x", 80)).toBe("http://localhost:81");
    expect(other("http://localhost:81/x", 80)).toBe("http://127.0.0.1");
  });

  test("its page says when there are no videos", () => {
    const page = (media: boolean, shared: boolean) => indexPage({ media, shared, magnet: "" });
    expect(page(false, true)).toContain("ffmpeg was not found");
    expect(page(true, false)).toContain("aria2c was not found");
    expect(page(true, true)).not.toContain("was not found");
  });

  test("its torrent file and its magnet link are of the same torrent", async () => {
    const info = readTorrent(await (await get("/torrent/series.torrent")).bytes());
    expect(info.files.map(({ path }) => path)).toEqual(TORRENT_FILES.map(({ path }) => path));
    const magnet = new MockTorrent().magnet(base);
    expect(readMagnet(magnet).infoHash).toBe(info.infoHash);
    expect(magnet).toContain(encodeURIComponent(`${base}/torrent/announce`));
    const page = indexPage({ media: true, shared: true, magnet });
    expect(page).toContain(`href="${magnet.replaceAll("&", "&amp;")}"`);
  });

  test("its tracker tells each of the others, at the address it was asked at", async () => {
    const ask = async (port: number, event = "") =>
      Buffer.from(
        await (await get(`/torrent/announce?port=${port}&event=${event}`)).bytes(),
      ).toString("latin1");
    expect(await ask(6881)).toEndWith("5:peers6:\x7f\x00\x00\x01\x1a\xe1e");
    expect(await ask(6882)).toContain("5:peers12:");
    expect(await ask(6881, "stopped")).toContain("5:peers6:");
  });

  test("its tracker names one on its own computer by the address another reached it at", () => {
    const torrent = new MockTorrent();
    const ask = (port: number, remoteAddress: string, localAddress: string) =>
      Buffer.from(
        torrent.announce(new URL(`http://mock.lan/torrent/announce?port=${port}`), {
          remoteAddress,
          localAddress,
        }),
      ).toString("latin1");
    ask(6881, "127.0.0.1", "127.0.0.1");
    // 192.168.1.10, not the other's own 127.0.0.1.
    expect(ask(6882, "::ffff:192.168.1.20", "::ffff:192.168.1.10")).toContain(
      "\xc0\xa8\x01\x0a\x1a\xe1",
    );
  });

  test("tells its address when it listens at one only", async () => {
    const other = new MockSite({ host: "localhost" });
    const address = await other.start();
    expect(address).toStartWith("http://localhost:");
    expect((await fetch(address)).status).toBe(200);
    await other.close();
  });
});

/** Every source file that ends up in a build of `entrypoints`, from the repository's root. */
const inputsOf = async (
  entrypoints: ReadonlyArray<string>,
  target: "bun" | "browser",
): Promise<ReadonlyArray<string>> => {
  const built = await Bun.build({
    entrypoints: entrypoints.map((path) => join(ROOT, path)),
    root: ROOT,
    target,
    plugins: [tailwind],
    metafile: true,
  });
  return Object.keys(built.metafile?.inputs ?? {});
};

describe("what Hoard ships", () => {
  const ofScripts = (inputs: ReadonlyArray<string>) =>
    inputs.filter((path) => path.includes("src/scripts/"));

  test("the executable holds nothing of the mock site or the end-to-end test", async () => {
    const inputs = await inputsOf(["src/server/index.ts"], "bun");
    expect(inputs.some((path) => path.endsWith("src/server/app.ts"))).toBe(true);
    expect(ofScripts(inputs)).toEqual([]);
    // The check itself sees such a file when there is one.
    expect(ofScripts(await inputsOf(["src/scripts/mock/site.ts"], "bun"))).not.toEqual([]);
  });

  test("nor does the extension", async () => {
    const parts = ["background/index", "download/main", "options/main", "popup/main"];
    const scripts = [...parts, "content/button", "content/clicks"];
    const inputs = await inputsOf(
      scripts.map((name) => `src/extension/${name}.ts`),
      "browser",
    );
    expect(inputs.length).toBeGreaterThan(scripts.length);
    expect(ofScripts(inputs)).toEqual([]);
  });
});
