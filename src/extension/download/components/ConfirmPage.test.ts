import { describe, expect, test } from "bun:test";
import { Effect, Layer, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { BUILT_IN_CATEGORIES } from "../../../domain/Category.ts";
import type { Job } from "../../../domain/Job.ts";
import { LookupBusy, LookupFailed } from "../../../domain/Resolve.ts";
import { fakeLookup, TEST_FILE, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { Jobs } from "../../../server/ports/Jobs.ts";
import { testRuntime } from "../../../server/testing.ts";
import { SILENT_MAGNET, TEST_MAGNET } from "../../../server/torrents/fakeTorrents.testing.ts";
import type { PendingDownload } from "../../shared/Settings.ts";
import { COOKIE, PAGE, PENDING, type Setup, testBrowser } from "../../testing.ts";
import {
  AddPage,
  ConfirmPageEvents,
  ConfirmPageMessage,
  ConfirmPageNoDeps,
  GiveBack,
} from "./ConfirmPage.ts";
import { Lookup } from "../queries/LookupPage.ts";
import { DownloadWindow } from "./DownloadWindow.ts";

const role = HtmlLocator.role;
const download = role("button", { name: /^(Download|Start)/ });
const status = role("status");
const radio = (name: string | RegExp) => role("radio", { name });

/** Runs a test of a page waiting under `p1`, over a fake browser and the real server app in memory. */
const play = <E>(
  setup: Setup & { readonly lookup?: ReturnType<typeof fakeLookup> },
  program: (
    browser: ReturnType<typeof testBrowser>,
    lookup: ReturnType<typeof fakeLookup>,
  ) => Effect.Effect<
    void,
    E,
    Layer.Success<ReturnType<typeof testBrowser>["layer"]> | TestHost.TestHost | Scope.Scope
  >,
) => {
  const lookup = setup.lookup ?? fakeLookup();
  const browser = testBrowser({
    pending: { p1: PAGE },
    runtime: testRuntime(undefined, undefined, lookup.layer),
    ...setup,
  });
  return Effect.runPromise(
    program(browser, lookup).pipe(
      Effect.provide(
        browser.layer.pipe(
          Layer.provideMerge(TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()))),
        ),
      ),
      Effect.scoped,
    ),
  );
};

/** The job the server was sent last. */
const sent = (runtime: ReturnType<typeof testBrowser>["runtime"]) =>
  Effect.promise(() => runtime.runPromise(Jobs.use((jobs) => jobs.list))).pipe(
    Effect.map((jobs) => jobs[0]),
  );

/** A job of the same link, under way before the window opened. */
const OLDER: Job = {
  id: "older",
  url: "https://files.example.com/get?id=1",
  engine: "aria2",
  media: null,
  fileName: "report.pdf",
  state: "downloading",
  category: "documents",
  folder: "",
  sizeBytes: null,
  doneBytes: 0,
  speedBps: 0,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "laptop",
  createdByKeyId: 1,
  finishedAt: null,
  queuePosition: 1,
};

describe("ConfirmPage", () => {
  test("shows the page's title, picture and length, and sends the choices made", () =>
    play({}, ({ runtime, state }, lookup) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(role("heading", { name: "A concert" })).toExist();
        yield* window.expect(Locator.text("4:05")).toExist();
        yield* window
          .expect(Locator.inside(Locator.tag("form"), Locator.tag("img")))
          .toHaveAttribute("src", "https://i.example/concert.jpg");
        yield* window.expect(radio("Video")).toBeChecked();
        // As the dashboard offers it: the tallest MP4 first, each height with its size.
        yield* window.expect(radio(/^1080p/)).toBeChecked();
        yield* window.expect(radio("2160p MKV · ~1.8 GB")).toExist();
        yield* window.expect(role("button", { name: "Download 1080p MP4" })).toExist();
        yield* window.expect(Locator.text("1440p and above may be saved as MKV")).toExist();
        yield* window.click(radio(/^720p/));
        yield* window.click(role("button", { name: "Subtitles None" }));
        yield* window.click(role("checkbox", { name: "English" }));
        yield* window.click(role("checkbox", { name: "German (auto-generated)" }));
        yield* window.expect(role("button", { name: "Subtitles English, German" })).toExist();
        yield* window.expect(role("textbox", { name: "File name" })).toHaveValue("A concert");
        // Suggested from what is saved; another one can be picked.
        const category = role("combobox", { name: "Category" });
        yield* window.expect(category).toHaveValue("video");
        yield* window.click(radio("Audio only"));
        yield* window.expect(category).toHaveValue("music");
        yield* window.click(radio("Video"));
        yield* window.change(category, "documents");
        yield* window.click(download);

        yield* window.expect(status).toHaveText("Queued");
        expect(yield* sent(runtime)).toMatchObject({
          url: "https://www.youtube.com/watch?v=abc",
          engine: "ytdlp",
          media: {
            kind: "video",
            maxHeight: 720,
            subtitles: [
              { lang: "en", auto: false },
              { lang: "de", auto: true },
            ],
          },
          fileName: "A concert",
          category: "documents",
        });
        // The lookup went with what reaches the site, cookies too: "Send cookies" is on.
        expect(lookup.asked).toEqual([
          {
            url: "https://www.youtube.com/watch?v=abc",
            referer: "https://www.youtube.com/",
            userAgent: "TestBrowser/1.0",
            cookies: [COOKIE],
          },
        ]);
        expect(state.pending.size).toBe(0);
      }),
    ));

  test("the suggestion is sent as shown, but not Other, which the server may know better", () =>
    play(
      { lookup: fakeLookup(() => Effect.succeed({ ...TEST_FILE, suggestedName: "get" })) },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          const category = role("combobox", { name: "Category" });
          yield* window.expect(category).toHaveValue("other");
          yield* window.type(role("textbox", { name: "File name" }), "notes.pdf");
          yield* window.expect(category).toHaveValue("documents");
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* sent(runtime)).toMatchObject({ category: "documents" });
        }),
    ));

  test("many automatic subtitles are folded away", () =>
    play(
      {
        lookup: fakeLookup(() =>
          Effect.succeed({
            ...TEST_PAGE,
            subtitles: ["de", "fr", "es", "it", "nl", "pl", "sv"].map((lang) => ({
              lang,
              name: lang,
              auto: true,
            })),
          }),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(Locator.text("Auto-generated (7)")).toExist();
        }),
    ));

  test("sound only leaves the quality and subtitles out", () =>
    play({}, ({ runtime }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.click(radio("Audio only"));
        yield* window.expect(radio(/^1080p/)).toBeAbsent();
        yield* window.expect(role("checkbox", { name: "English" })).toBeAbsent();
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        expect((yield* sent(runtime))?.media).toEqual({ kind: "audio", maxHeight: null });
      }),
    ));

  test("YouTube Music starts at Audio only", () =>
    play(
      {
        pending: {
          p1: {
            ...PAGE,
            url: "https://music.youtube.com/watch?v=x",
            pageUrl: "https://music.youtube.com/watch?v=x",
          },
        },
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(radio("Audio only")).toBeChecked();
        }),
    ));

  test("without subtitles there is no such choice", () =>
    play(
      {
        lookup: fakeLookup(() => Effect.succeed({ ...TEST_PAGE, subtitles: [] })),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.click(radio(/^480p/));
          yield* window.expect(role("button", { name: /^Subtitles/ })).toBeAbsent();
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect((yield* sent(runtime))?.media).toEqual({ kind: "video", maxHeight: 480 });
        }),
    ));

  test("a page that is a file is offered as one", () =>
    play(
      {
        pending: {
          p1: {
            ...PAGE,
            url: "https://files.example/get/file.bin",
            pageUrl: "https://files.example/get/file.bin",
          },
        },
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(Locator.text("Resumable")).toExist();
          yield* window.expect(radio("Video")).toBeAbsent();
          yield* window.expect(role("textbox", { name: "File name" })).toHaveValue("file.bin");
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* sent(runtime)).toMatchObject({ engine: "aria2", media: null });
        }),
    ));

  test("says why a page could not be looked up", () =>
    play(
      {
        lookup: fakeLookup(() =>
          Effect.fail(
            new LookupFailed({
              kind: "playlist",
              reason: "This address is a playlist. Send the page of one of its videos instead.",
            }),
          ),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("alert")).toHaveText(/is a playlist/);
          yield* window.expect(download).toBeAbsent();
          // Only a link may be taken as a file instead.
          yield* window.expect(role("button", { name: "Download as a file" })).toBeAbsent();
          yield* window.expect(role("button", { name: "Try again" })).toExist();
        }),
    ));

  test('looks the page up without cookies unless "Send cookies" is on', () =>
    play({ granted: [] }, ({ state }, lookup) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(radio("Video")).toExist();
        yield* window.expect(Locator.text("may not read this site's cookies")).toExist();
        expect(lookup.asked[0]?.cookies).toEqual([]);
        expect(state.cookieReads).toBe(0);
      }),
    ));

  test("a link is looked up too: a video's page gets the choices, one that fails can be a file", () => {
    let broken = true;
    const link = { ...PAGE, kind: "link" as const, url: "https://video.example/watch/clip" };
    return play(
      {
        pending: { p1: link },
        lookup: fakeLookup(() =>
          broken
            ? Effect.fail(new LookupFailed({ kind: "failed", reason: "The site was too slow." }))
            : Effect.succeed(TEST_PAGE),
        ),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("alert")).toHaveText(/too slow/);
          yield* window.expect(role("button", { name: "Download as a file" })).toExist();
          broken = false;
          yield* window.click(role("button", { name: "Try again" }));
          yield* window.expect(radio(/^1080p/)).toBeChecked();
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* sent(runtime)).toMatchObject({
            engine: "ytdlp",
            media: { maxHeight: 1080 },
          });
        }),
    );
  });

  test("an address that is only a web page says what would be saved", () =>
    play(
      {
        lookup: fakeLookup(() =>
          Effect.succeed({
            ...TEST_FILE,
            file: { host: "a.example", sizeBytes: null, contentType: "text/html", resumable: null },
          }),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(Locator.text("This is a web page", { exact: false })).toExist();
        }),
    ));

  test("a stream is named after its page, and its subtitle files are saved beside the video", () =>
    play(
      {
        pending: {
          p1: {
            kind: "stream",
            url: "https://cdn.example/v/master.m3u8?t=1",
            pageUrl: "https://films.example/watch/7?session=1",
            frameUrl: "https://player.example",
            storeId: "0",
            partitionKey: null,
            title: "A film / part 1",
            subtitles: [
              {
                url: "https://cdn.example/s/en.vtt",
                format: "vtt",
                frameUrl: null,
                partitionKey: null,
              },
              {
                url: "https://cdn.example/s/de.vtt",
                format: "vtt",
                frameUrl: null,
                partitionKey: null,
              },
              {
                url: "https://cdn.example/s/trailer.vtt",
                format: "vtt",
                frameUrl: null,
                partitionKey: null,
                elsewhere: true,
              },
            ],
          },
        },
        lookup: fakeLookup(() => Effect.succeed({ ...TEST_PAGE, title: "master" })),
      },
      ({ runtime }, lookup) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("heading", { name: "A film _ part 1" })).toExist();
          yield* window
            .expect(role("textbox", { name: "File name" }))
            .toHaveValue("A film _ part 1");
          yield* window.expect(role("checkbox", { name: "en.vtt" })).toBeChecked();
          // Another frame loaded it, so it may be another video's.
          yield* window.expect(role("checkbox", { name: "trailer.vtt" })).toBeChecked(false);
          yield* window.click(role("checkbox", { name: "de.vtt" }));
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");

          const jobs = yield* Effect.promise(() =>
            runtime.runPromise(Jobs.use((service) => service.list)),
          );
          expect(jobs).toHaveLength(2);
          expect(jobs.find((job) => job.engine === "aria2")).toMatchObject({
            url: "https://cdn.example/s/en.vtt",
            fileName: "A film _ part 1.en.vtt",
            category: "video",
          });
          expect(jobs.find((job) => job.engine === "ytdlp")).toMatchObject({
            url: "https://cdn.example/v/master.m3u8?t=1",
            category: "video",
          });
          // It refers as the player's frame that loaded it, by origin alone.
          expect(lookup.asked[0]?.referer).toBe("https://player.example/");
        }),
    ));

  const FILM = {
    kind: "stream",
    file: true,
    url: "https://cdn.example/film-3.mp4?verify=1",
    pageUrl: "https://myfilms.example/watch/7",
    frameUrl: "https://player.example",
    storeId: "0",
    partitionKey: null,
    title: "A film… Episode 3 | MyFilms",
    subtitles: [
      {
        url: "https://subs.example/A%20film%203.srt",
        format: "srt",
        frameUrl: null,
        partitionKey: null,
      },
    ],
  } as const;
  const both = (runtime: ReturnType<typeof testBrowser>["runtime"]) =>
    Effect.promise(() => runtime.runPromise(Jobs.use((service) => service.list))).pipe(
      Effect.map((jobs) =>
        jobs.map(({ url, engine, fileName, category }) => ({ url, engine, fileName, category })),
      ),
    );

  test.each([
    ["video/webm", "A film… Episode 3.webm"],
    ["application/octet-stream", "A film… Episode 3.mp4"],
    ["text/html; charset=utf-8", "play"],
  ])("a video without an ending in its address gets its type's: %s", (contentType, name) =>
    play(
      {
        pending: { p1: { ...FILM, url: "https://cdn.example/play?id=1" } },
        lookup: fakeLookup(() =>
          Effect.succeed({
            ...TEST_FILE,
            suggestedName: "play",
            file: { host: "cdn.example", sizeBytes: null, contentType, resumable: null },
          }),
        ),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect((yield* both(runtime)).map(({ fileName }) => fileName)).toContain(name);
        }),
    ),
  );

  test("a video file and its subtitle are two downloads, named after the page", () =>
    play(
      {
        pending: { p1: FILM },
        lookup: fakeLookup(() => Effect.succeed({ ...TEST_FILE, suggestedName: "film-3.mp4" })),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("checkbox", { name: "A film 3.srt" })).toBeChecked();
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          const jobs = yield* both(runtime);
          expect(jobs).toHaveLength(2);
          expect(jobs).toContainEqual({
            url: FILM.url,
            engine: "aria2",
            fileName: "A film… Episode 3.mp4",
            category: "video",
          });
          expect(jobs).toContainEqual({
            url: "https://subs.example/A%20film%203.srt",
            engine: "aria2",
            fileName: "A film… Episode 3.A film 3.srt",
            category: "video",
          });
        }),
    ));

  test.each([
    ["A film… Episode 3 | MyFilms", "A film… Episode 3.en.srt"],
    ["", "en.srt"],
  ])("a subtitle by itself is the only download, without a lookup: %p", (title, name) =>
    play(
      {
        pending: {
          p1: {
            ...FILM,
            url: "https://subs.example/en.srt",
            title,
            subtitle: "srt",
            subtitles: [],
          },
        },
        lookup: fakeLookup(() => Effect.die("a subtitle is not looked up")),
      },
      ({ runtime }, lookup) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(role("textbox", { name: "File name" })).toHaveValue(name);
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* both(runtime)).toEqual([
            {
              url: "https://subs.example/en.srt",
              engine: "aria2",
              fileName: name,
              // Where its video would go.
              category: "video",
            },
          ]);
          expect(lookup.asked).toEqual([]);
        }),
    ),
  );

  test("a video file that can't be looked up can still be saved, with its ending", () =>
    play(
      {
        pending: { p1: FILM },
        lookup: fakeLookup(() =>
          Effect.fail(new LookupFailed({ kind: "failed", reason: "It was too slow" })),
        ),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.click(role("button", { name: "Download as a file" }));
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          const names = (yield* both(runtime)).map(({ fileName }) => fileName);
          expect(names).toContain("A film… Episode 3.mp4");
        }),
    ));

  test("one without a file name in its address is named after the page too", () =>
    play(
      {
        pending: { p1: { ...FILM, url: "https://cdn.example/play?id=1", ending: "webm" } },
        lookup: fakeLookup(() =>
          Effect.fail(new LookupFailed({ kind: "failed", reason: "It was too slow" })),
        ),
      },
      ({ runtime }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.click(role("button", { name: "Download as a file" }));
          yield* window.click(download);
          yield* window.expect(status).toHaveText("Queued");
          const names = (yield* both(runtime)).map(({ fileName }) => fileName);
          expect(names).toContain("A film… Episode 3.webm");
        }),
    ));
});

describe("A download taken over from Chrome", () => {
  const CAUGHT = {
    kind: "link",
    url: "https://files.example.com/get?id=1",
    pageUrl: "https://example.com/",
    frameUrl: null,
    storeId: "0",
    partitionKey: null,
    title: "report.pdf",
    caught: true,
  } as const;
  const back = role("button", { name: "Let Chrome download it" });

  test("can go back to Chrome", () =>
    play({ pending: { p1: CAUGHT } }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(download).toExist();
        yield* window.click(back);
        expect(state.savedInBrowser).toEqual([CAUGHT.url]);
        expect(state.pending.size).toBe(0);
        expect(state.closed).toBe(true);
      }),
    ));

  test("a late answer about the same link does not take the window from what was sent", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          canBeFile: true,
          isSubtitle: false,
          opens: false,
          ending: "mp4",
          suggestedName: "report.pdf",
          title: CAUGHT.title,
          again: false,
          subtitleFiles: [],
          caught: false,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("disk", { freeBytes: 8_000_000, totalBytes: 9_000_000 });
        s.loaded("lookup", Lookup.Found({ resolved: TEST_FILE }));
        s.keepPending("same");
        s.click(download);
        s.loaded("same", { job: OLDER, at: 0 });
        expect(s.current.emitted).toEqual([]);
        s.resolve(AddPage, ConfirmPageMessage.SucceededAddPage({ jobId: "new", notice: null }));
        s.emitted(ConfirmPageEvents.Added({ jobId: "new", notice: null }));
      }),
    ));

  test("an answer after a refused send keeps the reason, and tells of the download under way", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          canBeFile: true,
          isSubtitle: false,
          opens: false,
          ending: "mp4",
          suggestedName: "report.pdf",
          title: CAUGHT.title,
          again: false,
          subtitleFiles: [],
          caught: false,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("disk", { freeBytes: 8_000_000, totalBytes: 9_000_000 });
        s.loaded("lookup", Lookup.Found({ resolved: TEST_FILE }));
        s.keepPending("same");
        s.click(download);
        s.resolve(AddPage, ConfirmPageMessage.FailedAddPage({ reason: "No answer" }));
        s.loaded("same", { job: OLDER, at: 0 });
        expect(s.current.emitted).toEqual([]);
        s.expect(role("alert")).toHaveText("No answer");
        s.expect(Locator.attr("data-same")).toHaveText(/It is not finished yet/);
      }),
    ));

  test("a late answer about the same link leaves the choices made alone, and says so", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          canBeFile: true,
          isSubtitle: false,
          opens: false,
          ending: "mp4",
          suggestedName: "report.pdf",
          title: CAUGHT.title,
          again: false,
          subtitleFiles: [],
          caught: false,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("disk", { freeBytes: 8_000_000, totalBytes: 9_000_000 });
        s.loaded("lookup", Lookup.Found({ resolved: TEST_FILE }));
        s.keepPending("same");
        s.type(role("textbox", { name: "File name" }), "mine.pdf");
        s.loaded("same", { job: OLDER, at: 0 });
        expect(s.current.emitted).toEqual([]);
        s.expect(role("textbox", { name: "File name" })).toHaveValue("mine.pdf");
        s.expect(Locator.attr("data-same")).toHaveText(/It is not finished yet/);
      }),
    ));

  test("a notice about the same link stays when the last choice is taken back", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          canBeFile: true,
          isSubtitle: false,
          opens: false,
          ending: "mp4",
          suggestedName: "report.pdf",
          title: CAUGHT.title,
          again: false,
          subtitleFiles: [
            { url: "https://a.example/en.vtt", format: "vtt", frameUrl: null, partitionKey: null },
          ],
          caught: false,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("disk", { freeBytes: 8_000_000, totalBytes: 9_000_000 });
        s.loaded("lookup", Lookup.Found({ resolved: TEST_FILE }));
        s.keepPending("same");
        const file = role("checkbox", { name: /vtt/ });
        s.click(file);
        s.loaded("same", { job: OLDER, at: 0 });
        s.click(file);
        s.expect(Locator.attr("data-same")).toHaveText(/It is not finished yet/);
        s.expect(role("button", { name: "Download again" })).toExist();
      }),
    ));

  test("an answer while sending is shown when the send is refused", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          canBeFile: true,
          isSubtitle: false,
          opens: false,
          ending: "mp4",
          suggestedName: "report.pdf",
          title: CAUGHT.title,
          again: false,
          subtitleFiles: [],
          caught: false,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("disk", { freeBytes: 8_000_000, totalBytes: 9_000_000 });
        s.loaded("lookup", Lookup.Found({ resolved: TEST_FILE }));
        s.keepPending("same");
        s.click(download);
        s.loaded("same", { job: OLDER, at: 0 });
        s.resolve(AddPage, ConfirmPageMessage.FailedAddPage({ reason: "No answer" }));
        s.expect(Locator.attr("data-same")).toHaveText(/It is not finished yet/);
      }),
    ));

  test.each([
    ["before the categories are known", null],
    [
      "whatever endings Video has",
      BUILT_IN_CATEGORIES.map((one) => (one.id === "video" ? { ...one, extensions: [] } : one)),
    ],
  ])("a subtitle goes with the videos, %s", (_, categories) =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: "https://subs.example/en.srt",
          kind: "stream",
          canBeFile: false,
          isSubtitle: true,
          opens: false,
          ending: "mp4",
          suggestedName: "A film.en.srt",
          title: "A film",
          again: false,
          subtitleFiles: [],
          caught: false,
          configured: true,
          cookieAccess: true,
        });
        if (categories === null) s.keepPending("categories");
        else s.loaded("categories", categories);
        s.keepPending("disk");
        s.loaded("same", null);
        s.click(download);
        s.expectExact(
          AddPage.make({
            pendingId: "p1",
            fileName: "A film.en.srt",
            category: "video",
            engine: "aria2",
            media: null,
            subtitleFiles: [],
          }),
        );
        s.resolve(AddPage, ConfirmPageMessage.SucceededAddPage({ jobId: "new", notice: null }));
        s.emitted(ConfirmPageEvents.Added({ jobId: "new", notice: null }));
      }),
    ),
  );

  test("a link taken as a file stays one, and is not looked up any more", () => {
    let asked = 0;
    return play(
      {
        pending: { p1: { ...CAUGHT, caught: false } },
        lookup: fakeLookup(() => {
          asked += 1;
          return Effect.fail(new LookupBusy({ limit: 1 }));
        }),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(Locator.attr("data-loading", "in-line")).toExist();
          const first = asked;
          yield* TestClock.adjust("10 seconds");
          expect(asked).toBeGreaterThan(first);
          yield* window.click(role("button", { name: "Download as a file" }));
          yield* window.expect(download).toExist();
          const before = asked;
          yield* TestClock.adjust("1 minute");
          expect(asked).toBe(before);
        }),
    );
  });

  test("a late answer about the same link leaves the file form alone", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          canBeFile: true,
          isSubtitle: false,
          opens: false,
          ending: "mp4",
          suggestedName: "report.pdf",
          title: CAUGHT.title,
          again: false,
          subtitleFiles: [],
          caught: false,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("disk", { freeBytes: 8_000_000, totalBytes: 9_000_000 });
        s.loaded("lookup", Lookup.InLine());
        s.keepPending("same");
        s.click(role("button", { name: "Download as a file" }));
        s.loaded("same", { job: OLDER, at: 0 });
        expect(s.current.emitted).toEqual([]);
        s.expect(role("textbox", { name: "File name" })).toHaveValue("report.pdf");
      }),
    ));

  test("can't be sent to Hoard while it goes back", () =>
    play({}, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmPageNoDeps, {
          pendingId: "p1",
          url: CAUGHT.url,
          kind: "link",
          canBeFile: true,
          isSubtitle: false,
          opens: false,
          ending: "mp4",
          suggestedName: CAUGHT.title,
          title: CAUGHT.title,
          again: false,
          subtitleFiles: [],
          caught: true,
          configured: true,
          cookieAccess: true,
        });
        s.loaded("categories", []);
        s.loaded("same", null);
        s.loaded("lookup", Lookup.Found({ resolved: TEST_FILE }));
        s.expect(Locator.attr("data-space")).toBeAbsent();
        s.loaded("disk", { freeBytes: 8_000_000, totalBytes: 9_000_000 });
        s.expect(Locator.attr("data-space")).toHaveText(
          "Needs about 5.0 MB · 8.0 MB free on the server",
        );
        s.loaded("disk", { freeBytes: 1_000_000, totalBytes: 9_000_000 });
        // Only a warning: the download can still be sent.
        s.expect(Locator.attr("data-space")).toHaveText(
          "Not enough space: this needs about 5.0 MB, and the server has 1.0 MB free.",
        );
        s.expect(download).toHaveAttribute("disabled", false);
        s.click(back);
        s.expectExact(GiveBack.make({ pendingId: "p1", url: CAUGHT.url }));
        s.expect(download).toBeDisabled();
        s.resolve(GiveBack, ConfirmPageMessage.FailedGiveBack({ reason: "Chrome said no" }));
        s.expect(download).toHaveAttribute("disabled", false);
      }),
    ));

  test("keeps Chrome's name when it can't be looked up", () =>
    play(
      {
        pending: { p1: CAUGHT },
        lookup: fakeLookup(() =>
          Effect.fail(new LookupFailed({ kind: "failed", reason: "No answer" })),
        ),
      },
      () =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window.expect(back).toExist();
          yield* window.click(role("button", { name: "Download as a file" }));
          yield* window.expect(role("textbox", { name: "File name" })).toHaveValue("report.pdf");
        }),
    ));

  test("a link sent by hand has no way back to Chrome", () =>
    play({}, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(download).toExist();
        yield* window.expect(back).toBeAbsent();
      }),
    ));
});

describe("ConfirmPage: a torrent", () => {
  const link = (url: string): PendingDownload => ({ ...PENDING, url });
  const open = HtmlPlay.make(DownloadWindow, { pendingId: "p1", jobId: null, notice: null });
  const added = (runtime: ReturnType<typeof testBrowser>["runtime"]) =>
    Effect.promise(() =>
      runtime.runPromise(
        Effect.gen(function* () {
          const jobs = yield* Jobs;
          const [job] = yield* jobs.list;
          return job && { job, ...(yield* Effect.orDie(jobs.torrent(job.id))) };
        }),
      ),
    );

  for (const [what, url] of [
    ["a magnet link", TEST_MAGNET],
    ["a link to a torrent file", "https://files.example.com/series.torrent"],
  ] as const) {
    test(`${what} shows its files, and sends those ticked`, () =>
      play({ pending: { p1: link(url) } }, ({ state, runtime }) =>
        Effect.gen(function* () {
          const window = yield* open;
          yield* window.expect(Locator.attr("data-chosen")).toHaveText("4 of 4 files · 703 KB");
          // The key may not read whether categories have folders, so the page makes no claim.
          yield* window.expect(Locator.attr("data-saved-as")).toBeAbsent();
          yield* window.click(role("checkbox", { name: "Episode 2.mkv" }));
          yield* window.click(role("button", { name: "Download 403 KB" }));
          yield* window.expect(status).toHaveText("Queued");
          expect(yield* added(runtime)).toMatchObject({
            job: { engine: "torrent", category: "video" },
            chosen: [1, 3, 4],
          });
          expect(state.pending.size).toBe(0);
        }),
      ));
  }

  test("a magnet link nobody answers for can be sent as it is", () =>
    play({ pending: { p1: link(SILENT_MAGNET) } }, ({ runtime }) =>
      Effect.gen(function* () {
        const window = yield* open;
        yield* window.expect(status).toHaveText(/Nobody has sent the list of files yet\./);
        yield* window.expect(role("button", { name: "Ask again" })).toExist();
        yield* window.click(role("button", { name: "Take every file" }));
        yield* window.expect(status).toHaveText("Queued");
        expect(yield* added(runtime)).toMatchObject({ info: null, job: { fileName: "Forgotten" } });
      }),
    ));

  test("the wait for a magnet link's files can be cut short", () =>
    play({ pending: { p1: link(TEST_MAGNET) }, stalls: true }, ({ state, runtime }) =>
      Effect.gen(function* () {
        const window = yield* open;
        yield* window.expect(status).toHaveText("Getting the list of files");
        state.stalls = false;
        yield* window.click(role("button", { name: "Take every file now" }));
        yield* window.expect(status).toHaveText("Queued");
        expect(yield* added(runtime)).toMatchObject({ info: null, chosen: null });
      }),
    ));

  test("a link to a torrent that is under way shows that download, as its address can't tell", () => {
    const url = "https://files.example.com/series.torrent";
    return play({ pending: { p1: link(url) } }, ({ state, runtime }) =>
      Effect.gen(function* () {
        const { id } = yield* Effect.promise(() =>
          runtime.runPromise(
            Jobs.use((jobs) =>
              jobs.createTorrent(
                { source: { magnet: TEST_MAGNET }, chosen: null },
                { createdBy: null, createdByKeyId: null },
              ),
            ),
          ),
        );
        const window = yield* open;
        yield* window.expect(status).toHaveText("Queued");
        // Once more is not possible: it says so, and leads to the one there is.
        yield* window.click(role("button", { name: "Download again anyway" }));
        yield* window.expect(role("alert")).toHaveText(/This torrent is in the list already/);
        yield* window.expect(role("button", { name: "Download as a file" })).toBeAbsent();
        yield* window.click(role("button", { name: "Show it" }));
        expect(state.tabs).toEqual([`http://localhost/?download=${id}`]);
      }),
    );
  });

  test("a magnet link that fails is not offered as a file", () =>
    play({ pending: { p1: link("magnet:?xt=urn:btih:nonsense") } }, () =>
      Effect.gen(function* () {
        const window = yield* open;
        yield* window.expect(role("alert")).toExist();
        yield* window.expect(role("button", { name: "Try again" })).toExist();
        yield* window.expect(role("button", { name: "Download as a file" })).toBeAbsent();
      }),
    ));
});
