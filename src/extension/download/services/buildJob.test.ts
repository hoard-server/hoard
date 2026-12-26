import { expect, test } from "bun:test";

import { COOKIE, PAGE, PENDING } from "../../testing.ts";
import type { PendingDownload } from "../../shared/Settings.ts";
import { buildJob, siteRequest, subtitlePending } from "./buildJob.ts";

const FILE = { engine: "aria2", media: null } as const;

test("sends the confirmed name and category with cookies, referer and user agent", () => {
  expect(
    buildJob(PENDING, { fileName: " q3.pdf ", category: "documents" }, FILE, [COOKIE], "UA"),
  ).toEqual({
    url: "https://files.example.com/get/report.pdf",
    fileName: "q3.pdf",
    category: "documents",
    cookies: [COOKIE],
    userAgent: "UA",
    referer: "https://example.com/",
    engine: "aria2",
  });
});

test("leaves out an empty name, a category left to the server and a referer that may not be sent", () => {
  const job = buildJob(
    { ...PENDING, url: "http://files.example.com/a" },
    { fileName: "  ", category: null },
    FILE,
    [],
    "UA",
  );

  expect("fileName" in job).toBe(false);
  expect("category" in job).toBe(false);
  expect("referer" in job).toBe(false);
});

test("refers as the frame the link is in, unless the frame has no address", () => {
  const confirmed = { fileName: "", category: null };
  const framed = { ...PENDING, frameUrl: "https://files.example.com/embed?v=1" };
  const blank = { ...PENDING, frameUrl: "about:blank" };

  expect(buildJob(framed, confirmed, FILE, [], "UA").referer).toBe("https://files.example.com/");
  expect(buildJob(blank, confirmed, FILE, [], "UA").referer).toBe("https://example.com/");
});

test("a stream is asked for as its player did, and a subtitle as it was itself", () => {
  const stream: PendingDownload = {
    ...PENDING,
    kind: "stream",
    url: "https://cdn.example/v/master.m3u8",
    frameUrl: "https://frame.example",
  };
  const sent = { origin: "https://player.example", referer: "https://player.example/e/1?t=secret" };
  expect(siteRequest({ ...stream, sent }, [], "UA")).toMatchObject({
    origin: "https://player.example",
    referer: "https://player.example/",
  });
  // Neither header, as the player left them out; unknown, the frame is the referer.
  const bare = siteRequest({ ...stream, sent: { origin: null, referer: null } }, [], "UA");
  expect("origin" in bare || "referer" in bare).toBe(false);
  const unknown = siteRequest(stream, [], "UA");
  expect(unknown.referer).toBe("https://frame.example/");
  expect("origin" in unknown).toBe(false);

  const file = {
    url: "https://cdn.example/en.vtt",
    format: "vtt",
    frameUrl: null,
    partitionKey: null,
  } as const;
  expect("sent" in subtitlePending({ ...stream, sent }, file)).toBe(false);
  const own = { origin: null, referer: "https://player.example/" };
  expect(subtitlePending({ ...stream, sent }, { ...file, sent: own }).sent).toEqual(own);
});

test("a page is looked up without its fragment, its own origin as the referer", () => {
  expect(siteRequest(PAGE, [COOKIE], "UA")).toEqual({
    url: "https://www.youtube.com/watch?v=abc",
    referer: "https://www.youtube.com/",
    userAgent: "UA",
    cookies: [COOKIE],
  });
  // A frame refers as the page that embeds it, as the player itself does.
  const frame = {
    ...PAGE,
    url: "https://www.youtube.com/embed/abc",
    pageUrl: "https://blog.example/post?id=1",
    frameUrl: "https://www.youtube.com/embed/abc",
  };
  expect(siteRequest(frame, [], "UA")).toMatchObject({ referer: "https://blog.example/" });
});

test("a page's job carries its engine, and the choices only for yt-dlp", () => {
  const media = { kind: "audio", maxHeight: null } as const;
  expect(
    buildJob(
      PAGE,
      { fileName: "Song.m4a", category: "music" },
      { engine: "ytdlp", media },
      [],
      "UA",
    ),
  ).toEqual({
    url: "https://www.youtube.com/watch?v=abc",
    referer: "https://www.youtube.com/",
    userAgent: "UA",
    cookies: [],
    category: "music",
    engine: "ytdlp",
    media,
    fileName: "Song.m4a",
  });
  const file = buildJob(
    PAGE,
    { fileName: "", category: null },
    { engine: "aria2", media },
    [],
    "UA",
  );
  expect(file).toMatchObject({ engine: "aria2" });
  expect(file).not.toHaveProperty("media");
  expect(file).not.toHaveProperty("fileName");
});
