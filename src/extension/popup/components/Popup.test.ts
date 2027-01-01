import { describe, expect, test } from "bun:test";
import { Effect, Layer, Redacted, type Scope } from "effect";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import { SAVED, testBrowser, type Setup } from "../../testing.ts";
import { NO_FEATURES } from "../../shared/featureModel.ts";
import type { FoundStream } from "../../shared/streams.ts";
import { Popup, PopupNoDeps } from "./Popup.ts";

const role = HtmlLocator.role;
const status = role("status");
const dashboard = role("button", { name: /dashboard/i });
const settings = role("button", { name: "Settings" });
const active = role("switch", { name: "Catch downloads automatically" });
const sendPage = role("button", { name: "Send this page" });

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
      Effect.provide(browser.layer.pipe(Layer.provideMerge(TestHost.layer()))),
      Effect.scoped,
    ),
  );
};

const VERSION = "0.1.0";

/** An address the page's player loaded. */
const stream = (url: string, kind: FoundStream["kind"]): FoundStream => ({
  url,
  kind,
  frameId: 0,
  origin: "https://a.example",
});

/** A page of no site the server looks up by page. */
const FILM = "https://films.example/watch/7";

describe("Popup", () => {
  test("says it is connected, with the server's version, and opens its dashboard", () =>
    play({ settings: { ...SAVED, server: "http://localhost/hoard/" } }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(status).toHaveText(`Connected · v${VERSION}`);
        // The button says it all: no line repeats it.
        yield* popup.expect(role("button", { name: `Dashboard v${VERSION}` })).toExist();
        yield* popup.expect(Locator.attr("data-trouble")).toBeAbsent();
        yield* popup.expect(dashboard).toHaveAttribute("aria-disabled", false);
        yield* popup.expect(dashboard).toHaveAttribute("autofocus", false);
        yield* popup.click(dashboard);
        expect(state.tabs).toEqual(["http://localhost/hoard/"]);
        expect(state.settingsOpened).toBe(0);
      }),
    ));

  test("opens the dashboard of the saved server while the server has not answered", () =>
    play({ stalls: true }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(dashboard).toHaveAttribute("aria-disabled", false);
        yield* popup.expect(dashboard).toHaveAttribute("autofocus", false);
        // The probe is still out: the status says so.
        yield* popup.expect(status).toHaveText("Checking…");
        yield* popup.click(dashboard);
        expect(state.tabs).toEqual([`${SAVED.server}/`]);
      }),
    ));

  test("asks for a server when none is set, and the dashboard waits for one", () =>
    play({ settings: null }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(status).toHaveText("No server set");
        yield* popup.expect(dashboard).toHaveAttributes({ "aria-disabled": "true" });
        yield* popup.expect(dashboard).toHaveAttribute("aria-describedby", /hint/);
        yield* popup.expect(Locator.text("Set the server address and API key")).toExist();
        // The settings are the next step, so they have the focus.
        yield* popup.expect(settings).toHaveAttribute("autofocus", "");
        // Nothing handles a click on it: there is no dashboard to open.
        const clicked = yield* Effect.exit(popup.click(dashboard));
        expect(clicked._tag).toBe("Failure");
        expect(state.tabs).toEqual([]);
        yield* popup.click(settings);
        expect(state.settingsOpened).toBe(1);
      }),
    ));

  test("says the key is wrong when the server refuses it", () =>
    play({ settings: { ...SAVED, apiKey: Redacted.make("hk_wrong") } }, () =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(status).toHaveText("Wrong key");
        yield* popup.expect(Locator.text("refused the saved API key")).toExist();
        // The server is there, so its dashboard is a way to make a key.
        yield* popup.expect(dashboard).toHaveAttribute("aria-disabled", false);
      }),
    ));

  test("says when the server can't be reached", () =>
    play({ unreachable: true }, () =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(status).toHaveText("Can't reach the server");
        yield* popup.expect(Locator.attr("data-trouble")).toHaveText(/No answer/);
        // Its name says where it leads as well.
        yield* popup.expect(dashboard).toHaveText("Can't connect");
        yield* popup.expect(dashboard).toHaveAttribute("aria-disabled", false);
      }),
    ));

  test("keeps the way to the dashboard as text, and the gear as an icon", () =>
    play({}, () =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(status).toHaveText(`Connected · v${VERSION}`);
        yield* popup.expect(dashboard).toHaveAttribute("title", false);
        yield* popup.expect(Locator.inside(dashboard, Locator.tag("svg"))).toExist();
        yield* popup.expect(settings).toHaveAttribute("title", "Settings");
      }),
    ));

  test("pauses automatic capture with its switch, and turns it back on", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(status).toHaveText(`Connected · v${VERSION}`);
        yield* popup.expect(active).toBeChecked();
        yield* popup.click(active);
        yield* popup.expect(active).toBeChecked(false);
        expect(state.paused).toBe(true);

        yield* popup.click(active);
        yield* popup.expect(active).toBeChecked();
        expect(state.paused).toBe(false);
      }),
    ));

  test("opens paused when it was left paused", () =>
    play({ paused: true }, () =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(active).toBeChecked(false);
      }),
    ));

  test("shows the stored state when Chrome refuses to write the switch", () =>
    play({ pauseFails: true }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(active).toBeChecked();
        yield* popup.click(active);
        yield* popup.expect(active).toBeChecked();
        expect(state.paused).toBe(false);
      }),
    ));

  test("says the switch could not be read, and keeps it off limits, when Chrome cannot read it", () =>
    play({ pauseUnreadable: true }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup
          .expect(Locator.text("Chrome could not read this switch", { exact: false }))
          .toExist();
        // Neither on nor off is known, so it shows neither as a choice.
        yield* popup.expect(active).toBeChecked(false);
        yield* popup.expect(active).toBeDisabled();
        expect(state.paused).toBe(false);
      }),
    ));

  test("Send this page hands the tab's page to the download window", () =>
    play({}, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.click(sendPage);
        expect(state.windows).toEqual(["page-1"]);
        expect(state.pending.get("page-1")).toMatchObject({
          kind: "page",
          url: "https://www.youtube.com/watch?v=abc",
        });
      }),
    ));

  test("Send this page works while automatic capture is paused", () =>
    play({ paused: true }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(active).toBeChecked(false);
        yield* popup.click(sendPage);
        expect(state.windows).toHaveLength(1);
      }),
    ));

  test("says so when the tab holds no web page", () =>
    play({ tabUrl: null }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.click(sendPage);
        yield* popup.expect(role("alert")).toHaveText(/no web page to send/);
        expect(state.windows).toEqual([]);
      }),
    ));

  test("Send this page waits for a server", () =>
    play({ settings: null }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(sendPage).toHaveAttributes({ "aria-disabled": "true" });
        expect((yield* Effect.exit(popup.click(sendPage)))._tag).toBe("Failure");
        expect(state.windows).toEqual([]);
      }),
    ));

  test("lists the streams found on the page, and hands one to the download window", () =>
    play(
      {
        tabUrl: FILM,
        features: { streams: true },
        found: [
          stream("https://cdn.example/v/master.m3u8?t=1", "hls"),
          stream("https://cdn.example/v/720/index.m3u8", "hls"),
          stream("https://a.example/s/en.vtt", "subtitle"),
        ],
      },
      ({ state }) =>
        Effect.gen(function* () {
          const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
          yield* popup.expect(Locator.text("Other addresses (1)")).toExist();
          yield* popup.expect(role("button", { name: "Download en.vtt" })).toExist();
          yield* popup.click(role("button", { name: "Download master.m3u8" }));
          expect(state.pending.get("stream-1")).toMatchObject({
            kind: "stream",
            url: "https://cdn.example/v/master.m3u8?t=1",
            subtitles: [{ url: "https://a.example/s/en.vtt", format: "vtt" }],
          });
        }),
    ));

  test("hands a subtitle over by itself, also when no video was found", () =>
    Promise.all(
      [[], [stream("https://cdn.example/film.mp4", "video")]].map((videos) =>
        play(
          {
            tabUrl: FILM,
            features: { streams: true },
            found: [
              ...videos,
              { ...stream("https://a.example/s?id=4&lang=en", "subtitle"), format: "srt" },
            ],
          },
          ({ state }) =>
            Effect.gen(function* () {
              const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
              yield* popup.expect(Locator.text("No videos yet", { exact: false })).toBeAbsent();
              yield* popup.expect(Locator.text("SRT")).toExist();
              yield* popup.click(role("button", { name: "Download s.en.srt" }));
              expect(state.pending.get("stream-1")).toMatchObject({
                url: "https://a.example/s?id=4&lang=en",
                subtitle: "srt",
                subtitles: [],
              });
            }),
        ),
      ),
    ));

  test("folds away the subtitles of a page that is a video, whose own are offered with it", () =>
    play(
      {
        features: { streams: true },
        found: [stream("https://a.example/s/en.vtt", "subtitle")],
      },
      () =>
        Effect.gen(function* () {
          const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
          yield* popup.expect(Locator.text("Subtitles (1)")).toExist();
        }),
    ));

  test("lists a video file with its size", () =>
    play(
      {
        tabUrl: FILM,
        features: { streams: true },
        found: [{ ...stream("https://cdn.example/film.mp4", "video"), bytes: 312_000_000 }],
      },
      ({ state }) =>
        Effect.gen(function* () {
          const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
          yield* popup.expect(Locator.text("cdn.example · 312 MB")).toExist();
          yield* popup.click(role("button", { name: "Download film.mp4" }));
          expect(state.pending.get("stream-1")).toMatchObject({
            kind: "stream",
            url: "https://cdn.example/film.mp4",
          });
        }),
    ));

  test("Clear empties the list", () =>
    play(
      {
        tabUrl: FILM,
        features: { streams: true },
        found: [stream("https://cdn.example/a.m3u8", "hls")],
      },
      ({ state }) =>
        Effect.gen(function* () {
          const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
          yield* popup.click(role("button", { name: "Clear" }));
          yield* popup.expect(Locator.text("No videos yet", { exact: false })).toExist();
          yield* popup.expect(role("button", { name: "Clear" })).toBeAbsent();
          expect(state.found).toEqual([]);
        }),
    ));

  test("does not say that nothing was found before the list is read", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const none = Locator.text("No videos yet", { exact: false });
          const s = yield* HtmlScene.make(PopupNoDeps, { extensionVersion: VERSION });
          for (const other of ["connection", "dashboard", "paused", "page"] as const)
            s.keepPending(other);
          s.loaded("features", { ...NO_FEATURES, streams: true });
          s.expect(none).toBeAbsent();
          s.loaded("streams", []);
          s.expect(none).toBeAbsent();
          s.loaded("page", null);
          s.expect(none).toExist();
        }),
      ),
    ));

  test("says how to find a stream when there is none, and nothing while the feature is off", () =>
    Promise.all([
      play({ tabUrl: FILM, features: { streams: true } }, () =>
        Effect.gen(function* () {
          const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
          yield* popup.expect(Locator.text("No videos yet", { exact: false })).toExist();
        }),
      ),
      play({ tabUrl: FILM, found: [stream("https://cdn.example/a.m3u8", "hls")] }, () =>
        Effect.gen(function* () {
          const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
          yield* popup.expect(status).toHaveText(`Connected · v${VERSION}`);
          yield* popup.expect(role("heading", { name: "On this page" })).toBeAbsent();
        }),
      ),
    ]));

  test("offers a video site's page as its video, though nothing was looked for", () =>
    play({ tabTitle: "(3) A concert - YouTube" }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(Locator.text("youtube.com")).toExist();
        yield* popup.expect(role("button", { name: "Clear" })).toBeAbsent();
        yield* popup.click(role("button", { name: "Download A concert" }));
        expect(state.pending.get("page-1")).toMatchObject({
          kind: "page",
          url: "https://www.youtube.com/watch?v=abc",
        });
        // Only the window looks its qualities up.
        expect(state.requests.map(({ path }) => path)).not.toContain("/api/jobs/resolve");
      }),
    ));

  test("a row does not send the next video once the tab has moved on", () =>
    play({ tabTitle: "A concert - YouTube" }, ({ state }) =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(role("button", { name: "Download A concert" })).toExist();
        state.movedTo = "https://www.youtube.com/watch?v=next";
        yield* popup.click(role("button", { name: "Download A concert" }));
        yield* popup.expect(Locator.text("moved on to another page")).toExist();
        expect(state.windows).toEqual([]);
        // The list shows the page it is on now, which can be sent.
        yield* popup.click(role("button", { name: "Download A concert" }));
        expect(state.pending.get("page-1")).toMatchObject({ url: state.movedTo });
      }),
    ));

  test("a video site's front page is no video", () =>
    play({ tabUrl: "https://www.youtube.com/", tabTitle: "YouTube" }, () =>
      Effect.gen(function* () {
        const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
        yield* popup.expect(status).toHaveText(`Connected · v${VERSION}`);
        yield* popup.expect(role("heading", { name: "On this page" })).toBeAbsent();
      }),
    ));

  test("folds away what the player of such a page loaded", () =>
    play(
      { features: { streams: true }, found: [stream("https://cdn.example/a.m3u8", "hls")] },
      () =>
        Effect.gen(function* () {
          const popup = yield* HtmlPlay.make(Popup, { extensionVersion: VERSION });
          yield* popup.expect(role("button", { name: "Download A concert" })).toExist();
          yield* popup.expect(Locator.text("Other addresses (1)")).toExist();
        }),
    ));
});
