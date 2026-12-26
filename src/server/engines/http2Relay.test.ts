import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createSecureServer, type Http2SecureServer } from "node:http2";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";

import { Effect, Stream } from "effect";

import { LOOKUP_LIMITS } from "../../domain/Resolve.ts";
import { cookie } from "../jobs/testKit.testing.ts";
import type { EngineRequest } from "../ports/DownloadEngine.ts";
import { MEDIA_TOOLS } from "./fixture.testing.ts";
import { startGuardProxy } from "./guardProxy.ts";
import {
  mayWantHttp2,
  relayedAddress,
  relayedManifest,
  relayedPlaylist,
  withoutRelay,
} from "./http2Relay.ts";
import { makePageLookup } from "./lookup.ts";
import { makeYtdlpEngine } from "./ytdlp.ts";

setDefaultTimeout(60_000);

const { YTDLP, FFMPEG, REAL } = MEDIA_TOOLS;

test("only an https address on the usual port asks for the relay", () => {
  expect(relayedAddress("https://a.test/v/x.m3u8?t=1")).toBe("http://a.test:443/v/x.m3u8?t=1");
  expect(relayedAddress("https://a.test:443/x")).toBe("http://a.test:443/x");
  expect(relayedAddress("https://a.test")).toBe("http://a.test:443");
  expect(relayedAddress("https://a.test:8443/x")).toBeNull();
  expect(relayedAddress("http://a.test/x")).toBeNull();
  expect(withoutRelay('{"u":"http://a.test:443/x","v":"http://b.test:4430/x"}')).toBe(
    '{"u":"https://a.test/x","v":"http://b.test:4430/x"}',
  );
});

test("a playlist's https addresses ask for the relay, an address inside another stays", () => {
  const list = [
    "#EXTM3U",
    '#EXT-X-KEY:METHOD=AES-128,URI="https://a.test/k.key"',
    "https://a.test/1.ts?from=https://b.test/x",
    "2.ts",
    "http://c.test/3.ts",
    "https://a.test:8443/4.ts",
    "//cdn.test/5.ts",
    "//cdn.test:8443/6.ts",
    '#EXT-X-MAP:URI="//cdn.test/i.mp4"',
  ].join("\r\n");
  expect(relayedPlaylist(list).split("\r\n")).toEqual([
    "#EXTM3U",
    '#EXT-X-KEY:METHOD=AES-128,URI="http://a.test:443/k.key"',
    "http://a.test:443/1.ts?from=https://b.test/x",
    "2.ts",
    "http://c.test/3.ts",
    "https://a.test:8443/4.ts",
    // Without a scheme it has the site's, which is https.
    "http://cdn.test:443/5.ts",
    "https://cdn.test:8443/6.ts",
    '#EXT-X-MAP:URI="http://cdn.test:443/i.mp4"',
  ]);
});

test("a DASH manifest's addresses ask for the relay, its schemes and namespaces stay", () => {
  const manifest = (site: string) =>
    `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:x="https://a.test/ns">
<BaseURL>${site}/v/</BaseURL><Role schemeIdUri="https://a.test/role"/>
<SegmentTemplate media="${site}/$Number$.m4s?a=1&amp;b=2" initialization='${site}/init.mp4'/>
<SegmentURL media="2.m4s"/></MPD>`;
  expect(relayedManifest(manifest("https://a.test"))).toBe(manifest("http://a.test:443"));
  expect(relayedManifest(manifest("//a.test"))).toBe(manifest("http://a.test:443"));
});

test("only a first request refused with 403 is worth HTTP/2", () => {
  const refused = "[generic] Got HTTP Error 403 caused by Cloudflare anti-bot challenge";
  expect(mayWantHttp2("https://a.test/x", refused)).toBe(true);
  expect(mayWantHttp2("https://a.test/x", "[generic] x: HTTP Error 403: Forbidden")).toBe(true);
  expect(mayWantHttp2("http://a.test/x", refused)).toBe(false);
  expect(mayWantHttp2("https://a.test/x", "[site] x: HTTP Error 403: Forbidden")).toBe(false);
  expect(mayWantHttp2("https://a.test/x", "[generic] x: HTTP Error 404: Not Found")).toBe(false);
  expect(mayWantHttp2("https://a.test/x", null)).toBe(false);
});

describe.skipIf(!REAL || Bun.which("openssl") === null)("a site that answers only HTTP/2", () => {
  const root = mkdtempSync(join(tmpdir(), "hoard-relay-"));
  const seen: Array<{ version: string; path: string; headers: Record<string, unknown> }> = [];
  let site: Http2SecureServer | undefined;
  let port = 0;
  let ca = "";
  // The site's certificate is this test's own, which yt-dlp cannot be told of.
  const ytdlpPath = join(root, "yt-dlp");

  beforeAll(async () => {
    const made = Bun.spawnSync(
      [
        ...["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"],
        ...["-nodes", "-keyout", "key.pem", "-out", "cert.pem", "-days", "2"],
        ...["-subj", "/CN=a.test", "-addext", "subjectAltName=DNS:a.test"],
      ],
      { cwd: root },
    );
    expect(made.exitCode).toBe(0);
    ca = readFileSync(join(root, "cert.pem"), "utf8");
    writeFileSync(ytdlpPath, `#!/bin/sh\nexec "${YTDLP}" --no-check-certificates "$@"\n`, {
      mode: 0o755,
    });
    const media = join(root, "media");
    mkdirSync(media);
    const clip = Bun.spawnSync(
      [
        ...[FFMPEG ?? "ffmpeg", "-loglevel", "error", "-f", "lavfi"],
        ...["-i", "testsrc=duration=3:size=160x120:rate=25", "-c:v", "libx264", "-g", "25"],
        ...["-f", "hls", "-hls_time", "1", "-hls_list_size", "0", "list.m3u8"],
      ],
      { cwd: media },
    );
    expect(clip.exitCode).toBe(0);
    site = createSecureServer(
      { key: readFileSync(join(root, "key.pem")), cert: ca, allowHTTP1: true },
      (request, response) => {
        const { httpVersion: version, url: path, headers } = request;
        seen.push({ version, path, headers });
        if (!version.startsWith("2")) return void response.writeHead(403).end("Refused");
        if (path === "/moved.m3u8") {
          return void response.writeHead(302, { location: "https://a.test/list.m3u8" }).end();
        }
        if (path === "/elsewhere") {
          return void response.writeHead(302, { location: "//cdn.test/x" }).end();
        }
        if (path === "/plain.bin") {
          const type = { "content-type": "application/octet-stream" };
          return void response.writeHead(200, type).end(Buffer.alloc(4096, 7));
        }
        // Compressed though nobody asked for it.
        const packed = /^\/packed\.(gzip|br|deflate)\/(.*)$/.exec(path);
        if (packed) {
          const [, encoding = "", what] = packed;
          const text =
            what === "x.mpd"
              ? "<MPD><BaseURL>https://a.test/v/</BaseURL></MPD>"
              : "#EXTM3U\nhttps://a.test/1.ts\n";
          const pack = { gzip: gzipSync, br: brotliCompressSync, deflate: deflateSync }[encoding];
          const body = pack?.(text) ?? Buffer.alloc(0);
          const head = { "content-encoding": encoding, "content-length": body.length };
          return void response.writeHead(200, head).end(body);
        }
        const name = path.slice(1);
        if (!readdirSync(media).includes(name)) return void response.writeHead(404).end();
        const file = readFileSync(join(media, name));
        // Whole addresses, as such sites give them.
        const body =
          name === "list.m3u8"
            ? Buffer.from(file.toString().replace(/^list/gm, "https://a.test/list"))
            : file;
        response.writeHead(200, { "content-length": body.length }).end(body);
      },
    );
    await new Promise<void>((resolve) => site?.listen(0, "127.0.0.1", resolve));
    const at = site.address();
    port = typeof at === "object" && at ? at.port : 0;
  });

  afterAll(() => {
    site?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const guard = {
    check: async (hostname: string) =>
      hostname === "a.test" || hostname === "wrong.test"
        ? { status: "allowed" as const, addresses: ["127.0.0.1"] }
        : { status: "refused" as const, reason: `${hostname} is private` },
  };
  const options = () => ({
    ytdlpPath,
    ffmpegPath: FFMPEG ?? "ffmpeg",
    jsRuntime: null,
    cacheDir: join(root, "cache"),
  });

  /** One request in the relay's form, sent as yt-dlp sends it. */
  const ask = async (address: string, http2: boolean, extra = "") => {
    const proxy = await startGuardProxy(guard, { port, ca });
    let refused = 0;
    const session = proxy.open(() => (refused += 1), http2);
    const auth = Buffer.from(`${session.user}:${session.password}`).toString("base64");
    const answer = await new Promise<string>((resolve) => {
      let text = "";
      const client = connect(Number(new URL(session.url).port), "127.0.0.1");
      client.on("data", (chunk) => (text += chunk.toString("latin1")));
      client.on("error", () => {});
      client.on("close", () => resolve(text));
      client.write(
        `GET ${address} HTTP/1.1\r\nHost: x\r\nProxy-Authorization: Basic ${auth}\r\n${extra}\r\n`,
      );
    });
    session.close();
    await proxy.close();
    return { answer, refused };
  };

  test("the request goes on without the proxy's password, and a redirect stays with the relay", async () => {
    seen.length = 0;
    const { answer } = await ask(
      "http://a.test:443/moved.m3u8",
      true,
      "Origin: https://player.test\r\nCookie: sid=1\r\nAccept-Encoding: gzip\r\nConnection: close\r\n",
    );
    expect(answer).toStartWith("HTTP/1.1 302 ");
    expect(answer).toContain("location: http://a.test:443/list.m3u8\r\n");
    const sent = seen[0]?.headers ?? {};
    expect(sent).toMatchObject({ origin: "https://player.test", cookie: "sid=1" });
    for (const name of ["proxy-authorization", "connection", "accept-encoding"]) {
      expect(name in sent).toBe(false);
    }
  });

  test("a redirect without a scheme stays https, so with the relay", async () => {
    const { answer } = await ask("http://a.test:443/elsewhere", true);
    expect(answer).toContain("location: http://cdn.test:443/x\r\n");
  });

  test("a playlist that comes compressed is changed all the same", async () => {
    for (const encoding of ["gzip", "br", "deflate"]) {
      for (const [name, body] of [
        ["list.m3u8", "#EXTM3U\nhttp://a.test:443/1.ts\n"],
        ["x.mpd", "<MPD><BaseURL>http://a.test:443/v/</BaseURL></MPD>"],
      ] as const) {
        const { answer } = await ask(`http://a.test:443/packed.${encoding}/${name}`, true);
        const [head = "", sent] = answer.split("\r\n\r\n");
        expect(sent).toBe(body);
        expect(head).not.toContain("content-encoding");
        expect(head).toContain(`content-length: ${body.length}`);
      }
    }
  });

  test("a plain file is not offered: its download could not use the relay", async () => {
    const proxy = await startGuardProxy(guard, { port, ca });
    const found = await Effect.runPromise(
      makePageLookup(options(), proxy, guard)
        .resolve({ url: "https://a.test/plain.bin", cookies: [] })
        .pipe(Effect.result),
    );
    await proxy.close();
    expect(found).toMatchObject({ failure: { reason: expect.stringContaining("403") } });
  });

  test("a second try that runs out of time leaves the site's own answer", async () => {
    const slow = join(root, "slow-yt-dlp");
    // Hangs once it is given an address in the relay's form.
    writeFileSync(
      slow,
      `#!/bin/sh\ninput=$(cat)\ncase "$input" in *:443/*) exec sleep 30;; esac\nprintf '%s\\n' "$input" | "${ytdlpPath}" "$@"\n`,
      { mode: 0o755 },
    );
    const proxy = await startGuardProxy(guard, { port, ca });
    const lookup = makePageLookup({ ...options(), ytdlpPath: slow }, proxy, guard, {
      bounds: { ...LOOKUP_LIMITS, timeoutSeconds: 8 },
    });
    const found = await Effect.runPromise(
      lookup.resolve({ url: "https://a.test/list.m3u8", cookies: [] }).pipe(Effect.result),
    );
    await proxy.close();
    expect(found).toMatchObject({ failure: { reason: expect.stringContaining("403") } });
  });

  test("a certificate for another name is refused, and so is a host the guard refuses", async () => {
    seen.length = 0;
    expect((await ask("http://wrong.test:443/list.m3u8", true)).answer).toStartWith("HTTP/1.1 502");
    const { answer, refused } = await ask("http://private.test:443/list.m3u8", true);
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(refused).toBe(1);
    expect(seen).toEqual([]);
  });

  test("a lookup refused over HTTP/1.1 is answered over HTTP/2, with the cookies", async () => {
    seen.length = 0;
    const proxy = await startGuardProxy(guard, { port, ca });
    const lookup = makePageLookup(options(), proxy, guard);
    const found = await Effect.runPromise(
      lookup
        .resolve({
          url: "https://a.test/list.m3u8",
          cookies: [cookie("a.test", "sid", "letmein", { secure: true })],
        })
        .pipe(Effect.result),
    );
    const missing = await Effect.runPromise(
      lookup.resolve({ url: "https://a.test/gone", cookies: [] }).pipe(Effect.result),
    );
    await proxy.close();
    expect(found).toMatchObject({ success: { engine: "ytdlp" } });
    expect(seen[0]?.version).toBe("1.1");
    const relayed = seen.find(({ version }) => version.startsWith("2"));
    expect(relayed?.headers["cookie"]).toBe("sid=letmein");
    // Refused there too: the first answer is the one to show.
    expect(missing).toMatchObject({ failure: { reason: expect.stringContaining("403") } });
  });

  test("a stream is downloaded over HTTP/2, every piece of it", async () => {
    seen.length = 0;
    const proxy = await startGuardProxy(guard, { port, ca });
    const engine = makeYtdlpEngine(options(), proxy);
    const directory = join(root, "downloads");
    const request: EngineRequest = {
      jobId: "job",
      url: "https://a.test/moved.m3u8",
      engine: "ytdlp",
      media: null,
      directory,
      fileName: "clip",
      referer: null,
      userAgent: null,
      headers: { Origin: "https://player.test" },
      cookies: [],
      speedLimit: null,
    };
    const notes: Array<string> = [];
    await Effect.runPromise(
      Stream.runDrain(engine.download(request, (_level, text) => void notes.push(text))),
    );
    const saved = await Effect.runPromise(engine.publish(request, () => ""));
    await proxy.close();
    expect(saved.fileName).toBe("clip.mp4");
    expect(notes.join()).toContain("again over HTTP/2");
    const pieces = seen.filter(({ path }) => path.endsWith(".ts"));
    expect(pieces).toHaveLength(3);
    for (const { version, headers } of pieces) {
      expect(version).toStartWith("2");
      expect(headers["origin"]).toBe("https://player.test");
    }
  });
});
