import { describe, expect, test } from "bun:test";
import { Effect, Layer, ManagedRuntime, type Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import type { Job, JobState } from "../../../domain/Job.ts";
import { LookupBusy } from "../../../domain/Resolve.ts";
import { Jobs } from "../../../server/ports/Jobs.ts";
import {
  fakePeerPort,
  fakePlugins,
  fakeTools,
  memoryStorage,
  testRuntime,
  withOidc,
} from "../../../server/testing.ts";
import { fakeTorrents } from "../../../server/torrents/fakeTorrents.testing.ts";
import { PENDING, SAVED, testBrowser, type Setup } from "../../testing.ts";
import { DownloadWindow, windowProps } from "./DownloadWindow.ts";
import { fakeLookup, TEST_FILE } from "../../../server/jobs/testKit.testing.ts";

const role = HtmlLocator.role;
const name = role("textbox", { name: "File name" });
const category = role("combobox", { name: "Category" });
const download = role("button", { name: "Start download" });
const status = role("status");

/** The window's title, as the host would write it into the document. */
const titleOf = (window: { readonly root: { head(): { readonly title?: string | undefined } } }) =>
  window.root.head().title;

/** A server that has one job, `j1`, in `state`: one that already ended, which the fake jobs can't. */
const oneJob = (state: JobState, more: Partial<Job> = {}) => {
  const job: Job = {
    id: "j1",
    url: "https://a.example/f.zip",
    engine: "aria2",
    media: null,
    fileName: "f.zip",
    state,
    category: "compressed",
    folder: "",
    sizeBytes: 100,
    doneBytes: state === "done" ? 100 : 40,
    speedBps: 0,
    error: state === "failed" ? "The site answered 404" : null,
    createdAt: "2026-01-01T00:00:00.000Z",
    createdBy: "laptop",
    createdByKeyId: 1,
    finishedAt: null,
    queuePosition: 1,
    ...more,
  };
  /** With the torrents added since. */
  const jobs = new Map([[job.id, job]]);
  const unused = Effect.die("unused");
  return ManagedRuntime.make(
    Layer.mergeAll(
      Layer.succeed(Jobs, {
        ...fakeTorrents(jobs),
        diskSpace: Effect.die("unused"),
        create: () => unused,
        get: (id) => Effect.succeed(jobs.get(id) ?? job),
        log: () => Effect.succeed([]),
        speed: () => unused,
        list: Effect.sync(() => [...jobs.values()]),
        pause: () => unused,
        resume: () => unused,
        remove: () => unused,
        restartRunning: () => unused,
        move: () => unused,
        setCategory: () => unused,
        settingsChanged: Effect.void,
        watch: (id) => Stream.make(jobs.get(id) ?? job),
      }),
      withOidc(memoryStorage),
      fakeTools(),
      fakePlugins(),
      fakePeerPort(),
      fakeLookup().layer,
    ),
  );
};

/** A server that has one job of the link in `PENDING`, and looks every page up. */
const sameLink = (state: JobState, finishedAt: string | null = null) =>
  oneJob(state, { url: "https://files.example.com/get/report.pdf", finishedAt });

/** Runs a test over a fake browser and the real server app in memory. */
const play = <E>(
  setup: Setup,
  program: (
    browser: ReturnType<typeof testBrowser>,
  ) => Effect.Effect<
    void,
    E,
    Layer.Success<ReturnType<typeof testBrowser>["layer"]> | TestHost.TestHost | Scope.Scope
  >,
) => {
  const browser = testBrowser(setup);
  return Effect.runPromise(
    program(browser).pipe(
      Effect.provide(
        browser.layer.pipe(
          Layer.provideMerge(TestHost.layer().pipe(Layer.provideMerge(TestClock.layer()))),
        ),
      ),
      Effect.scoped,
    ),
  );
};

test("reads the step from the window's address", () => {
  expect(windowProps("?pending=a")).toEqual({ pendingId: "a", jobId: null, notice: null });
  expect(windowProps("?job=b")).toEqual({ pendingId: null, jobId: "b", notice: null });
  // What went wrong beside the job outlives a reload.
  expect(windowProps("?job=b&notice=No+subtitles").notice).toBe("No subtitles");
  expect(windowProps("")).toEqual({ pendingId: null, jobId: null, notice: null });
});

describe("DownloadWindow", () => {
  test("confirms, then follows, pauses, resumes and removes in the same window", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(name).toHaveValue("file.bin");
        yield* window.type(name, "q3.pdf");
        yield* window.expect(category).toHaveValue("documents");
        yield* window.change(category, "images");
        yield* window.click(download);

        yield* window.expect(status).toHaveText("Queued");
        expect(titleOf(window)).toBe("Hoard is Downloading…");
        expect(state.shown).toHaveLength(1);
        expect(state.pending.size).toBe(0);

        // The fake server's stream ends after one event, so the window polls.
        yield* window.expect(Locator.text("Updating every second")).toExist();
        yield* window.click(role("button", { name: "Pause" }));
        yield* TestClock.adjust("1 second");
        yield* window.expect(status).toHaveText("Paused");
        expect(titleOf(window)).toBe("Hoard: Paused");
        yield* window.click(role("button", { name: "Resume" }));
        yield* TestClock.adjust("1 second");
        yield* window.expect(status).toHaveText("Queued");
        yield* window.click(role("button", { name: "Remove" }));
        yield* TestClock.adjust("1 second");
        // The job is gone from the server: the window says so, with nothing left to control.
        yield* window.expect(status).toHaveText("Removed");
        yield* window.expect(role("button", { name: "Remove" })).toBeAbsent();
      }),
    ));

  test("says why the server refused, and keeps the form", () =>
    play({ settings: null }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(role("alert")).toHaveText(/in the settings first/);
        // Without a lookup, the name in the address is the one offered.
        yield* window.click(role("button", { name: "Download as a file" }));
        yield* window.expect(name).toHaveValue("report.pdf");
        yield* window.click(download);
        yield* window.expect(role("alert")).toHaveText(/in the settings first/);
        yield* window.expect(name).toExist();
        yield* window.click(role("button", { name: "Settings" }));
        expect(state.settingsOpened).toBe(1);
        expect(state.pending.size).toBe(1);
      }),
    ));

  test('reads cookies only with the all-sites grant of "Send cookies"', () =>
    play({ granted: ["https://files.example.com/*"] }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        // Access to this one host, such as the server's, is not consent.
        expect(state.cookieReads).toBe(0);
      }),
    ));

  test("reads no cookies when saved with cookies off, though Chrome still grants all sites", () =>
    play({ settings: { ...SAVED, cookies: false } }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        expect(state.cookieReads).toBe(0);
      }),
    ));

  test('reads cookies when "Send cookies" is on', () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        // For the lookup, then for the job.
        expect(state.cookieReads).toBe(2);
      }),
    ));

  test("warns when the site's cookies can't be read", () =>
    play({ granted: [] }, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(Locator.text("may not read this site's cookies")).toExist();
      }),
    ));

  test("refuses media the page builds itself", () =>
    play({ pending: { p1: { ...PENDING, url: "blob:https://a.example/1" } } }, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(role("alert")).toHaveText(/only download web addresses/);
        yield* window.expect(download).toBeAbsent();
      }),
    ));

  test("says so when nothing is waiting", () =>
    play({ pending: {} }, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(Locator.text("Nothing is waiting here")).toExist();
      }),
    ));

  test("confirms with icon and text, and keeps Settings as an icon", () =>
    play({}, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(download).toHaveAttribute("type", "submit");
        yield* window.expect(download).toHaveAttribute("title", false);
        yield* window.expect(Locator.inside(download, Locator.tag("svg"))).toExist();
        const settings = role("button", { name: "Settings" });
        yield* window.expect(settings).toHaveAttribute("title", "Settings");
      }),
    ));

  test("titles each step, and shows a job removed elsewhere as removed", () =>
    play({}, ({ runtime }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(name).toHaveValue("file.bin");
        expect(titleOf(window)).toBe("Download with Hoard");
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        expect(titleOf(window)).toBe("Hoard is Downloading…");

        const [job] = yield* Effect.promise(() =>
          runtime.runPromise(Jobs.use((jobs) => jobs.list)),
        );
        yield* Effect.promise(() =>
          runtime.runPromise(Jobs.use((jobs) => jobs.remove(job!.id, { deleteFile: false }))),
        );
        yield* TestClock.adjust("1 second");
        yield* window.expect(status).toHaveText("Removed");
        yield* window.expect(Locator.text("removed from Hoard")).toExist();
        yield* window.expect(role("alert")).toBeAbsent();
        expect(titleOf(window)).toBe("Hoard: Removed");
      }),
    ));

  test("titles a finished job by how it ended", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        for (const [state, title] of [
          ["done", "Hoard: Downloaded"],
          ["failed", "Hoard: Download failed"],
        ] as const) {
          const browser = testBrowser({ runtime: oneJob(state) });
          yield* Effect.gen(function* () {
            const window = yield* HtmlPlay.make(DownloadWindow, {
              pendingId: null,
              jobId: "j1",
              notice: null,
            });
            yield* window.expect(status).toHaveText(state === "done" ? "Done" : "Failed");
            expect(titleOf(window)).toBe(title);
          }).pipe(
            Effect.provide(browser.layer.pipe(Layer.provideMerge(TestHost.layer()))),
            Effect.scoped,
          );
        }
      }),
    ));

  test("opens the saved server's dashboard from either step", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        const dashboard = role("button", { name: "Dashboard" });
        yield* window.click(dashboard);
        yield* window.click(download);
        yield* window.expect(status).toHaveText("Queued");
        yield* window.click(dashboard);
        expect(state.tabs).toEqual([`${SAVED.server}/`, `${SAVED.server}/`]);
      }),
    ));

  test("says so when opened with nothing to show", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: null,
          jobId: null,
          notice: null,
        });
        yield* window.expect(Locator.text("Nothing is waiting here")).toExist();
        yield* window.expect(role("progressbar")).toBeAbsent();
        expect(titleOf(window)).toBe("Download with Hoard");
        yield* window.click(role("button", { name: "Dashboard" }));
        expect(state.tabs).toHaveLength(1);
      }),
    ));

  test("a link downloaded before is said to be, and can be shown or downloaded again", () =>
    play(
      {
        runtime: sameLink("done", "1969-12-31T12:00:00.000Z"),
        pending: { p1: { ...PENDING, url: PENDING.url } },
      },
      ({ state }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window
            .expect(Locator.attr("data-same"))
            .toHaveText(/Already in your list\. Finished .+, 100 B\./);
          yield* window.expect(role("button", { name: "Download again" })).toExist();
          yield* window.click(role("button", { name: "Show it" }));
          expect(state.tabs).toEqual([`${SAVED.server}/?download=j1`]);
        }),
    ));

  test("a link still being downloaded shows how far it is, and can be added again anyway", () =>
    play({ runtime: sameLink("downloading") }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(status).toHaveText("Downloading");
        yield* window.expect(name).toBeAbsent();
        yield* window.click(role("button", { name: "Download again anyway" }));
        yield* window.expect(name).toExist();
        yield* window.expect(Locator.attr("data-same")).toBeAbsent();
        // Lower for the progress, and back for the choices.
        expect(state.fitted).toEqual(["follow", "choose"]);
        // Nothing was sent, and what waits is still there.
        expect(state.pending.size).toBe(1);
      }),
    ));

  test("a download taken over from Chrome can still go back when the link is being downloaded", () =>
    play(
      { runtime: sameLink("downloading"), pending: { p1: { ...PENDING, caught: true } } },
      ({ state }) =>
        Effect.gen(function* () {
          const window = yield* HtmlPlay.make(DownloadWindow, {
            pendingId: "p1",
            jobId: null,
            notice: null,
          });
          yield* window
            .expect(Locator.attr("data-same"))
            .toHaveText(/Already in your list\. It is not finished yet\./);
          yield* window.click(role("button", { name: "Let Chrome download it" }));
          expect(state.savedInBrowser).toEqual([PENDING.url]);
        }),
    ));

  test("a link can be sent as a file while the server is too busy to look it up", () => {
    const lookup = fakeLookup(() => Effect.fail(new LookupBusy({ limit: 2 })));
    return play({ runtime: testRuntime(undefined, undefined, lookup.layer) }, ({ state }) =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.click(role("button", { name: "Download as a file" }));
        yield* window.click(role("button", { name: "Start download" }));
        yield* window.expect(status).toHaveText("Queued");
        expect(state.pending.size).toBe(0);
      }),
    );
  });

  test("a window waits its turn while the server looks other pages up", () => {
    let busy = true;
    const lookup = fakeLookup(() =>
      busy ? Effect.fail(new LookupBusy({ limit: 2 })) : Effect.succeed(TEST_FILE),
    );
    return play({ runtime: testRuntime(undefined, undefined, lookup.layer) }, () =>
      Effect.gen(function* () {
        const window = yield* HtmlPlay.make(DownloadWindow, {
          pendingId: "p1",
          jobId: null,
          notice: null,
        });
        yield* window.expect(status).toHaveText("Waiting for its turn");
        yield* window.expect(role("alert")).toBeAbsent();
        yield* window.expect(role("button", { name: "Download as a file" })).toExist();
        yield* TestClock.adjust("2 seconds");
        yield* window.expect(status).toHaveText("Waiting for its turn");
        busy = false;
        yield* TestClock.adjust("2 seconds");
        yield* window.expect(name).toHaveValue("file.bin");
        // The answer stands: it is not asked for again.
        const { length } = lookup.asked;
        yield* TestClock.adjust("1 minute");
        expect(lookup.asked).toHaveLength(length);
      }),
    );
  });
});

test("a downloaded torrent file is opened in the same window, and its files are chosen there", () =>
  play({ runtime: oneJob("done", { fileName: "series.torrent" }), pending: {} }, ({ state }) =>
    Effect.gen(function* () {
      const window = yield* HtmlPlay.make(DownloadWindow, {
        pendingId: null,
        jobId: "j1",
        notice: null,
      });
      yield* window.expect(Locator.text("Open this torrent?")).toExist();
      yield* window.click(role("button", { name: "Open" }));
      yield* window.expect(Locator.attr("data-chosen")).toHaveText("4 of 4 files · 703 KB");
      expect(state.fitted).toEqual(["choose"]);
      // It is the same address as the finished one, which is no reason to warn.
      yield* window.expect(Locator.attr("data-same")).toBeAbsent();
      yield* window.click(role("checkbox", { name: "Episode 2.mkv" }));
      yield* window.click(role("button", { name: "Download 403 KB" }));
      yield* window.expect(status).toHaveText("Queued");
      yield* window.expect(Locator.text("Open this torrent?")).toBeAbsent();
      expect(state.pending.size).toBe(0);
    }),
  ));
