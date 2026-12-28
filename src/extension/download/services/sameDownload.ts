/** Whether a link is in the server's list already. */
import { isFinished, type Job } from "../../../domain/Job.ts";

/** Embedded players that name a list or a channel elsewhere in the address, not a video. */
const NOT_A_VIDEO: ReadonlyArray<string> = ["videoseries", "live_stream"];

/** A YouTube video's id, which its several kinds of address share. */
const youtubeId = (address: string): string | null => {
  const url = URL.parse(address);
  const host = url?.hostname.replace(/^(?:www|m|music)\./, "");
  if (url === null) return null;
  if (host === "youtu.be") return url.pathname.slice(1) || null;
  if (host !== "youtube.com") return null;
  const id = /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1];
  if (id !== undefined) return NOT_A_VIDEO.includes(id) ? null : id;
  return url.searchParams.get("v");
};

/**
 * What tells two downloads' addresses apart. Any field of the query may name
 * another file, so all of them count; a `#section` does not, a `#/route` does.
 */
const keyOf = (address: string): string => {
  const id = youtubeId(address);
  if (id !== null) return `youtube ${id}`;
  const url = URL.parse(address);
  if (url === null) return "";
  if (!/^#[/!]/.test(url.hash)) url.hash = "";
  return url.href;
};

/**
 * The download of the same address: one still under way before any that
 * ended, and the newest of those. `null` when there is none.
 */
export const sameDownload = (jobs: ReadonlyArray<Job>, url: string): Job | null => {
  // The extension sends an address without its fragment, so the list has it that way.
  const key = keyOf(url.replace(/#.*$/s, ""));
  if (key === "") return null;
  const same = jobs
    .filter((job) => keyOf(job.url) === key)
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return same.find(({ state }) => !isFinished(state)) ?? same[0] ?? null;
};
