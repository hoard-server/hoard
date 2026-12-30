/**
 * Starts the mock site, to try downloads by hand: `bun run mock`.
 *
 * `--host 0.0.0.0` lets other computers, and a Hoard in Docker, reach it;
 * `--port` changes the port (5070; the site's other host is on the next one).
 * For development only: it is in neither the executable nor the image.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { findAria2, findFfmpeg } from "../e2e/harness.ts";
import { makeMedia } from "./media.ts";
import { MockSite } from "./site.ts";

const { values } = parseArgs({
  options: {
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "5070" },
  },
});
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65_534) {
  console.error("--port takes a number from 1 to 65534");
  process.exit(1);
}

const folder = mkdtempSync(join(tmpdir(), "hoard-mock-"));
process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
const stopping = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => stopping.abort());

const ffmpeg = findFfmpeg() ?? Bun.which("ffmpeg");
if (ffmpeg) {
  await makeMedia(ffmpeg, folder, stopping.signal).catch((error: unknown) => {
    if (!stopping.signal.aborted) throw error;
  });
} else {
  console.log("No ffmpeg found, so there are no videos. Run src/scripts/fetch-tools.sh for it.");
}

/** The aria2c that shares the torrent; without one there is only its file. */
const aria2c = (() => {
  try {
    return findAria2();
  } catch {
    console.log("No aria2c found, so nobody shares the torrent. Run src/scripts/fetch-aria2.sh.");
    return null;
  }
})();

if (stopping.signal.aborted) process.exit();
const site = new MockSite({
  host: values.host,
  port,
  onRequest: (line) => console.log(line),
  ...(ffmpeg ? { media: folder } : {}),
  ...(aria2c ? { share: { aria2c, folder: join(folder, "torrent") } } : {}),
});
// The client that shares the torrent is a program of its own, which has to stop too.
stopping.signal.addEventListener("abort", () => void site.close().finally(() => process.exit()));
await site.start();

const everywhere = values.host === "0.0.0.0";
const hosts = everywhere
  ? Object.values(networkInterfaces())
      .flatMap((found) => found ?? [])
      .filter(({ family }) => family === "IPv4")
      .map(({ address }) => address)
  : [values.host];
console.log("\nMock site for Hoard:");
for (const host of hosts) {
  console.log(`  http://${host.includes(":") ? `[${host}]` : host}:${port}`);
}
console.log(
  "\nHoard refuses private addresses unless ALLOWED_HOSTS names them. To use this site, set",
);
console.log("  ALLOWED_HOSTS to the host you open it at (with 127.0.0.1, name localhost too).\n");
