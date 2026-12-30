import { expect, test } from "bun:test";

import type { Job, JobState } from "../../../domain/Job.ts";
import { sameDownload } from "./sameDownload.ts";

const job = (id: string, url: string, state: JobState = "done", day = 1): Job => ({
  id,
  url,
  engine: "ytdlp",
  media: null,
  fileName: null,
  state,
  category: "video",
  folder: "",
  sizeBytes: null,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: `2026-01-0${day}T00:00:00.000Z`,
  createdBy: "laptop",
  createdByKeyId: 1,
  finishedAt: null,
  queuePosition: 1,
});

test("a YouTube video is the same one by each of its addresses", () => {
  const jobs = [job("a", "https://www.youtube.com/watch?v=abc&t=250s")];
  for (const url of [
    "https://youtu.be/abc?si=x",
    "https://m.youtube.com/watch?v=abc&list=PL1",
    "https://www.youtube.com/shorts/abc",
  ]) {
    expect(sameDownload(jobs, url)?.id).toBe("a");
  }
  expect(sameDownload(jobs, "https://www.youtube.com/watch?v=abd")).toBeNull();
  expect(sameDownload(jobs, "https://www.youtube.com/")).toBeNull();
  // Two lists' players share a path, and differ in the query.
  const list = [job("l", "https://www.youtube.com/embed/videoseries?list=PL1")];
  expect(sameDownload(list, "https://www.youtube.com/embed/videoseries?list=PL2")).toBeNull();
  expect(sameDownload(list, list[0]?.url ?? "")?.id).toBe("l");
  const both = [job("b", "https://www.youtube.com/embed/videoseries?list=PL1&v=abc")];
  expect(sameDownload(both, "https://www.youtube.com/embed/videoseries?list=PL2&v=abc")).toBeNull();
});

test("elsewhere the whole address counts, but its #section", () => {
  const jobs = [job("a", "https://a.example/get?id=1")];
  expect(sameDownload(jobs, "https://a.example/get?id=1#top")?.id).toBe("a");
  expect(sameDownload(jobs, "https://a.example/get?id=2")).toBeNull();
  // A time may name another file; only a video's page has a position in it.
  const day = [job("b", "https://a.example/export?time=2026-01-01")];
  expect(sameDownload(day, "https://a.example/export?time=2026-01-02")).toBeNull();
  const route = [job("c", "https://a.example/#/files/1")];
  expect(sameDownload(route, "https://a.example/#/files/2")).toBeNull();
  expect(sameDownload(route, "https://a.example/#/files/1")?.id).toBe("c");
  // Sent from here, the list has it without its route.
  const sent = [job("d", "https://a.example/")];
  expect(sameDownload(sent, "https://a.example/#/files/1")?.id).toBe("d");
  // The same route counts before one without any, even one under way.
  const mixed = [job("e", "https://a.example/", "downloading", 2), ...route];
  expect(sameDownload(mixed, "https://a.example/#/files/1")?.id).toBe("c");
});

test("one under way comes before those that ended, and else the newest", () => {
  const url = "https://a.example/f.zip";
  const ended = [job("old", url, "failed", 1), job("new", url, "done", 3)];
  expect(sameDownload(ended, url)?.id).toBe("new");
  expect(sameDownload([...ended, job("now", url, "paused", 2)], url)?.id).toBe("now");
});

test("a torrent is known by its hash, however its link is written", () => {
  const hash = "c9e15763f722f23e98a29decdfae341b98d53056";
  const list = [job("a", `magnet:?xt=urn:btih:${hash}&dn=Pack`)];
  expect(sameDownload(list, `magnet:?dn=Other&xt=urn:btih:${hash.toUpperCase()}`)?.id).toBe("a");
  expect(sameDownload(list, `magnet:?xt=urn:btih:${"0".repeat(40)}&dn=Pack`)).toBeNull();
  // Some sites write the same hash in base32.
  const base32 = "magnet:?xt=urn:btih:ZHQVOY7XELZD5GFCTXWN7LRUDOMNKMCW";
  expect(sameDownload(list, base32)?.id).toBe("a");
});
