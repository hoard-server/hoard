/**
 * The one aria2 that all torrents share, and talking to it. Links have a
 * process each, for their cookies; torrents share one, as they share a port,
 * the DHT and an overall upload limit. It starts with the first torrent.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { Schema } from "effect";

import { childEnvironment } from "../engines/aria2.ts";
import type { GuardProxy, ProxySession } from "../engines/guardProxy.ts";
import { TORRENT_LIMITS } from "../../domain/Torrent.ts";
import type { TorrentLimits } from "../ports/Uploads.ts";
import type { TorrentPort } from "../../domain/TorrentPort.ts";
import { type ClosePort, listensOn, openPort } from "./peerPort.ts";

/** Settings of the shared aria2. */
export interface TorrentClientOptions {
  readonly aria2cPath: string;
  /** The port peers connect to, TCP and UDP. */
  readonly port: number;
  /** Where aria2 keeps the peers it knows for the DHT; `null` to do without the DHT. */
  readonly dhtFile: string | null;
  /** Seconds between questions to a tracker, for tests; aria2 follows the tracker when left out. */
  readonly trackerIntervalSeconds?: number;
  /** How long it may take to answer, for tests. */
  readonly callTimeoutMillis?: number;
}

/** What aria2 answers can be read as. */
type Json =
  string | number | boolean | null | ReadonlyArray<Json> | { readonly [key: string]: Json };

/** An option of a download: a text, or many for an option given many times. */
export type DownloadOptions = Readonly<Record<string, string | ReadonlyArray<string>>>;

/** aria2 refused a request. */
export class Aria2Refused extends Error {
  override readonly name = "Aria2Refused";
}

/** The process is gone, or does not answer: what it was doing must be asked anew. */
export class Aria2Lost extends Error {
  override readonly name = "Aria2Lost";
}

/** How long it may take to answer its first request. */
const START_TIMEOUT_MS = 10_000;

const CALL_TIMEOUT_MS = 15_000;

/** How long it gets to save its state before it is killed. */
const STOP_TIMEOUT_MS = 10_000;

/** How long after accepting a torrent aria2 may take to open the peers' port. */
const LISTEN_TIMEOUT_MS = 2000;

const Answer = Schema.Struct({
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.Finite, message: Schema.String })),
});
const readAnswer = Schema.decodeUnknownSync(Schema.fromJsonString(Answer));

/** A port of this machine that is free right now. */
const freePort = (): number => {
  const probe = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => {} } });
  const { port } = probe;
  probe.stop(true);
  return port;
};

interface Running {
  readonly child: Bun.Subprocess<"ignore" | Uint8Array, "ignore", "ignore">;
  readonly port: number;
  readonly secret: string;
  readonly session: ProxySession;
}

/** Talks to the shared aria2; every call starts it when it is not running. */
export interface TorrentClient {
  /**
   * Calls `aria2.<method>`.
   *
   * @throws {@link Aria2Refused} or {@link Aria2Lost}.
   */
  call(method: string, ...parameters: ReadonlyArray<Json>): Promise<Json>;
  /** aria2's number of the download each job runs now, by the job's id. */
  readonly runs: Map<string, string>;
  /** The options that send a download's trackers and web addresses through the guard proxy. */
  proxied(): Promise<DownloadOptions>;
  /**
   * Runs `use` with what the peers' port is. While it is `free` it is held
   * open meanwhile, and what else is asked of aria2 waits: aria2 tries to open
   * it only as a torrent starts, and would go on without it.
   */
  withPort<A>(use: (state: TorrentPort["state"]) => Promise<A>): Promise<A>;
  /** Sets the bounds of all torrents, now and for every process started later. */
  limit(limits: TorrentLimits): Promise<void>;
  close(): Promise<void>;
}

/** Makes the client; no process runs before the first call. */
export const makeTorrentClient = (
  options: TorrentClientOptions,
  proxy: GuardProxy,
): TorrentClient => {
  let running: Promise<Running> | null = null;
  let closed = false;
  let limits: TorrentLimits = { uploadSpeedLimit: null, mostPeers: 55 };
  const limitOptions = () => ({
    "max-overall-upload-limit": `${limits.uploadSpeedLimit ?? 0}`,
    "bt-max-peers": `${limits.mostPeers}`,
  });
  /** When aria2 last accepted a torrent, which it opens the port for a moment later. */
  let acceptedAt = Number.NEGATIVE_INFINITY;
  /** Settles once nobody holds the port through `withPort`. */
  let held: Promise<unknown> = Promise.resolve();
  /** What is being asked of aria2, which may start a torrent. */
  const asking = new Set<Promise<unknown>>();

  /** Asks once nobody holds the port. Who wants to hold it waits until this is done. */
  const unheld = async <A>(asks: () => Promise<A>): Promise<A> => {
    let seen: Promise<unknown>;
    do {
      seen = held;
      await seen;
    } while (seen !== held);
    const answer = asks();
    asking.add(answer);
    try {
      return await answer;
    } finally {
      asking.delete(answer);
    }
  };

  const ask = async (
    { port, secret, child }: Running,
    method: string,
    parameters: ReadonlyArray<Json>,
  ): Promise<Json> => {
    let body: string;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/jsonrpc`, {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "hoard",
          method: `aria2.${method}`,
          params: [`token:${secret}`, ...parameters],
        }),
        signal: AbortSignal.timeout(options.callTimeoutMillis ?? CALL_TIMEOUT_MS),
      });
      body = await response.text();
    } catch (error) {
      // It hangs, and would for everybody who asks next: the next call starts another.
      if (error instanceof Error && error.name === "TimeoutError") {
        child.kill("SIGKILL");
        await child.exited;
        throw new Aria2Lost("aria2 did not answer");
      }
      throw new Aria2Lost(child.exitCode === null ? "aria2 does not answer" : "aria2 has stopped");
    }
    const { error, result } = readAnswer(body);
    if (error !== undefined) throw new Aria2Refused(error.message);
    return result ?? null;
  };

  const start = async (): Promise<Running> => {
    if (options.dhtFile !== null) mkdirSync(dirname(options.dhtFile), { recursive: true });
    const port = freePort();
    const secret = crypto.randomUUID();
    const child = Bun.spawn(
      [
        options.aria2cPath,
        // The secret comes on standard input: a command line can be read by every user.
        "--conf-path=/dev/stdin",
        "--no-netrc=true",
        "--enable-rpc=true",
        "--rpc-listen-all=false",
        `--rpc-listen-port=${port}`,
        // A torrent comes in one request, as base64.
        `--rpc-max-request-size=${TORRENT_LIMITS.metainfoBytes * 2}`,
        "--rpc-save-upload-metadata=false",
        `--stop-with-process=${process.pid}`,
        `--listen-port=${options.port}`,
        `--dht-listen-port=${options.port}`,
        `--enable-dht=${options.dhtFile !== null}`,
        ...(options.dhtFile === null ? [] : [`--dht-file-path=${options.dhtFile}`]),
        // It would look for peers in the home network.
        "--bt-enable-lpd=false",
        // Hoard decides what runs; this only must not be in its way.
        "--max-concurrent-downloads=10000",
        ...Object.entries(limitOptions()).map(([name, value]) => `--${name}=${value}`),
        "--file-allocation=none",
        "--auto-save-interval=5",
        "--follow-torrent=false",
        "--follow-metalink=false",
        ...(options.trackerIntervalSeconds === undefined
          ? []
          : [`--bt-tracker-interval=${options.trackerIntervalSeconds}`]),
      ],
      {
        stdio: [new TextEncoder().encode(`rpc-secret=${secret}\n`), "ignore", "ignore"],
        env: childEnvironment(),
        // A terminal's Ctrl+C must reach the server only, which then stops aria2.
        detached: true,
      },
    );
    const session = proxy.open(() => {});
    const started: Running = { child, port, secret, session };
    const until = Date.now() + START_TIMEOUT_MS;
    while (child.exitCode === null && child.signalCode === null && Date.now() < until) {
      try {
        await ask(started, "getVersion", []);
        void child.exited.then(() => {
          session.close();
          running = null;
        });
        return started;
      } catch {
        await Bun.sleep(50);
      }
    }
    child.kill("SIGKILL");
    session.close();
    throw new Aria2Lost("aria2 could not be started for torrents");
  };

  const ensure = async (): Promise<Running> => {
    if (closed) throw new Aria2Lost("Hoard is stopping");
    running ??= start().catch((error: Error) => {
      running = null;
      if (error instanceof Aria2Lost) throw error;
      // Such as a program that is not there.
      throw new Aria2Lost("aria2 could not be started for torrents");
    });
    return running;
  };

  const listens = async (): Promise<boolean> => {
    const now = await running?.catch(() => null);
    return now != null && listensOn(now.child.pid, options.port);
  };

  /** What the port is; while it is free, it comes with what lets go of it. */
  const lookAtPort = async (): Promise<{
    readonly state: TorrentPort["state"];
    readonly close: ClosePort | null;
  }> => {
    await Promise.allSettled(asking);
    while (!(await listens())) {
      if (running === null || Date.now() - acceptedAt > LISTEN_TIMEOUT_MS) {
        const close = await openPort(options.port);
        return { state: close === null ? "taken" : "free", close };
      }
      await Bun.sleep(50);
    }
    return { state: "open", close: null };
  };

  return {
    runs: new Map(),
    call: (method, ...parameters) =>
      unheld(async () => {
        const answer = await ask(await ensure(), method, parameters);
        if (method.startsWith("add")) acceptedAt = Date.now();
        return answer;
      }),
    proxied: async () => {
      const { session } = await unheld(ensure);
      return {
        "all-proxy": session.url,
        "all-proxy-user": session.user,
        "all-proxy-passwd": session.password,
        "proxy-method": "tunnel",
      };
    },
    withPort: (use) => {
      const looked = held.then(lookAtPort);
      const turn = looked.then(async ({ state, close }) => {
        try {
          return await use(state);
        } finally {
          close?.();
        }
      });
      // Only a port held open is in the way of a torrent.
      held = looked
        .then(({ close }) => (close === null ? undefined : turn))
        .then(
          () => {},
          () => {},
        );
      return turn;
    },
    limit: async (next) => {
      limits = next;
      // One that is starting may have read the old ones.
      const now = await running?.catch(() => null);
      if (now) await ask(now, "changeGlobalOption", [limitOptions()]);
    },
    close: async () => {
      closed = true;
      const last = await running?.catch(() => null);
      if (!last) return;
      const { child } = last;
      child.kill("SIGTERM");
      const forced = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
      await child.exited;
      clearTimeout(forced);
    },
  };
};
