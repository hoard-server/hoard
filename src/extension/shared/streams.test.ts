import { describe, expect, test } from "bun:test";

import { sanitizeFileName } from "../../server/jobs/fileName.ts";
import {
  addFound,
  badgeText,
  classify,
  type FoundStream,
  isVideoFile,
  MAX_FOUND,
  movedTo,
  offer,
  pageOf,
  pairedName,
  pickedFrom,
  subtitleFileName,
  subtitleFormat,
  videoEnding,
  wholeSize,
} from "./streams.ts";

const found = (url: string, more: Partial<FoundStream> = {}): FoundStream => ({
  url,
  kind: classify(url, undefined) ?? "hls",
  frameId: 0,
  origin: "https://a.test",
  ...more,
});

describe("classify", () => {
  test("goes by the path, not by the query", () => {
    expect(classify("https://a.test/v/master.m3u8?token=1", undefined)).toBe("hls");
    expect(classify("https://a.test/v/stream.MPD", undefined)).toBe("dash");
    expect(classify("https://a.test/s/en.vtt", undefined)).toBe("subtitle");
    expect(classify("https://a.test/index.html?x=.m3u8", "text/html")).toBeNull();
  });

  test("falls back to the content type", () => {
    const type = "Application/VND.apple.mpegURL; charset=utf-8";
    expect(classify("https://a.test/play?id=1", type)).toBe("hls");
    expect(classify("https://a.test/play?id=1", "application/dash+xml")).toBe("dash");
  });

  test("ignores segments, preview pictures and addresses the server can't fetch", () => {
    expect(classify("https://a.test/v/seg1.m4s", "video/iso.segment")).toBeNull();
    expect(classify("https://a.test/v/seg1.ts", "video/mp2t")).toBeNull();
    expect(classify("https://a.test/v/thumbnails.vtt", "text/vtt")).toBeNull();
    expect(classify("blob:https://a.test/x.m3u8", undefined)).toBeNull();
    expect(classify(`https://a.test/${"x".repeat(9000)}.m3u8`, undefined)).toBeNull();
  });
});

describe("isVideoFile", () => {
  const FILM = 300_000_000;

  test("goes by the type, and by the ending when the server names none", () => {
    expect(isVideoFile("https://a.test/play?id=1", "video/mp4", FILM)).toBe(true);
    expect(isVideoFile("https://a.test/film.mp4?verify=1", "application/octet-stream", FILM)).toBe(
      true,
    );
    expect(isVideoFile("https://a.test/film.mp4", undefined, null)).toBe(true);
    expect(isVideoFile("https://a.test/get?f=film.mp4", "application/octet-stream", FILM)).toBe(
      false,
    );
    expect(isVideoFile("https://a.test/song.mp3", "audio/mpeg", FILM)).toBe(false);
    expect(isVideoFile("blob:https://a.test/1", "video/mp4", FILM)).toBe(false);
  });

  test("leaves out small clips", () => {
    expect(isVideoFile("https://a.test/hover.mp4", "video/mp4", 300_000)).toBe(false);
  });

  test("knows the whole size from the answer to a part", () => {
    expect(wholeSize("bytes 0-99/5000000", "100", true)).toBe(5_000_000);
    expect(wholeSize("bytes 0-99/*", "100", true)).toBeNull();
    expect(wholeSize(undefined, "5000000", false)).toBe(5_000_000);
    expect(wholeSize(undefined, undefined, false)).toBeNull();
  });
});

describe("addFound", () => {
  test("keeps each address once, up to the limit", () => {
    const one = found("https://a.test/a.m3u8");
    expect(addFound([one], one)).toEqual([one]);
    const embedded = { ...one, frameId: 7 };
    expect(addFound([one], embedded)).toEqual([one, embedded]);
    // Two frames asked for it, but it is one address to offer.
    expect(offer([one, embedded])).toEqual({ streams: [one], others: [], subtitles: [] });
    const full = Array.from({ length: MAX_FOUND }, (_, i) => found(`https://a.test/${i}.m3u8`));
    expect(addFound(full, one)).toBe(full);
  });

  test("gives one its request's headers when they come later, and never takes them", () => {
    const [one, two] = [found("https://a.test/a.m3u8"), found("https://a.test/b.m3u8")];
    const sent = { origin: "https://player.test", referer: null };
    const known = { ...one, sent };
    expect(addFound([one, two], known)).toEqual([known, two]);
    const list = [known, two];
    expect(addFound(list, one)).toBe(list);
    expect(addFound(list, { ...one, sent: { ...sent, origin: "https://b.test" } })).toBe(list);
  });

  test("gives a video its size when a later answer says it", () => {
    const sent = { origin: "https://player.test", referer: null };
    const film = found("https://a.test/film.mp4", { kind: "video", sent });
    expect(addFound([film], { ...film, bytes: 312_000_000 })).toEqual([
      { ...film, bytes: 312_000_000 },
    ]);
  });

  test("a new document in the frame takes over what the one before found", () => {
    const old = found("https://a.test/a.m3u8", { documentId: "old" });
    const other = found("https://a.test/b.m3u8", { documentId: "old" });
    const sent = { origin: "https://player.test", referer: null };
    const next = { ...old, documentId: "new", sent };
    expect(addFound([old, other], next)).toEqual([next, other]);
    // One that is not known to be another document's changes nothing.
    const list = [next, other];
    expect(addFound(list, { ...next, documentId: undefined })).toBe(list);
  });
});

describe("another video in the same tab", () => {
  test("a page is its address, without the position in the video", () => {
    const page = pageOf("https://a.test/watch?v=1&t=20#comments");
    expect(page).toBe("https://a.test/watch?v=1");
    expect(pageOf("https://a.test/watch?v=2")).not.toBe(page);
    expect(pageOf("https://a.test/#/film/2")).not.toBe(pageOf("https://a.test/#/film/1"));
    expect(pageOf("")).toBe("");
  });

  test("drops what the last one loaded, but not what the new one just asked for", () => {
    const old = { ...found("https://a.test/1.m3u8"), page: "one", at: 1000 };
    const early = { ...found("https://a.test/2.m3u8"), page: "one", at: 9000 };
    expect(movedTo([old, early], "two", 10_000)).toEqual([{ ...early, page: "two" }]);
    const same = [old, early];
    expect(movedTo(same, "one", 60_000)).toBe(same);
  });
});

describe("offer", () => {
  test("offers what a player started from, and keeps its qualities apart", () => {
    const master = found("https://cdn.test/v/master.m3u8");
    const quality = found("https://cdn.test/v/1080/index.m3u8");
    const other = found("https://cdn.test/w/master.m3u8", { frameId: 7 });
    const offered = offer([master, quality, other]);
    expect(offered.streams).toEqual([master, other]);
    expect(offered.others).toEqual([quality]);
    expect(badgeText([master, quality, other])).toBe("2");
    // A video's own page is one video, whatever its player loads.
    expect(badgeText([master, quality, other], true)).toBe("1");
    expect(badgeText([], true)).toBe("1");
  });

  test("offers every video file, as none is a quality of another", () => {
    const files = ["intro", "film"].map((name) =>
      found(`https://cdn.test/${name}.mp4`, { kind: "video" }),
    );
    expect(offer(files)).toEqual({ streams: files, others: [], subtitles: [] });
  });

  test("offers whole subtitles, not the numbered pieces of a stream", () => {
    const english = found("https://a.test/s/en.vtt");
    const pieces = [1, 2, 3].map((i) => found(`https://a.test/s/seg-${i}.vtt`));
    expect(offer([english, ...pieces]).subtitles).toEqual([english]);
    // The same path on several hosts is no track in pieces.
    const hosts = ["en", "fr", "de"].map((host, i) => found(`https://${host}.a.test/s/${i}.vtt`));
    expect(offer(hosts).subtitles).toEqual(hosts);
    // One path with a language each: whole ones, not pieces.
    const languages = ["en", "fr", "de"].map((lang) => ({
      ...english,
      url: `https://a.test/caption?lang=${lang}`,
    }));
    expect(offer(languages).subtitles.map(({ url }) => url)).toEqual(
      languages.map(({ url }) => url),
    );
    // Each is a download of its own, but not beside a page that is a video.
    expect(badgeText([english])).toBe("1");
    expect(badgeText([found("https://a.test/film.m3u8"), english, ...pieces])).toBe("2");
    expect(badgeText([english], true)).toBe("1");
  });
});

describe("subtitleFormat", () => {
  test("goes by the path, then by the content type", () => {
    expect(subtitleFormat("https://a.test/s/en.ASS", "text/plain")).toBe("ass");
    expect(subtitleFormat("https://a.test/caption?lang=en", "application/x-subrip")).toBe("srt");
    expect(subtitleFormat("https://a.test/caption?lang=en", "text/vtt")).toBe("vtt");
  });
});

test("a picked address is its own document's, not another frame's", () => {
  const url = "https://a.test/v/master.m3u8";
  const [first, second] = [
    found(url, { frameId: 3, documentId: "x", origin: "https://one.test" }),
    found(url, { frameId: 7, documentId: "y", origin: "https://two.test" }),
  ];
  expect(pickedFrom([first, second], second)).toBe(second);
  // The frame shows another document by now, or is gone.
  expect(pickedFrom([first], second)).toBeUndefined();
  expect(pickedFrom([{ ...second, documentId: "z" }], second)).toBeUndefined();
});

test("a video's ending comes from its type, when it is one", () => {
  expect(videoEnding("video/webm; codecs=vp9")).toBe("webm");
  expect(videoEnding("video/mpeg")).toBe("mpg");
  expect(videoEnding("video/3gpp")).toBe("3gp");
  expect(videoEnding("video/something-new")).toBe("mp4");
  expect(videoEnding(undefined)).toBe("mp4");
  expect(videoEnding("application/octet-stream", "webm")).toBe("webm");
  expect(videoEnding("text/html")).toBeNull();
});

test("a long name is cut the same for a video and its subtitles, within the server's limit", () => {
  const title = "長い題名".repeat(30);
  const video = pairedName(`${title}.mp4`);
  const subtitle = subtitleFileName(video, { url: "https://a.test/s/en.vtt", format: "vtt" });
  expect(video).toBe(`${title.slice(0, 50)}.mp4`);
  expect(subtitle).toBe(`${title.slice(0, 50)}.en.vtt`);
  // Neither is cut again, and a name that fits is left alone.
  expect(sanitizeFileName(video)).toBe(video);
  expect(sanitizeFileName(subtitle)).toBe(subtitle);
  expect(pairedName(`${"é".repeat(80)}.mkv`)).toBe(`${"é".repeat(75)}.mkv`);
  expect(pairedName(" A film.mp4 ")).toBe("A film.mp4");
  // Measured as the server writes it: without leading dots, and with wider characters.
  expect(pairedName(`${".".repeat(150)}Film.mp4`)).toBe("Film.mp4");
  expect(pairedName(`${"?".repeat(150)}.mp4`)).toBe(`${"？".repeat(50)}.mp4`);
});

describe("subtitleFileName", () => {
  const named = (video: string, url: string, type?: string) =>
    subtitleFileName(video, { url, format: subtitleFormat(url, type) });

  test("follows its video, so players find it", () => {
    expect(named("A film", "https://a.test/s/en.vtt?x=1")).toBe("A film.en.vtt");
    expect(named("A film.mp4", "https://a.test/s/en.vtt")).toBe("A film.en.vtt");
    expect(named("A film", "https://a.test/s/pt%2FBR.SRT")).toBe("A film.pt_BR.srt");
    expect(named(" ", "https://a.test/text")).toBe("Video.text.vtt");
  });

  test("leaves out a name that is only a hash", () => {
    const hash = "4731e5c93cc548b950e7e25960f4d10a6d65ba63755fba94d661e5567a811f599";
    expect(named("A film", `https://a.test/s/${hash}.jpeg`)).toBe("A film.vtt");
    expect(named("A film", `https://a.test/s/${hash}.vtt?lang=en`)).toBe("A film.en.vtt");
    expect(named("A film", "https://a.test/s/0a6d65ba-6375-4fba-94d6-61e5567a811f.vtt")).toBe(
      "A film.vtt",
    );
    expect(named("A film", "https://a.test/s/english-forced-2.vtt")).toBe(
      "A film.english-forced-2.vtt",
    );
    expect(named("A film", "https://a.test/s/simplifiedchinesetraditional.vtt")).toBe(
      "A film.simplifiedchinesetraditional.vtt",
    );
  });

  test("says the language only the query names, and the format only the answer named", () => {
    expect(named("A film", "https://a.test/caption?lang=pt-BR", "application/x-subrip")).toBe(
      "A film.caption.pt-BR.srt",
    );
    expect(named("A film", "https://a.test/caption?lang=/etc/x")).toBe("A film.caption.vtt");
  });

  test("leaves room for the ending", () => {
    expect(named("x".repeat(255), "https://a.test/en.vtt").length).toBeLessThan(230);
  });
});
