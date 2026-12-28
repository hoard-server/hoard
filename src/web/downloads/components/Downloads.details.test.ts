/** The downloads page: the details of one download, in the panel and in a phone's dialog. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { TestMediaQueries } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { Jobs } from "../../../server/ports/Jobs.ts";
import { EVERY_STATE, eventually, job } from "../../testing.ts";
import { PHONE } from "../../shell/Panel.ts";
import { DEFAULT_DETAILS } from "../../shell/Preferences.ts";
import {
  button,
  currentRoute,
  inRow,
  menuItem,
  more,
  play,
  playApp,
  role,
  row,
} from "../testing.ts";
import { mediaWords, sizeWords } from "../views/DetailsTabs.ts";
import { ROOMY } from "./Details.ts";
import { panelLayout } from "./model.ts";

const panel = role("region", { name: "Download details" });
const inPanel = (locator: Locator.Locator) => Locator.inside(panel, locator);
const says = (text: string) => inPanel(Locator.text(text, { exact: false }));
const tab = (name: string) => inPanel(role("tab", { name }));
const toggle = button("Details panel");
const edge = role("separator", { name: "Resize the details" });
const asked = (server: { readonly requests: ReadonlyArray<string> }, end: string) =>
  server.requests.filter((one) => one.endsWith(end)).length;

describe("Downloads: the details panel", () => {
  test("opens from a row's menu, and asks for the log only while its tab shows", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("failed.bin")).toExist());
        yield* page.expect(panel).toBeAbsent();
        yield* page.click(more("failed.bin"));
        yield* page.click(menuItem("failed.bin", "Details…"));
        yield* page.expect(says("https://files.example.com/failed.iso")).toExist();
        yield* page.expect(says("aria2, for direct links")).toExist();
        yield* page.expect(row("failed.bin")).toHaveAttribute("data-selected", "");
        expect(asked(server, "/log")).toBe(0);
        yield* page.click(tab("Log"));
        yield* page.expect(tab("Log")).toHaveAttribute("aria-selected", "true");
        yield* eventually(page.expect(says("Added to the queue")).toExist());
        yield* page
          .expect(inPanel(role("list", { name: "Log, newest first" })))
          .toHaveText(/Error: The server answered 404/);
        expect(server.requests).toContain("GET /api/jobs/failed/log");
        yield* page.click(button("Close the details"));
        yield* page.expect(panel).toBeAbsent();
        // The button that brings it back takes the focus the panel had.
        yield* page.expect(toggle).toBeFocused();
      }),
    ));

  test("opens at the download a link names, as the extension's Show it does", () =>
    playApp({ jobs: EVERY_STATE, url: "/?download=done" }, (_, page) =>
      Effect.gen(function* () {
        yield* page.expect(row("done.pdf")).toHaveAttribute("data-selected", "");
        yield* page.expect(says("https://files.example.com/done.iso")).toExist();
        expect((yield* currentRoute).search).not.toHaveProperty("download");
      }),
    ));

  test("opens with nothing selected, then follows the row that is clicked, on the same tab", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.click(toggle);
        yield* page.expect(toggle).toHaveAttribute("aria-pressed", "true");
        yield* page.expect(says("Select a download to see its details.")).toExist();
        yield* page.fire(row("done.pdf"), "click", {});
        yield* page.click(tab("Progress"));
        yield* page.expect(says("400 of 400 blocks")).toExist();
        yield* page.fire(row("ubuntu.iso"), "click", {});
        yield* page.expect(says("1.0 GiB of 4.0 GiB (25%)")).toExist();
        yield* page.expect(tab("Progress")).toHaveAttribute("aria-selected", "true");
      }),
    ));

  test("opens from two clicks on the row, and says so when the download is gone", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.fire(row("done.pdf"), "dblclick");
        yield* page.expect(says("2.0 KiB")).toExist();
        yield* Effect.promise(() =>
          server.runtime.runPromise(Jobs.use((jobs) => jobs.remove("done", { deleteFile: false }))),
        );
        yield* eventually(page.expect(says("no longer in the list")).toExist());
      }),
    ));

  test("a log that can't be read says why, and the other tabs stay", () =>
    play(
      {
        jobs: EVERY_STATE,
        prepare: async (server) => void server.state.fail.set("/api/jobs/done/log", 500),
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(row("done.pdf")).toExist());
          yield* page.fire(row("done.pdf"), "dblclick");
          yield* page.click(tab("Log"));
          yield* eventually(page.expect(says("The server hit an unexpected error")).toExist());
          yield* page.click(tab("General"));
          yield* page.expect(says("2.0 KiB")).toExist();
        }),
    ));

  test(
    "a refresh that fails says so beside the entries it had, until one succeeds",
    () =>
      play({ jobs: EVERY_STATE }, (server, page) =>
        Effect.gen(function* () {
          const problem = says("The server hit an unexpected error");
          yield* eventually(page.expect(row("done.pdf")).toExist());
          yield* page.fire(row("done.pdf"), "dblclick");
          yield* page.click(tab("Log"));
          yield* eventually(page.expect(says("Added to the queue")).toExist());
          yield* page.expect(problem).toBeAbsent();
          server.state.fail.set("/api/jobs/done/log", 500);
          yield* eventually(page.expect(problem).toExist());
          yield* page.expect(says("Added to the queue")).toExist();
          server.state.fail.delete("/api/jobs/done/log");
          yield* eventually(page.expect(problem).toBeAbsent());
        }),
      ),
    15_000,
  );

  test("never shows the log of the download shown before", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.fire(row("done.pdf"), "dblclick");
        yield* page.click(tab("Log"));
        yield* eventually(page.expect(says("Added to the queue")).toExist());
        server.state.slow.set("/api/jobs/failed/log", 500);
        yield* page.fire(row("failed.bin"), "click", {});
        yield* page.expect(says("Loading the log")).toExist();
        yield* page.expect(says("Added to the queue")).toBeAbsent();
        yield* eventually(page.expect(says("Added to the queue")).toExist());
      }),
    ));
});

describe("Downloads: the speed of a download", () => {
  const graph = inPanel(role("slider", { name: "Speed over the download" }));

  test("shows the numbers and the graph, which the arrow keys read out", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.fire(row("done.pdf"), "dblclick");
        expect(asked(server, "/speed")).toBe(0);
        yield* page.click(tab("Speed"));
        yield* eventually(page.expect(graph).toExist());
        yield* page.expect(says("Average speed")).toExist();
        yield* page.expect(says("4.0 MiB/s")).toExist();
        yield* page.keydown(graph, "Home");
        yield* page.expect(graph).toHaveAttribute("aria-valuetext", /^976\.6 KiB\/s after 1s$/);
        yield* page.keydown(graph, "ArrowRight");
        yield* page.expect(graph).toHaveAttribute("aria-valuetext", /^1\.9 MiB\/s after 2s$/);
        yield* page.keydown(graph, "Enter");
        yield* page.expectIgnored();
      }),
    ));

  test("says why there is none, for one that waits and one that ended", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("failed.bin")).toExist());
        yield* page.fire(row("failed.bin"), "dblclick");
        yield* page.click(tab("Speed"));
        yield* eventually(page.expect(says("No speed was kept for this download.")).toExist());
        yield* page.fire(row("queued.zip"), "click", {});
        yield* eventually(page.expect(says("The graph starts with the download.")).toExist());
        yield* page.expect(graph).toBeAbsent();
      }),
    ));
});

describe("Downloads: the size and place of the details", () => {
  const sized = (px: number) => `${px}`;

  test("the edge is dragged, and the page is told once it is let go", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.click(toggle);
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(288));
        yield* page.fire(edge, "pointerdown", { button: 0, x: 10, y: 500 });
        yield* page.fire(edge, "pointermove", { x: 10, y: 440 });
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(348));
        yield* page.fire(edge, "pointerup", { button: 0, x: 10, y: 440 });
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(348));
        // A drag the browser takes away puts it back.
        yield* page.fire(edge, "pointerdown", { button: 0, x: 10, y: 440 });
        yield* page.fire(edge, "pointermove", { x: 10, y: 400 });
        yield* page.fire(edge, "pointercancel", {});
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(348));
      }),
    ));

  test("the arrow keys move it, and it never gets too small", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.click(toggle);
        yield* page.keydown(edge, "ArrowUp");
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(312));
        yield* page.keydown(edge, "ArrowDown");
        yield* page.keydown(edge, "ArrowDown");
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(264));
        yield* page.keydown(edge, "Home");
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(140));
        yield* page.keydown(edge, "ArrowLeft");
        yield* page.expectIgnored();
      }),
    ));

  test("a wide window can have it at the right, where the edge moves sideways", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.click(toggle);
        yield* page.expect(button("Move to the right")).toBeAbsent();
        yield* TestMediaQueries.set(ROOMY, true);
        yield* page.click(button("Move to the right"));
        yield* page.expect(panel).toHaveAttribute("data-side", "right");
        yield* page.keydown(edge, "ArrowLeft");
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(440));
        // Too narrow for it: under the list, at the height it had there.
        yield* TestMediaQueries.set(ROOMY, false);
        yield* page.expect(panel).toHaveAttribute("data-side", "bottom");
        yield* page.expect(edge).toHaveAttribute("aria-valuenow", sized(288));
      }),
    ));
});

describe("Downloads: details on a phone", () => {
  const dialog = role("dialog", { name: "Download details" });

  test("are a dialog with the same tabs; a card's name is no button, as it is held to select", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.expect(toggle).toBeAbsent();
        yield* page.expect(inRow("done.pdf", button("done.pdf"))).toBeAbsent();
        yield* page.click(more("done.pdf"));
        yield* page.click(menuItem("done.pdf", "Details…"));
        yield* page.expect(dialog).toExist();
        yield* page.expect(panel).toBeAbsent();
        yield* page.expect(edge).toBeAbsent();
        yield* page.click(Locator.inside(dialog, role("tab", { name: "Log" })));
        yield* eventually(
          page
            .expect(Locator.inside(dialog, Locator.text("Added to the queue", { exact: false })))
            .toExist(),
        );
        yield* page.click(Locator.inside(dialog, button("Done")));
        yield* page.expect(dialog).toBeAbsent();
      }),
    ));

  test("a dialog that says it closed once the window is wide leaves the panel open", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(row("done.pdf")).toExist());
        yield* page.click(toggle);
        yield* TestMediaQueries.set(PHONE, true);
        yield* page.click(more("done.pdf"));
        yield* page.click(menuItem("done.pdf", "Details…"));
        const open = Locator.and(Locator.tag("dialog"), Locator.className("details-dialog"));
        yield* TestMediaQueries.set(PHONE, false);
        yield* page.fire(open, "close");
        yield* page.expect(panel).toExist();
        yield* page.expect(toggle).toHaveAttribute("aria-pressed", "true");
      }),
    ));
});

test("the details follow what this browser keeps, not an older page that Back brings back", () => {
  const kept = { ...DEFAULT_DETAILS, open: true, height: 400 };
  expect(panelLayout({ model: { details: DEFAULT_DETAILS }, props: { details: kept } })).toBe(kept);
  expect(panelLayout({ model: { details: kept }, props: {} })).toBe(kept);
});

test("what a job takes, and how much has arrived, in words", () => {
  expect(mediaWords({ kind: "audio", maxHeight: null })).toBe("Sound only");
  expect(mediaWords({ kind: "video", maxHeight: null })).toBe("Best video");
  expect(
    mediaWords({
      kind: "video",
      maxHeight: 1080,
      subtitles: [
        { lang: "en", auto: false },
        { lang: "ja", auto: true },
      ],
    }),
  ).toBe("Video up to 1080p, subtitles en, ja (automatic)");
  expect(sizeWords(job({ id: "a" }))).toBe("Unknown");
  expect(sizeWords(job({ id: "a", doneBytes: 1024 }))).toBe("1.0 KiB so far");
  expect(sizeWords(job({ id: "a", sizeBytes: 4096, doneBytes: 1024 }))).toBe(
    "1.0 KiB of 4.0 KiB (25%)",
  );
  expect(sizeWords(job({ id: "a", state: "done", sizeBytes: 4096, doneBytes: 4096 }))).toBe(
    "4.0 KiB",
  );
});
