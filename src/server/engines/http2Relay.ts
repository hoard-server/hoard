/**
 * Lets yt-dlp fetch from sites that refuse HTTP/1.1, the only version it
 * speaks. It is given `https://host/path` as `http://host:443/path`, an address
 * no site has: the guard proxy sees it in plain text, and asks the site for it
 * over TLS and HTTP/2.
 */
import { connect as openHttp2, type ClientHttp2Session } from "node:http2";
import { isIP, type Socket } from "node:net";
import { pipeline } from "node:stream";
import { connect as openTls } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/** Largest playlist that is read whole to change its addresses. */
const MAX_PLAYLIST_BYTES = 16 * 1024 * 1024;

/** Time allowed for a site to answer, or to go on with its answer. */
const IDLE_MS = 30_000;

/** Headers about one HTTP/1.1 connection, which HTTP/2 does not have; and compression, which would hide a playlist. */
const NOT_SENT =
  /^(connection|keep-alive|proxy-.*|host|te|trailer|transfer-encoding|upgrade|accept-encoding|content-length)$/;

/** An https address in the form that asks for the relay; `null` for one the relay can't take. */
export const relayedAddress = (address: string): string | null => {
  const url = URL.parse(address);
  if (url?.protocol !== "https:" || url.port !== "") return null;
  return address.replace(/^https:\/\/([^/?#]*?)(?::443)?(?=[/?#]|$)/i, "http://$1:443");
};

/**
 * An absolute address of a relayed answer, asking for the relay where it can.
 * One without a scheme has its page's, which was https: next to the relay's
 * own `http:` address it would be read as http.
 */
const relayedReference = (address: string): string => {
  const absolute = address.startsWith("//") ? `https:${address}` : address;
  return relayedAddress(absolute) ?? absolute;
};

/** Text with every relayed address in it as it was. */
export const withoutRelay = (text: string): string =>
  text.replace(/http:\/\/([^\s/"':?#]+):443(?=[/?#"])/g, "https://$1");

/** An HLS playlist whose https addresses, of pieces, keys and other playlists, ask for the relay. */
export const relayedPlaylist = (text: string): string =>
  text.replace(
    /(^[ \t]*|URI=")((?:https:)?\/\/[^\s"]+)/gim,
    (_whole, before: string, address: string) => before + relayedReference(address),
  );

/** The same for a DASH manifest: its base addresses and those in its attributes, but no names that look like one. */
export const relayedManifest = (text: string): string =>
  text.replace(
    /(<BaseURL\b[^>]*>\s*|\s(?:initialization|media|index|sourceURL)\s*=\s*["'])((?:https:)?\/\/[^\s"'<]+)/g,
    (_whole, before: string, address: string) => before + relayedReference(address),
  );

/**
 * Whether a lookup or download that failed with `reason` is worth another try
 * over HTTP/2: the site refused the very first request, and no site-specific
 * part of yt-dlp is involved, which would not know the relay's addresses.
 */
export const mayWantHttp2 = (address: string, reason: string | null): boolean =>
  relayedAddress(address) !== null && /^\[generic\] .*HTTP Error 403\b/.test(reason ?? "");

/** A request for the relay, as yt-dlp sent it. */
export interface RelayRequest {
  readonly method: string;
  readonly hostname: string;
  /** With the query string. */
  readonly path: string;
  /** Header lines, `Name: value`. */
  readonly headers: ReadonlyArray<string>;
}

/** Speaks TLS and HTTP/2 over `socket`; `null` when the site has no HTTP/2 or its certificate is not valid for it. */
export const http2Over = (
  socket: Socket,
  hostname: string,
  ca?: string,
): Promise<ClientHttp2Session | null> =>
  new Promise((resolve) => {
    const secure = openTls({
      socket,
      ALPNProtocols: ["h2"],
      ...(isIP(hostname) === 0 ? { servername: hostname } : { host: hostname }),
      ...(ca === undefined ? {} : { ca }),
    });
    const fail = () => {
      clearTimeout(late);
      socket.destroy();
      resolve(null);
    };
    const late = setTimeout(fail, IDLE_MS);
    secure.once("error", fail);
    secure.once("close", fail);
    secure.once("secureConnect", () => {
      if (secure.alpnProtocol !== "h2") return fail();
      clearTimeout(late);
      const session = openHttp2(`https://${hostname}`, { createConnection: () => secure });
      // Each request learns of it from its own stream.
      session.on("error", () => {});
      resolve(session);
    });
  });

/** Waits until `client` takes more, or is gone. */
const drained = (client: Socket): Promise<void> =>
  new Promise((resolve) => {
    const go = () => {
      client.off("drain", go);
      client.off("close", go);
      resolve();
    };
    client.on("drain", go);
    client.on("close", go);
  });

/** What undoes each compression a site may use without being asked. */
const DECODERS = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress };

const isDecodable = (encoding: string): encoding is keyof typeof DECODERS =>
  Object.hasOwn(DECODERS, encoding);

/** The answer's head as HTTP/1.1, for a connection that closes after it. */
const answerHead = (
  headers: Readonly<Record<string, unknown>>,
  playlistBytes: number | null,
  /** Whether the body is passed on without the compression it came with. */
  decoded: boolean,
): string => {
  const lines = [`HTTP/1.1 ${Number(headers[":status"])} Relayed`];
  for (const [name, value] of Object.entries(headers)) {
    if (name.startsWith(":") || value === undefined || value === null) continue;
    if ((decoded || playlistBytes !== null) && name === "content-length") continue;
    if (decoded && name === "content-encoding") continue;
    for (const one of Array.isArray(value) ? value : [value]) {
      const text = String(one);
      // A redirect stays with the relay.
      lines.push(`${name}: ${name === "location" ? relayedReference(text) : text}`);
    }
  }
  if (playlistBytes !== null) lines.push(`content-length: ${playlistBytes}`);
  return [...lines, "connection: close", "", ""].join("\r\n");
};

/** Asks the site over HTTP/2 and passes its answer to `client`, whose connection then closes. */
export const relayOne = async (
  session: ClientHttp2Session,
  client: Socket,
  { method, hostname, path, headers }: RelayRequest,
): Promise<void> => {
  const sent: Record<string, string> = {};
  for (const line of headers) {
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).trim().toLowerCase();
    if (colon > 0 && !NOT_SENT.test(name)) sent[name] = line.slice(colon + 1).trim();
  }
  const stream = session.request({
    ...sent,
    ":method": method,
    ":scheme": "https",
    ":authority": hostname,
    ":path": path,
  });
  stream.setTimeout(IDLE_MS, () => stream.destroy(new Error("The site stopped answering")));
  const gone = () => stream.destroy();
  client.once("close", gone);
  try {
    const answered = new Promise<Readonly<Record<string, unknown>>>((resolve, reject) => {
      stream.once("response", resolve);
      stream.once("error", reject);
      stream.once("close", () => reject(new Error("The site closed the request")));
    });
    stream.end();
    const answer = await answered;

    // A compressed playlist could not be told from another file, nor changed.
    const encoding = String(answer["content-encoding"] ?? "")
      .trim()
      .toLowerCase();
    const decoder =
      method !== "HEAD" && answer[":status"] === 200 && isDecodable(encoding)
        ? DECODERS[encoding]()
        : null;
    // Its failure reaches the loop below through the decoder.
    const content = decoder === null ? stream : pipeline(stream, decoder, () => {});

    // Held back until it shows whether it is a playlist, then as a whole if it is one.
    let held: Buffer | null = Buffer.alloc(0);
    const isDash = /dash\+xml/i.test(String(answer["content-type"])) || /\.mpd(?:\?|$)/i.test(path);
    const isPlaylist = (bytes: Buffer) => isDash || bytes.toString("latin1", 0, 7) === "#EXTM3U";
    for await (const chunk of content as AsyncIterable<Buffer>) {
      if (held !== null) {
        held = Buffer.concat([held, chunk]);
        if (held.length < 7 && !isDash) continue;
        if (isPlaylist(held)) {
          if (held.length > MAX_PLAYLIST_BYTES) throw new Error("The playlist is too large");
          continue;
        }
        client.write(answerHead(answer, null, decoder !== null), "latin1");
      }
      const bytes: Buffer = held ?? chunk;
      held = null;
      // Backpressure: the site waits while yt-dlp is slow to read.
      if (!client.write(bytes)) await drained(client);
      if (client.destroyed) return;
    }
    if (held !== null) {
      const body = isPlaylist(held)
        ? Buffer.from((isDash ? relayedManifest : relayedPlaylist)(held.toString("utf8")))
        : null;
      client.write(answerHead(answer, body?.length ?? null, decoder !== null), "latin1");
      client.write(body ?? held);
    }
    client.end();
  } finally {
    client.off("close", gone);
  }
};
