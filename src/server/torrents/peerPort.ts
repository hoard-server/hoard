/** Whether peers can connect: on this computer, and from the internet. */
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { request as requestPlain } from "node:http";
import { request as requestSecure } from "node:https";

import { Effect, Schema } from "effect";

import { PortCheck, PortCheckFailed } from "../../domain/TorrentPort.ts";
import type { PeerPort } from "../ports/PeerPort.ts";
import type { TorrentClient } from "./aria2Rpc.ts";

/** Lets go of a port that was opened. */
export type ClosePort = () => void;

/** Opens the port as aria2 does, TCP and UDP; `null` when that is not possible. */
export const openPort = async (port: number): Promise<ClosePort | null> => {
  const hostname = "0.0.0.0";
  let tcp: Bun.TCPSocketListener | undefined;
  try {
    tcp = Bun.listen({
      hostname,
      port,
      // Who connects learns that it is open, which is all there is to learn.
      socket: { open: (socket) => void socket.end(), data: () => {} },
    });
    const udp = await Bun.udpSocket({ hostname, port });
    return () => {
      tcp?.stop(true);
      udp.close();
    };
  } catch {
    tcp?.stop(true);
    return null;
  }
};

/** The state of a socket that waits for connections, in `/proc/<pid>/net/tcp`. */
const LISTENING = "0A";

/** Whether the process waits for connections on the port, as Linux tells it. */
export const listensByProc = (pid: number, port: number): boolean => {
  try {
    const sockets = new Set(
      readFileSync(`/proc/${pid}/net/tcp`, "utf8")
        .split("\n")
        .flatMap((line) => {
          const [, local, , state, , , , , , inode] = line.trim().split(/\s+/);
          const listens = state === LISTENING && parseInt(local?.split(":")[1] ?? "", 16) === port;
          return listens ? [`socket:[${inode}]`] : [];
        }),
    );
    if (sockets.size === 0) return false;
    return readdirSync(`/proc/${pid}/fd`).some((fd) => {
      try {
        return sockets.has(readlinkSync(`/proc/${pid}/fd/${fd}`));
      } catch {
        // Closed meanwhile.
        return false;
      }
    });
  } catch {
    // The process has ended.
    return false;
  }
};

/** The same by `lsof`, which macOS comes with; it has no `/proc`. */
export const listensByLsof = async (pid: number, port: number): Promise<boolean> => {
  try {
    const lsof = Bun.spawn(
      ["lsof", "-nP", "-a", "-p", `${pid}`, `-i4TCP:${port}`, "-sTCP:LISTEN", "-t"],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    return (await new Response(lsof.stdout).text()).trim() === `${pid}`;
  } catch {
    // It is not there.
    return false;
  }
};

/**
 * Whether that process waits for connections on the port, by TCP over IPv4.
 * aria2 goes on with IPv6 alone when another program has the port over IPv4,
 * which is what a router forwards and the check from outside tries.
 */
export const listensOn = async (pid: number, port: number): Promise<boolean> =>
  process.platform === "darwin" ? listensByLsof(pid, port) : listensByProc(pid, port);

/** Connects back to the address that asks, by TCP. Free, and without an account. */
const CHECK_SITE = "https://ifconfig.co/port";

const CHECK_TIMEOUT_MS = 12_000;

const TOO_MANY_REQUESTS = 429;

const OK = 200;

/** Its answer is a few lines; anything much longer is not one. */
const MAX_ANSWER = 16_384;

const readCheck = Schema.decodeUnknownSync(Schema.fromJsonString(PortCheck));

/**
 * What an address answers, asked over IPv4: a router forwards the port for
 * that, and the site connects back to the address it was asked from.
 */
const readOverIpv4 = (
  url: URL,
  timeoutMillis: number,
): Promise<{ readonly status: number; readonly body: string }> =>
  new Promise((resolve, reject) => {
    const outgoing = (url.protocol === "http:" ? requestPlain : requestSecure)(
      url,
      {
        family: 4,
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMillis),
      },
      (incoming) => {
        let body = "";
        incoming.setEncoding("utf8");
        incoming.on("data", (part: string) => {
          body += part;
          if (body.length > MAX_ANSWER) incoming.destroy(new Error("Too long an answer"));
        });
        incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, body }));
        incoming.on("error", reject);
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });

/**
 * Asks the site whether it gets through.
 *
 * @throws {@link PortCheckFailed}.
 */
export const askSite = async (
  port: number,
  site = CHECK_SITE,
  timeoutMillis = CHECK_TIMEOUT_MS,
): Promise<PortCheck> => {
  try {
    const { status, body } = await readOverIpv4(new URL(`${site}/${port}`), timeoutMillis);
    if (status === TOO_MANY_REQUESTS) {
      throw new PortCheckFailed({
        reason: "The site that checks was asked too often. Try again in a minute.",
      });
    }
    if (status !== OK) throw new Error(`HTTP ${status}`);
    // It tells the public address too, which goes no further.
    const { reachable } = readCheck(body);
    return { reachable };
  } catch (error) {
    if (error instanceof PortCheckFailed) throw error;
    throw new PortCheckFailed({
      reason: "The site that checks did not answer, so this says nothing about the port.",
    });
  }
};

/** The {@link PeerPort} of the shared aria2. */
export const makePeerPort = (
  client: Pick<TorrentClient, "withPort">,
  port: number,
  ask: (port: number) => Promise<PortCheck> = askSite,
): PeerPort["Service"] => {
  let running: Promise<PortCheck> | null = null;
  const check = () =>
    client.withPort((state) => {
      if (state === "taken") {
        throw new PortCheckFailed({
          reason: `Hoard can't use port ${port}, so there is nothing to reach.`,
        });
      }
      return ask(port);
    });
  return {
    state: Effect.promise(() => client.withPort(async (state) => ({ port, state }))),
    check: Effect.tryPromise({
      // Who asks while a check runs gets its answer, and does not wait for a second one.
      try: () =>
        (running ??= check().finally(() => {
          running = null;
        })),
      catch: (error) =>
        error instanceof PortCheckFailed
          ? error
          : new PortCheckFailed({ reason: "The port could not be checked" }),
    }),
  };
};
