/** The downloads page: the details of one download, in the panel and in a phone's dialog. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HtmlScene, TestMediaQueries } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ApiError } from "../../../domain/ApiError.ts";
import { readTorrent } from "../../../server/torrents/metainfo.ts";
import { Jobs, type TorrentSource } from "../../../server/ports/Jobs.ts";
import { SILENT_MAGNET, TEST_TORRENT } from "../../../server/torrents/fakeTorrents.testing.ts";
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
  type Server,
} from "../testing.ts";
import { mediaWords, sizeWords } from "../views/DetailsTabs.ts";
import { ChooseFiles } from "../commands.ts";
import { DetailsNoDeps, ROOMY } from "./Details.ts";
import { DetailsMessage } from "./detailsModel.ts";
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

describe("Downloads: a torrent's files", () => {
  const add = (source: TorrentSource) => (server: Server) =>
    server.runtime.runPromise(
      Jobs.use((jobs) =>
        jobs.createTorrent({ source, chosen: null }, { createdBy: null, createdByKeyId: null }),
      ),
    );
  const series = { metainfo: TEST_TORRENT };
  const filesOf = (server: Server) =>
    Effect.promise(() =>
      server.runtime.runPromise(
        Effect.gen(function* () {
          const jobs = yield* Jobs;
          const [first] = yield* jobs.list;
          return (yield* jobs.torrent(first!.id)).chosen;
        }),
      ),
    );
  const open = (page: Parameters<Parameters<typeof play>[1]>[1], name: string) =>
    Effect.gen(function* () {
      yield* eventually(page.expect(row(name)).toExist());
      yield* page.fire(row(name), "dblclick");
      yield* page.click(tab("Files"));
    });
  const box = (name: string) => inPanel(role("checkbox", { name }));

  test("unticking files and applying it skips them; undo takes back what was not applied", () =>
    play({ prepare: async (server) => void (await add(series)(server)) }, (server, page) =>
      Effect.gen(function* () {
        yield* open(page, "A series");
        yield* eventually(page.expect(says("4 of 4 files")).toExist());
        yield* page.expect(inPanel(button("Apply"))).toBeAbsent();

        yield* page.click(box("Everything in Season 1"));
        yield* page.expect(says("Not applied yet: skips 2 files.")).toExist();
        yield* page.click(inPanel(button("Undo")));
        yield* page.expect(says("4 of 4 files")).toExist();
        yield* page.expect(says("Not applied yet")).toBeAbsent();

        yield* page.click(box("Episode 2.mkv"));
        // Another tab does not lose it.
        yield* page.click(tab("Progress"));
        yield* page.click(tab("Files"));
        yield* eventually(page.expect(says("Not applied yet: skips 1 file.")).toExist());
        yield* page.click(inPanel(button("Apply")));
        yield* eventually(page.expect(says("Not applied yet")).toBeAbsent());
        yield* page.expect(says("3 of 4 files")).toExist();
        expect(yield* filesOf(server)).toHaveLength(3);

        yield* page.click(box("Episode 2.mkv"));
        yield* page.expect(says("Not applied yet: downloads 1 more file.")).toExist();
        yield* page.click(inPanel(button("Apply")));
        yield* eventually(page.expect(says("Not applied yet")).toBeAbsent());
        expect(yield* filesOf(server)).toBeNull();
      }),
    ));

  test("none can't be applied, and a refusal says why and keeps the ticks", () =>
    play({ prepare: async (server) => void (await add(series)(server)) }, (server, page) =>
      Effect.gen(function* () {
        yield* open(page, "A series");
        yield* eventually(page.expect(box("All files")).toExist());
        yield* page.click(box("All files"));
        yield* page.expect(says("Tick at least one file.")).toExist();
        yield* page.expect(inPanel(button("Apply"))).toHaveAttribute("aria-disabled", "true");
        yield* page.click(box("Read me.txt"));
        const id = server.requests.find((one) => one.endsWith("/torrent"))!.split("/")[3]!;
        server.state.fail.set(`/api/jobs/${id}/files`, 500);
        yield* page.click(inPanel(button("Apply")));
        yield* eventually(page.expect(says("The server hit an unexpected error")).toExist());
        yield* page.expect(says("1 of 4 files")).toExist();
      }),
    ));

  test("a magnet link without its list says so, and other downloads have no such tab", () =>
    play(
      {
        jobs: EVERY_STATE,
        prepare: async (server) => void (await add({ magnet: SILENT_MAGNET })(server)),
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* open(page, "Forgotten");
          yield* eventually(page.expect(says("The list of files is not here yet.")).toExist());
          yield* page.fire(row("done.pdf"), "click", {});
          yield* page.expect(tab("Files")).toBeAbsent();
          yield* page.expect(tab("General")).toHaveAttribute("aria-selected", "true");
          yield* page.fire(row("Forgotten"), "click", {});
          yield* page.expect(tab("Files")).toHaveAttribute("aria-selected", "true");
        }),
    ));

  test("one that waits for peers says so in its row and its details", () =>
    play(
      {
        jobs: [
          job({
            id: "t",
            engine: "torrent",
            fileName: "Quiet",
            state: "downloading",
            waitingForPeers: true,
          }),
        ],
      },
      (_, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(row("Quiet")).toExist());
          yield* page.expect(inRow("Quiet", Locator.text("Waiting for peers"))).toExist();
          yield* page.expect(inRow("Quiet", Locator.text("Downloading"))).toBeAbsent();
          yield* page.fire(row("Quiet"), "dblclick");
          yield* page.expect(says("Peers are the people who share this torrent.")).toExist();
        }),
    ));

  test("the list of files is asked for again after the server failed to answer", () =>
    play({ prepare: async (server) => void (await add(series)(server)) }, (server, page) =>
      Effect.gen(function* () {
        const [first] = yield* Effect.promise(() =>
          server.runtime.runPromise(Jobs.use((jobs) => jobs.list)),
        );
        const path = `/api/jobs/${first!.id}/torrent`;
        server.state.fail.set(path, 500);
        yield* open(page, "A series");
        yield* eventually(page.expect(says("The server hit an unexpected error")).toExist());
        server.state.fail.delete(path);
        yield* eventually(page.expect(says("4 of 4 files")).toExist());
      }),
    ));

  test("a choice made on another page shows here too", () =>
    play({ prepare: async (server) => void (await add(series)(server)) }, (server, page) =>
      Effect.gen(function* () {
        yield* open(page, "A series");
        yield* eventually(page.expect(says("4 of 4 files")).toExist());
        yield* Effect.promise(() =>
          server.runtime.runPromise(
            Effect.gen(function* () {
              const jobs = yield* Jobs;
              const [first] = yield* jobs.list;
              yield* jobs.chooseFiles(first!.id, [1, 2]);
            }),
          ),
        );
        yield* eventually(page.expect(says("2 of 4 files")).toExist());
      }),
    ));

  const info = readTorrent(TEST_TORRENT);
  const scene = (state: "downloading" | "done") =>
    HtmlScene.make(DetailsNoDeps, {
      job: job({ id: "series", engine: "torrent", state }),
      gone: false,
      category: null,
      categories: null,
      source: null,
      actionError: null,
      layout: null,
    });

  test("once applied, the ticks follow the server again, and the search stays", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scene("downloading");
          s.click(role("tab", { name: "Files" }));
          const arrived = (chosen: ReadonlyArray<number> | null) =>
            s.loaded("arrived", { doneBytes: [0, 0, 0, 0], chosen });
          s.loaded("torrent", { info, chosen: null });
          arrived(null);
          s.type(role("searchbox", { name: "Find a file" }), "episode 1");
          const episode = role("checkbox", { name: "Episode 1.mkv" });
          s.click(episode);
          s.click(button("Apply"));
          s.resolve(ChooseFiles, DetailsMessage.AppliedFiles({ id: "series" }));
          // It was applied, but could not be read back: what was applied stays.
          const down = new ApiError({ status: 500, reason: "Down." });
          s.loadFailed("torrent", down);
          s.loadFailed("arrived", down);
          const chosen = Locator.attr("data-chosen");
          s.expect(chosen).toHaveText(/^3 of 4 files/);
          s.expect(Locator.text("Not applied yet", { exact: false })).toBeAbsent();
          arrived([2, 3, 4]);
          s.expect(chosen).toHaveText(/^3 of 4 files/);
          // Another tab of the browser took it back.
          arrived(null);
          s.expect(chosen).toHaveText(/^4 of 4 files/);
          s.expect(Locator.text("Not applied yet", { exact: false })).toBeAbsent();
          s.expect(role("searchbox", { name: "Find a file" })).toHaveValue("episode 1");

          // Finished before it was applied: what was downloaded shows, not the tick.
          s.click(episode);
          s.expect(chosen).toHaveText(/^3 of 4 files/);
          s.props((props) => ({ ...props, job: { ...props.job!, state: "done" } }));
          s.expect(chosen).toHaveText(/^4 of 4 files/);
          // It is asked once more, as it may have been changed elsewhere just before.
          arrived([1]);
          s.expect(chosen).toHaveText(/^1 of 4 files/);
          s.expect(role("searchbox", { name: "Find a file" })).toHaveValue("episode 1");
        }),
      ),
    ));

  test("what the server says of a finished torrent counts, not a late answer to Apply", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scene("downloading");
          s.click(role("tab", { name: "Files" }));
          s.loaded("torrent", { info, chosen: null });
          s.loaded("arrived", { doneBytes: [], chosen: null });
          s.click(role("checkbox", { name: "Episode 1.mkv" }));
          s.click(button("Apply"));
          // Another page took it back, and it finished, before this page was told.
          s.props((props) => ({ ...props, job: { ...props.job!, state: "done" } }));
          s.loaded("arrived", { doneBytes: [], chosen: null });
          s.resolve(ChooseFiles, DetailsMessage.AppliedFiles({ id: "series" }));
          s.waitExpired(ChooseFiles);
          s.expect(Locator.attr("data-chosen")).toHaveText(/^4 of 4 files/);
        }),
      ),
    ));

  test("a finished torrent is asked about again after the server failed to answer", () =>
    play(
      {
        jobs: [job({ id: "over", engine: "torrent", fileName: "Over", state: "done" })],
        prepare: async (server) => void server.state.fail.set("/api/jobs/over/files", 500),
      },
      (server, page) =>
        Effect.gen(function* () {
          yield* open(page, "Over");
          yield* eventually(
            Effect.sync(() => expect(asked(server, "/over/files")).toBeGreaterThan(1)),
          );
        }),
    ));

  test("a finished torrent shows its files, and they can't be changed", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* scene("done");
          s.click(role("tab", { name: "Files" }));
          s.loaded("torrent", { info, chosen: [1] });
          s.keepPending("arrived");
          s.expect(Locator.text("Ticked files were downloaded")).toExist();
          s.expect(Locator.attr("data-chosen")).toHaveText("1 of 4 files · 400 KB");
          s.expect(role("checkbox", { name: "Episode 1.mkv" })).toHaveAttribute("disabled", "");
          const statuses = () =>
            Locator.all(s.root, Locator.className("file-status")).map(Locator.textOf);
          // Its folder, itself, and what was skipped.
          expect(statuses()).toEqual([
            "Downloaded",
            "Downloaded",
            "Skipped",
            "Skipped",
            "Skipped",
            "Skipped",
          ]);
          // It can still be searched.
          s.type(role("searchbox", { name: "Find a file" }), "srt");
          s.expect(role("checkbox", { name: "Episode 1.mkv" })).toBeAbsent();
        }),
      ),
    ));
});
