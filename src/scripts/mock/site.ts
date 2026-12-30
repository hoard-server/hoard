import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { GROUPS, KINDS, NAMES, SIGN_IN_PAGE, SIZES } from "./cases.ts";
import { contentOf } from "./content.ts";
import { SUBTITLES } from "./media.ts";
import { indexPage } from "./page.ts";
import { MockTorrent, TORRENT_PATHS } from "./torrent.ts";

/** One request the site received. */
export interface SeenRequest {
  readonly path: string;
  /** Whether it carried the session cookie and this site's own origin as referer. */
  readonly authorised: boolean;
  /** The `Range` header as sent, for example `bytes=1000-`, or `null` for a full request. */
  readonly range: string | null;
}

/** How the site listens. */
export interface MockSiteOptions {
  /** `127.0.0.1` when absent, so only this computer reaches it. */
  readonly host?: string;
  /** The site's port; its other host is on the next one. Both are free ones when absent. */
  readonly port?: number;
  /** A folder that `makeMedia` filled; without it there are no videos. */
  readonly media?: string;
  /** Shares the torrent with this aria2c, its files in this folder; without it nobody does. */
  readonly share?: { readonly aria2c: string; readonly folder: string };
  /** Called after each answer, for a log. */
  readonly onRequest?: (line: string) => void;
}

/** Bytes per second of a slow file, which all its connections share. */
const SLOW = 480 * 1024;
/** Bytes per second of each connection where connections are slow. */
const SLOW_CONNECTION = 200 * 1024;
/** Pauses per second of a slow body. */
const SLICES = 10;
/** Bytes written at once at full speed. */
const CHUNK = 1024 * 1024;

/** How a file is sent. */
interface Sending {
  readonly size: number;
  /** The whole file every time, whatever part is asked for. */
  readonly whole?: true;
  /** Leaves its size out. */
  readonly unsized?: true;
  /** Bytes per second: of the file, or of each connection. Full speed when absent. */
  readonly pace?: { readonly bytes: number; readonly each: boolean };
  /** After this many bytes the connection is cut, or left open in silence. */
  readonly stop?: { readonly after: number; readonly how: "cut" | "silent" };
  readonly headers?: Readonly<Record<string, string>>;
}

/** What answers the requests for one address. */
type Route = (request: IncomingMessage, response: ServerResponse, url: URL) => void | Promise<void>;

const text = (
  response: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void => {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
  response.end(body);
};

const html = (response: ServerResponse, body: string, headers: Record<string, string> = {}): void =>
  text(response, 200, body, { "content-type": "text/html; charset=utf-8", ...headers });

const leadTo = (response: ServerResponse, location: string, status = 302): void =>
  text(response, status, "", { location });

/**
 * The origin on the other of two ports, seen from `url`, as browsers write it.
 * On this computer it has another host name too; a network address has only
 * the other port.
 */
export const otherOriginOf = (url: URL, [first, second]: readonly [number, number]): string => {
  const twins: Readonly<Record<string, string>> = {
    "127.0.0.1": "localhost",
    localhost: "127.0.0.1",
  };
  // An address leaves the usual port out.
  const port = Number(url.port || 80) === first ? second : first;
  return new URL(`http://${twins[url.hostname] ?? url.hostname}:${port}`).origin;
};

/** A page that loads what a player would, then says so with `data-loaded`. */
const playerPage = (title: string, other: string, files: ReadonlyArray<string>): string =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body><h1>${title}</h1><script type="module">
  for (const file of ${JSON.stringify(files)}) await fetch(${JSON.stringify(other)} + file);
  document.body.dataset.loaded = "";
  </script></body></html>`;

/**
 * A site with every kind of download that `cases.ts` lists. It has two origins,
 * so a page's player can be on another host, as it often is.
 *
 * For development only: nothing in the server, the pages or the extension
 * imports it. It is `node:http` on purpose: `Bun.serve` drops `Content-Length`
 * from a slow stream, and without it nobody can tell how far along it is.
 */
export class MockSite {
  /** Value of the session cookie. Must never reach Hoard's log or database. */
  readonly cookieValue = `s3cr3t-${crypto.randomUUID()}`;
  /** Every request, in order. */
  readonly seen: SeenRequest[] = [];
  private readonly servers: ReadonlyArray<Server>;
  private ports: readonly [number, number] = [0, 0];
  /** Requests so far, by address, for cases that count them. */
  private readonly counts = new Map<string, number>();
  /** Answers being sent now, by address. */
  private readonly sending = new Map<string, number>();
  private readonly torrent = new MockTorrent();
  private readonly routes: ReadonlyMap<string, Route>;

  constructor(private readonly options: MockSiteOptions = {}) {
    this.routes = this.makeRoutes();
    this.servers = [0, 1].map(() =>
      createServer((request, response) => {
        this.answer(request, response).catch((error: unknown) => {
          console.error(error);
          response.destroy();
        });
      }),
    );
  }

  /** Listens, and returns the site's address on this computer. */
  async start(): Promise<string> {
    const { host = "127.0.0.1", port = 0 } = this.options;
    const ports: number[] = [];
    for (const [index, server] of this.servers.entries()) {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port === 0 ? 0 : port + index, host, resolve);
      });
      ports.push((server.address() as AddressInfo).port);
    }
    this.ports = [ports[0] ?? 0, ports[1] ?? 0];
    // One that listens at a single address is not at 127.0.0.1 too.
    const own = ["0.0.0.0", "::"].includes(host) ? "127.0.0.1" : host;
    const origin = `http://${own}:${this.ports[0]}`;
    const { share } = this.options;
    if (share) {
      await this.torrent.share(share.aria2c, share.folder, origin, host !== "127.0.0.1");
    }
    return origin;
  }

  /** Stops the client that shares the torrent; its tracker goes on. */
  stopSharing(): Promise<void> {
    return this.torrent.close();
  }

  /** Stops listening and drops open connections. */
  async close(): Promise<void> {
    await this.torrent.close();
    await Promise.all(
      this.servers.map((server) => {
        server.closeAllConnections();
        return new Promise<void>((resolve) => server.close(() => resolve()));
      }),
    );
  }

  /** The site's other origin, seen from `url`. */
  private otherOrigin(url: URL): string {
    return otherOriginOf(url, this.ports);
  }

  /** How many requests there were for `key` before this one. */
  private countOf(key: string): number {
    const before = this.counts.get(key) ?? 0;
    this.counts.set(key, before + 1);
    return before;
  }

  /** Whether a request carries the session cookie and this site's origin as referer. */
  private isAuthorised({ headers }: IncomingMessage, origin: string): boolean {
    const session = (headers.cookie ?? "")
      .split(";")
      .some((pair) => pair.trim() === `session=${this.cookieValue}`);
    // The extension sends the origin of the page only (no path), with a trailing slash.
    return session && headers.referer === `${origin}/`;
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = URL.parse(`http://${request.headers.host ?? "mock"}${request.url ?? "/"}`);
    if (url === null) return text(response, 400, "bad address");
    const range = request.headers.range ?? null;
    this.seen.push({
      path: url.pathname,
      authorised: this.isAuthorised(request, url.origin),
      range,
    });
    response.once("close", () =>
      this.options.onRequest?.(
        `${response.statusCode} ${request.method} ${url.pathname}${range === null ? "" : ` ${range}`}`,
      ),
    );
    const route = this.routes.get(url.pathname);
    if (route === undefined) return text(response, 404, "no such file");
    await route(request, response, url);
  }

  /** Sends generated content as a file, whole or the part that was asked for. */
  private async send(
    request: IncomingMessage,
    response: ServerResponse,
    { size, whole, unsized, pace, stop, headers }: Sending,
  ): Promise<void> {
    const asked = whole ? null : /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
    const [, first = "", last = ""] = asked ?? [];
    let at = first === "" ? (last === "" ? 0 : Math.max(0, size - Number(last))) : Number(first);
    const end = first === "" || last === "" ? size : Math.min(size, Number(last) + 1);
    if (asked && at >= end) {
      return text(response, 416, "no such part", { "content-range": `bytes */${size}` });
    }
    response.writeHead(asked ? 206 : 200, {
      "content-type": "application/octet-stream",
      ...(whole ? {} : { "accept-ranges": "bytes" }),
      ...(unsized ? {} : { "content-length": String(end - at) }),
      ...(asked ? { "content-range": `bytes ${at}-${end - 1}/${size}` } : {}),
      ...headers,
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    const key = request.url ?? "";
    this.sending.set(key, (this.sending.get(key) ?? 0) + 1);
    try {
      const stopAt = stop === undefined ? Infinity : at + stop.after;
      while (at < end && !response.destroyed) {
        if (pace !== undefined) {
          // However many parts are asked for, a shared speed stays the same.
          const sharers = pace.each ? 1 : (this.sending.get(key) ?? 1);
          await Bun.sleep((1000 / SLICES) * sharers);
        }
        const slice = pace === undefined ? CHUNK : Math.ceil(pace.bytes / SLICES);
        const next = Math.min(at + slice, end, stopAt);
        if (!response.write(contentOf(at, next)) && !response.destroyed) {
          await new Promise<void>((resolve) => {
            const go = () => {
              response.off("drain", go);
              response.off("close", go);
              resolve();
            };
            response.on("drain", go);
            response.on("close", go);
          });
        }
        at = next;
        if (at === stopAt && at < end) {
          if (stop?.how === "cut") response.destroy();
          return;
        }
      }
      response.end();
    } finally {
      this.sending.set(key, (this.sending.get(key) ?? 1) - 1);
    }
  }

  /** Sends one of the videos' files. The browser's player asks for parts of them. */
  private async sendMedia(
    request: IncomingMessage,
    response: ServerResponse,
    name: string,
    headers: Record<string, string> = {},
  ): Promise<void> {
    const file = Bun.file(join(this.options.media ?? "", name));
    const bytes = await file.bytes();
    const asked = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
    const from = Number(asked?.[1] ?? 0);
    const to = asked?.[2] ? Math.min(bytes.length, Number(asked[2]) + 1) : bytes.length;
    if (from >= to) {
      return text(response, 416, "no such part", { "content-range": `bytes */${bytes.length}` });
    }
    response.writeHead(asked ? 206 : 200, {
      "accept-ranges": "bytes",
      "content-length": String(to - from),
      "content-type": file.type,
      ...(asked ? { "content-range": `bytes ${from}-${to - 1}/${bytes.length}` } : {}),
      ...headers,
    });
    response.end(bytes.subarray(from, to));
  }

  private makeRoutes(): ReadonlyMap<string, Route> {
    /** A file that is always sent the same way. */
    const file =
      (sending: Sending): Route =>
      (request, response) =>
        this.send(request, response, sending);
    const small = file({ size: SIZES.small });
    const slow = { size: SIZES.file, pace: { bytes: SLOW, each: false } } as const;
    /** `route`, once `status` was answered to the first `times` requests of an address. */
    const after =
      (times: number, status: number, headers: Record<string, string>, route: Route): Route =>
      (request, response, url) =>
        this.countOf(url.href) < times
          ? text(response, status, "not yet", headers)
          : route(request, response, url);

    return new Map<string, Route>([
      [
        "/",
        (_, response, url) =>
          html(
            response,
            indexPage({
              media: this.options.media !== undefined,
              shared: this.options.share !== undefined,
              magnet: this.torrent.magnet(url.origin),
            }),
          ),
      ],
      [
        "/inter.woff2",
        async (_, response) => {
          const font = Bun.file(
            Bun.resolveSync(
              "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
              import.meta.dir,
            ),
          );
          response.writeHead(200, { "content-type": "font/woff2" });
          response.end(await font.bytes());
        },
      ],

      ["/files/small.bin", small],
      ["/files/empty.bin", file({ size: 0 })],
      ["/files/fast.bin", file({ size: SIZES.fast })],
      ["/files/huge.bin", file({ size: SIZES.huge })],
      ["/files/slow.bin", file(slow)],
      [
        "/files/slow-connections.bin",
        file({ size: SIZES.file, pace: { bytes: SLOW_CONNECTION, each: true } }),
      ],
      [
        "/files/unknown-size.bin",
        file({
          size: SIZES.short,
          whole: true,
          unsized: true,
          pace: { bytes: 1024 * 1024, each: true },
        }),
      ],
      ["/files/no-resume.bin", file({ ...slow, whole: true })],
      [
        "/files/one-connection.bin",
        (request, response) =>
          (this.sending.get(request.url ?? "") ?? 0) > 0
            ? text(response, 503, "one connection only")
            : this.send(request, response, {
                size: SIZES.short,
                pace: { bytes: 2 * 1024 * 1024, each: true },
              }),
      ],
      ...(GROUPS.find(({ title }) => title === "Queue")?.cases ?? []).map(
        ({ path }): [string, Route] => [path, file(slow)],
      ),
      ...NAMES.map(({ header }, index): [string, Route] => [
        `/names/${index + 1}`,
        file({ size: SIZES.small, headers: { "content-disposition": header } }),
      ]),
      ...KINDS.map(([name]): [string, Route] => [`/kinds/${name}`, small]),

      [
        "/library",
        (_, response) =>
          html(
            response,
            '<!doctype html><html lang="en"><title>Library</title><p>You are signed in.</p><a href="/files/report.bin" referrerpolicy="origin">report</a></html>',
            { "set-cookie": `session=${this.cookieValue}; Path=/; HttpOnly` },
          ),
      ],
      [
        "/files/report.bin",
        (request, response, url) =>
          this.isAuthorised(request, url.origin)
            ? this.send(request, response, slow)
            : text(response, 403, "login required"),
      ],
      [
        "/access/password/file.bin",
        (request, response) =>
          request.headers.authorization === `Basic ${btoa("mock:mock")}`
            ? this.send(request, response, { size: SIZES.small })
            : text(response, 401, "login required", {
                "www-authenticate": 'Basic realm="Mock site"',
              }),
      ],
      [
        "/access/no-browser/no-browser.bin",
        (request, response) =>
          /mozilla/i.test(request.headers["user-agent"] ?? "")
            ? text(response, 403, "no browsers")
            : this.send(request, response, { size: SIZES.small }),
      ],
      ["/access/redirect/3", (_, response) => leadTo(response, "/access/redirect/2")],
      ["/access/redirect/2", (_, response) => leadTo(response, "/access/redirect/1", 307)],
      [
        "/access/redirect/1",
        (_, response, url) => leadTo(response, `${this.otherOrigin(url)}/access/redirected.bin`),
      ],
      ["/access/redirected.bin", small],
      ["/access/redirect/loop", (_, response) => leadTo(response, "/access/redirect/loop")],
      [
        "/access/redirect/private",
        (_, response) => leadTo(response, "http://10.255.255.1/private.bin"),
      ],
      [
        "/access/expires/expires.bin",
        (request, response, url) =>
          Date.now() < Number(url.searchParams.get("until"))
            ? this.send(request, response, slow)
            : text(response, 403, "this link has expired"),
      ],
      [
        "/access/once/once.bin",
        (request, response, url) =>
          this.countOf(url.href) === 0
            ? this.send(request, response, { size: SIZES.small })
            : text(response, 403, "this link was used"),
      ],
      [
        "/access/form",
        (request, response) =>
          request.method === "POST"
            ? this.send(request, response, {
                size: SIZES.small,
                headers: { "content-disposition": 'attachment; filename="from-a-form.bin"' },
              })
            : text(response, 405, "send the form", { allow: "POST" }),
      ],
      ["/access/form-link", (_, response) => leadTo(response, "/access/from-a-form-link.bin", 303)],
      ["/access/from-a-form-link.bin", small],

      [
        TORRENT_PATHS.file,
        (_, response, url) => {
          response.writeHead(200, { "content-type": "application/x-bittorrent" });
          response.end(this.torrent.file(url.origin));
        },
      ],
      [
        TORRENT_PATHS.tracker,
        (request, response, url) => {
          response.end(this.torrent.announce(url, request.socket));
        },
      ],

      ["/trouble/500/file.bin", (_, response) => text(response, 500, "broken")],
      ["/trouble/503/file.bin", (_, response) => text(response, 503, "busy")],
      ["/trouble/busy/busy.bin", after(2, 503, {}, small)],
      ["/trouble/429/limited.bin", after(2, 429, { "retry-after": "3" }, small)],
      [
        "/trouble/drops/drops.bin",
        file({ size: SIZES.short, stop: { after: 700 * 1024, how: "cut" } }),
      ],
      [
        "/trouble/cut-short/cut-short.bin",
        file({ size: SIZES.short, whole: true, stop: { after: SIZES.short / 2, how: "cut" } }),
      ],
      [
        "/trouble/stalls/stalls.bin",
        file({ size: SIZES.short, stop: { after: 1024 * 1024, how: "silent" } }),
      ],
      ["/trouble/web-page/film.zip", (_, response) => html(response, SIGN_IN_PAGE)],
      ...(this.options.media === undefined ? [] : this.mediaRoutes()),
    ]);
  }

  /** The pages with videos, and what their players load. */
  private mediaRoutes(): ReadonlyArray<[string, Route]> {
    const media =
      (name: string): Route =>
      (request, response) =>
        this.sendMedia(request, response, name);
    /** Only for the site's own player on the other origin, as a stream's host often insists. */
    const forPlayer =
      (name: string): Route =>
      (request, response, url) => {
        const player = this.otherOrigin(url);
        if (request.headers.origin !== player) return text(response, 403, "not this player");
        const cors = { "access-control-allow-origin": player };
        return name.endsWith(".vtt")
          ? text(response, 200, SUBTITLES, { ...cors, "content-type": "text/vtt" })
          : this.sendMedia(request, response, name, cors);
      };
    const stream = (folder: string, files: ReadonlyArray<string>): Array<[string, Route]> =>
      files.map((name) => [`/${folder}/${name}`, forPlayer(name)]);
    const made = [...new Bun.Glob("*").scanSync(this.options.media ?? "")];

    return [
      [
        "/watch/page.html",
        (_, response) =>
          html(
            response,
            '<!doctype html><html lang="en"><head><title>Mock concert</title></head><body><video src="/watch/clip.mp4" controls></video></body></html>',
          ),
      ],
      ["/watch/clip.mp4", media("clip.mp4")],
      [
        "/stream/page.html",
        (_, response, url) =>
          html(
            response,
            playerPage("Mock film", `${this.otherOrigin(url)}/stream/`, [
              "master.m3u8",
              "quality.m3u8",
              "en.vtt",
            ]),
          ),
      ],
      ...stream("stream", [...made.filter((name) => /\.(?:m3u8|ts)$/.test(name)), "en.vtt"]),
      [
        "/dash/page.html",
        (_, response, url) =>
          html(
            response,
            playerPage("Mock series", `${this.otherOrigin(url)}/dash/`, ["film.mpd", "en.vtt"]),
          ),
      ],
      ...stream("dash", [...made.filter((name) => /\.(?:mpd|m4s)$/.test(name)), "en.vtt"]),
      // A player two frames deep, which plays a file that is only had with its token.
      [
        "/player/page.html",
        (_, response, url) =>
          html(
            response,
            `<!doctype html><html lang="en"><head><title>Mock show | ${url.hostname}</title></head><body><iframe width="640" height="420" src="${this.otherOrigin(url)}/player/outer.html"></iframe></body></html>`,
          ),
      ],
      [
        "/player/outer.html",
        (_, response) =>
          html(
            response,
            '<!doctype html><iframe width="600" height="380" src="inner.html"></iframe>',
          ),
      ],
      [
        "/player/inner.html",
        (_, response) =>
          html(
            response,
            `<!doctype html><body><video src="film.mp4?verify=1" controls></video><script type="module">
            await fetch("ENG.srt");
            const video = document.querySelector("video");
            if (video.readyState < 1) {
              await new Promise((done) => video.addEventListener("loadedmetadata", done));
            }
            document.body.dataset.loaded = "";
            </script></body>`,
          ),
      ],
      [
        "/player/ENG.srt",
        (_, response) =>
          text(response, 200, SUBTITLES, { "content-type": "application/octet-stream" }),
      ],
      [
        "/player/film.mp4",
        (request, response, url) =>
          url.searchParams.get("verify") === "1"
            ? this.sendMedia(request, response, "film.mp4")
            : text(response, 403, "no token"),
      ],
    ];
  }
}
