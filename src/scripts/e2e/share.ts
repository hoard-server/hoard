import { join } from "node:path";

import type { Job } from "../../domain/Job.ts";
import type { Peer } from "../../domain/Torrent.ts";
import { TORRENT_FILES, TORRENT_PATHS } from "../mock/torrent.ts";
import { fail, note } from "./harness.ts";

/** A Hoard of its own, set up and ready. */
export interface OwnHoard {
  readonly address: string;
  /** The `Cookie` header of its admin. */
  readonly session: string;
  readonly downloads: string;
}

const SIZE = TORRENT_FILES.reduce((sum, { bytes }) => sum + bytes.length, 0);

/** Asks one Hoard as its admin; anything but success ends the run. */
const asker =
  ({ address, session }: OwnHoard) =>
  async <A>(path: string, method = "GET", body?: object): Promise<A> => {
    const response = await fetch(`${address}/api${path}`, {
      method,
      headers: { cookie: session, origin: address, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) fail(`${method} ${path} answered ${response.status}: ${text}`);
    return JSON.parse(text === "" ? "null" : text) as A;
  };
type Ask = ReturnType<typeof asker>;

/** Asks every fifth of a second until `check` holds, for `seconds` at most. */
const until = async <A>(
  what: string,
  seconds: number,
  read: () => Promise<A>,
  check: (value: A) => boolean,
): Promise<A> => {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (check(value)) return value;
    if (Date.now() > end) fail(`${what}: not after ${seconds} s, but ${JSON.stringify(value)}`);
    await Bun.sleep(200);
  }
};

/** Adds the mock site's torrent, all of it, and answers the job's id. */
const addTorrent = async (ask: Ask, siteUrl: string): Promise<string> => {
  const file = await fetch(`${siteUrl}${TORRENT_PATHS.file}`).then((r) => r.bytes());
  return (await ask<Job>("/torrents", "POST", { metainfo: file.toBase64() })).id;
};

/** Waits for the torrent to be done, and compares each file with what was shared. */
const checkSaved = async (name: string, hoard: OwnHoard, ask: Ask, id: string): Promise<void> => {
  const job = await until(
    `${name} downloads the torrent`,
    90,
    () => ask<Job>(`/jobs/${id}`),
    ({ state }) => state === "done" || state === "failed",
  );
  if (job.state === "failed") fail(`${name} could not download the torrent: ${job.error}`);
  const folder = join(hoard.downloads, job.folder ?? "", job.fileName ?? "");
  for (const { path, bytes } of TORRENT_FILES) {
    const saved = await Bun.file(join(folder, path)).bytes();
    if (Buffer.compare(saved, bytes) !== 0) fail(`${path} of ${name} differs from what is shared`);
  }
};

/**
 * A torrent from one Hoard to another. The first downloads it from the mock
 * site's client and goes on uploading; `closeFirst` then stops that client, so
 * the second can have it from nobody but the first.
 */
export const shareBetween = async (input: {
  readonly first: OwnHoard;
  readonly second: OwnHoard;
  readonly siteUrl: string;
  readonly closeFirst: () => Promise<void>;
}): Promise<void> => {
  const { first, second, siteUrl, closeFirst } = input;
  const [askFirst, askSecond] = [asker(first), asker(second)];
  // More than one copy, so it does not end while the second still needs it.
  await askFirst("/settings", "PATCH", { uploadRatio: 3 });
  // Slow enough to be seen on its way.
  await askSecond("/settings", "PATCH", { downloadSpeedLimit: 6 * 1024 * 1024 });

  const given = await addTorrent(askFirst, siteUrl);
  await checkSaved("the first Hoard", first, askFirst, given);
  await until(
    "the first Hoard uploads what it finished",
    15,
    () => askFirst<Job>(`/jobs/${given}`),
    ({ uploading }) => uploading === true,
  );
  await closeFirst();

  const taken = await addTorrent(askSecond, siteUrl);
  await until(
    "the first Hoard lists the second as a peer it sends to",
    60,
    () => askFirst<ReadonlyArray<Peer>>(`/jobs/${given}/peers`),
    (peers) => peers.some(({ sendBps }) => sendBps > 0),
  );
  await checkSaved("the second Hoard", second, askSecond, taken);

  const sent = await until(
    "the first Hoard counts all it sent",
    15,
    () => askFirst<Job>(`/jobs/${given}`),
    ({ uploadedBytes = 0 }) => uploadedBytes >= SIZE,
  );
  note(`the first Hoard sent ${sent.uploadedBytes} bytes of ${SIZE}`);
  await askFirst(`/jobs/${given}/stop-upload`, "POST");
  await until(
    "the first Hoard stops uploading when told",
    15,
    () => askFirst<Job>(`/jobs/${given}`),
    ({ state, uploading }) => state === "done" && uploading !== true,
  );
};
