import { createServer, type IncomingHttpHeaders, type RequestListener } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createServer as createTcpServer } from "node:net";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A program for the tests that run the real tools: `.tools/` in this folder or one above, else the `PATH`'s. */
export const findTool = (inTools: string, onPath: string): string | null => {
  for (let folder = import.meta.dir; folder !== dirname(folder); folder = dirname(folder)) {
    const path = join(folder, ".tools", inTools);
    if (existsSync(path)) return path;
  }
  return Bun.which(onPath);
};

const ffmpegPath = findTool("ffmpeg/bin/ffmpeg", "ffmpeg");

/** yt-dlp and the programs it runs; tests of the real ones skip unless `REAL`. */
export const MEDIA_TOOLS = {
  YTDLP: findTool("yt-dlp/yt-dlp", "yt-dlp"),
  FFMPEG: ffmpegPath,
  QJS: findTool("quickjs/qjs", "qjs"),
  FFPROBE: ffmpegPath === null ? null : join(dirname(ffmpegPath), "ffprobe"),
  REAL: findTool("yt-dlp/yt-dlp", "yt-dlp") !== null && ffmpegPath !== null,
} as const;

/** The files `openPrivateFile` makes, by name; each is deleted at once. */
const privateFiles = (): ReadonlyArray<string> =>
  readdirSync(tmpdir()).filter((name) => /^hoard-[0-9a-f-]{36}$/.test(name));

/**
 * Private files, such as one of cookies, that were left behind. Other test
 * files run at the same time and make their own, there for an instant: only
 * one that is still there a moment later counts.
 */
export const leftPrivateFiles = async (): Promise<ReadonlyArray<string>> => {
  const before = privateFiles();
  await Bun.sleep(50);
  const now = privateFiles();
  return before.filter((name) => now.includes(name));
};

/** One request the fixture received. */
export interface SeenRequest {
  readonly host: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
}

/** Repeatable pseudo-random content, so a wrong or shifted range is noticed. */
export const content = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  let state = 0x2545f491;
  for (let i = 0; i < size; i += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[i] = state & 0xff;
  }
  return bytes;
};

/**
 * A throwaway HTTP server on a loopback port.
 *
 * `/file/<name>` serves `size` bytes. Query: `rate` bytes per second, `cd` a
 * Content-Disposition file name, `norange=1`, `nobrowser=1` to
 * refuse a browser's user agent, `login=name=value` for a cookie
 * that must be present, `busy=2` to answer 429 to the first two requests of the
 * address, `cut=1` to break off halfway, `half=1` to do so once, before any 429.
 * `/redirect?to=` redirects; `/status/<code>` fails.
 */
export const startFixture = async (tls?: { readonly key: Buffer; readonly cert: Buffer }) => {
  const seen: SeenRequest[] = [];
  const refusals = new Map<string, number>();
  const halved = new Set<string>();
  const handle: RequestListener = (req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture");
    seen.push({ host: req.headers.host ?? "", path: url.pathname, headers: req.headers });
    const query = url.searchParams;

    if (url.pathname === "/redirect") {
      res.writeHead(302, { location: query.get("to") ?? "/" }).end();
      return;
    }
    if (url.pathname.startsWith("/status/")) {
      res.writeHead(Number(url.pathname.slice(8))).end();
      return;
    }
    if (query.get("nobrowser") && /mozilla/i.test(req.headers["user-agent"] ?? "")) {
      res.writeHead(403).end();
      return;
    }
    const half = query.has("half") && !halved.has(url.search);
    if (half) halved.add(url.search);
    const refused = refusals.get(url.search) ?? 0;
    if (!half && refused < Number(query.get("busy") ?? 0)) {
      refusals.set(url.search, refused + 1);
      res.writeHead(429, { "retry-after": "1" }).end();
      return;
    }
    const login = query.get("login");
    if (login && !(req.headers.cookie ?? "").split(/;\s*/).includes(login)) {
      res.writeHead(401).end();
      return;
    }

    const data = content(Number(query.get("size") ?? 1000));
    const range = query.get("norange") ? null : /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? "");
    const from = range ? Number(range[1]) : 0;
    const to = range?.[2] ? Number(range[2]) + 1 : data.length;
    const disposition = query.get("cd");
    res.writeHead(range ? 206 : 200, {
      "content-length": to - from,
      ...(range ? { "content-range": `bytes ${from}-${to - 1}/${data.length}` } : {}),
      ...(query.get("norange") ? {} : { "accept-ranges": "bytes" }),
      ...(disposition
        ? {
            "content-disposition": /^[ -~]*$/.test(disposition)
              ? `attachment; filename="${disposition}"`
              : `attachment; filename*=UTF-8''${encodeURIComponent(disposition)}`,
          }
        : {}),
    });

    if (half || query.get("cut")) {
      res.write(data.subarray(from, from + Math.ceil((to - from) / 2)), () => res.destroy());
      return;
    }
    const rate = Number(query.get("rate") ?? 0);
    if (!rate) {
      res.end(data.subarray(from, to));
      return;
    }
    const step = Math.ceil(rate / 20);
    let offset = from;
    const timer = setInterval(() => {
      res.write(data.subarray(offset, Math.min(offset + step, to)));
      offset += step;
      if (offset >= to) {
        clearInterval(timer);
        res.end();
      }
    }, 50);
    res.on("close", () => clearInterval(timer));
  };
  const server = tls ? createTlsServer(tls, handle) : createServer(handle);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No fixture port");

  return {
    port: address.port,
    seen,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
};

/** A port that only counts who connects, to prove that nobody did. */
export const startTrap = async () => {
  let connections = 0;
  const server = createTcpServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No trap port");
  return {
    port: address.port,
    connections: () => connections,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};
