/** The details of a torrent: who it exchanges data with, its trackers, and its upload. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { Job } from "../../../domain/Job.ts";
import type { Peer } from "../../../domain/Torrent.ts";
import { Jobs } from "../../../server/ports/Jobs.ts";
import { TEST_PEERS, TEST_TORRENT } from "../../../server/torrents/fakeTorrents.testing.ts";
import { eventually, job } from "../../testing.ts";
import { RestartTorrent, SetTrackers } from "../commands.ts";
import { button, menuItem, more, play, role, row } from "../testing.ts";
import { uploadedWords } from "../views/DetailsTabs.ts";
import { trackerLines } from "../views/TrackersTab.ts";
import { SpeedChart } from "./SpeedChart.ts";
import { Swarm, SwarmEvents } from "./Swarm.ts";
import { DetailsNoDeps } from "./Details.ts";
import { DetailsEvents, DetailsMessage } from "./detailsModel.ts";

const text = (words: string) => Locator.text(words, { exact: false });
const tab = (name: string) => role("tab", { name });

const scene = (fields: Partial<Job> = {}) =>
  HtmlScene.make(DetailsNoDeps, {
    job: job({ id: "series", engine: "torrent", state: "downloading", ...fields }),
    gone: false,
    category: null,
    categories: null,
    source: null,
    actionError: null,
    layout: null,
  });
type Scene = Effect.Success<ReturnType<typeof scene>>;
const run = (fields: Partial<Job>, steps: (s: Scene) => void) =>
  Effect.runPromise(Effect.scoped(Effect.map(scene(fields), steps)));

describe("the peers of a torrent", () => {
  const tip = Locator.className("swarm-tip");
  const peerRow = (address: string) =>
    Locator.and(
      role("row"),
      Locator.make(address, (root) =>
        Locator.all(root, role("row")).filter((one) => Locator.textOf(one).startsWith(address)),
      ),
    );
  const picture = (
    props: Partial<{ peers: ReadonlyArray<Peer>; still: boolean }>,
    steps: (s: Effect.Success<ReturnType<typeof swarm>>) => void,
  ) => Effect.runPromise(Effect.scoped(Effect.map(swarm(props), steps)));
  const swarm = (props: Partial<{ peers: ReadonlyArray<Peer>; still: boolean }>) =>
    HtmlScene.make(Swarm, { peers: TEST_PEERS, share: 0.62, still: false, ...props });

  test("are listed busiest first, and pointing at one shows it in the picture too", () =>
    picture({}, (s) => {
      expect(Locator.all(s.root, role("row")).slice(1).map(Locator.textOf)).toEqual([
        expect.stringMatching(
          /^203\.0\.113\.7:6881qBittorrent 5\.1\.0qBittorrent 5\.1\.0100%1\.9 MiB\/s.*Nothing$/,
        ),
        expect.stringMatching(/^203\.0\.113\.8:51413UnknownUnknown25%.*Nothing293\.0 KiB\/s$/),
      ]);
      s.expect(Locator.className("swarm-stage")).toHaveText("You62%");
      s.fire(peerRow("203.0.113.8"), "pointerenter", {});
      s.expect(peerRow("203.0.113.8")).toHaveAttribute("data-pointed", "");
      s.expect(tip).toHaveText("203.0.113.8:51413 · has 25%");
      s.fire(peerRow("203.0.113.8"), "pointerleave", {});
      s.expect(tip).toBeAbsent();
    }));

  test("the picture can be stopped, and played again", async () => {
    await picture({}, (s) => {
      s.click(button("Pause the picture"));
      s.emitted(SwarmEvents.ChangedMotion({ still: true }));
    });
    await picture({ still: true }, (s) => {
      s.expect(Locator.attr("data-still")).toExist();
      s.click(button("Play the picture"));
      s.emitted(SwarmEvents.ChangedMotion({ still: false }));
    });
  });

  test("very many are all listed, and the picture says it has only some", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      ...TEST_PEERS[0]!,
      address: `203.0.113.${i}:1`,
    }));
    return picture({ peers: many }, (s) => {
      s.expect(text("Drawn: the 40 busiest of 60 peers")).toExist();
      expect(Locator.all(s.root, role("row"))).toHaveLength(61);
    });
  });

  test("nobody yet has nothing to pause", () =>
    picture({ peers: [] }, (s) => {
      s.expect(text("Hoard keeps looking")).toExist();
      s.expect(button("Pause the picture")).toBeAbsent();
    }));

  test("are not asked for once nobody can be connected", async () => {
    await run({ state: "done" }, (s) => {
      s.click(tab("Peers"));
      s.expect(text("is finished and is not uploaded")).toExist();
    });
    await run({ state: "paused" }, (s) => {
      s.click(tab("Peers"));
      s.expect(text("does not run now")).toExist();
    });
  });

  test("are nothing a plain download has", () =>
    run({ engine: "aria2" }, (s) => {
      s.expect(tab("Speed")).toExist();
      s.expect(tab("Peers")).toBeAbsent();
      s.expect(tab("Trackers")).toBeAbsent();
    }));
});

describe("the trackers of a torrent", () => {
  const OWN = "http://tracker.test/announce";
  const box = role("textbox", { name: "Trackers, one on each line" });
  const question = role("dialog", { name: "Restart this torrent now?" });

  test("are saved, and a torrent that runs is asked about a restart", () =>
    run({}, (s) => {
      s.click(tab("Trackers"));
      s.loaded("trackers", { trackers: [OWN], changed: false });
      s.expect(box).toHaveValue(OWN);
      s.expect(button("Use the torrent's own")).toBeAbsent();
      s.type(box, `${OWN}\n\n udp://new.test:80 \n`);
      s.click(button("Save"));
      s.resolve(SetTrackers, DetailsMessage.SavedTrackers({ id: "series" }));
      s.loaded("trackers", { trackers: [OWN, "udp://new.test:80"], changed: true });
      s.expect(question).toExist();
      s.click(button("Restart now"));
      s.resolve(RestartTorrent, DetailsMessage.FailedRestart({ id: "series", reason: "Busy." }));
      s.expect(Locator.inside(question, text("Busy."))).toExist();
      s.click(button("Restart now"));
      s.resolve(RestartTorrent, DetailsMessage.RestartedTorrent());
      s.expect(question).toBeAbsent();
      s.expect(box).toHaveValue(`${OWN}\nudp://new.test:80`);
      s.expect(button("Use the torrent's own")).toExist();
    }));

  test("of one that waits are saved without a question, and a refusal keeps what was typed", () =>
    run({ state: "paused" }, (s) => {
      s.click(tab("Trackers"));
      s.loaded("trackers", { trackers: [OWN], changed: false });
      s.type(box, "nonsense");
      s.click(button("Save"));
      s.resolve(SetTrackers, DetailsMessage.FailedTrackers({ id: "series", reason: "No." }));
      s.loaded("trackers", { trackers: [OWN], changed: false });
      s.expect(text("No.")).toExist();
      s.expect(box).toHaveValue("nonsense");
      s.click(button("Undo"));
      s.expect(box).toHaveValue(OWN);
      s.type(box, "udp://new.test:80");
      s.click(button("Save"));
      s.resolve(SetTrackers, DetailsMessage.SavedTrackers({ id: "series" }));
      s.loaded("trackers", { trackers: ["udp://new.test:80"], changed: true });
      s.expect(Locator.text("Saved.")).toExist();
      s.expect(question).toBeAbsent();
    }));

  test("typed for one torrent stay when those of another are refused", () =>
    run({ state: "paused" }, (s) => {
      s.click(tab("Trackers"));
      s.loaded("trackers", { trackers: [OWN], changed: false });
      s.type(box, "udp://new.test:80");
      s.click(button("Save"));
      s.resolve(SetTrackers, DetailsMessage.FailedTrackers({ id: "another", reason: "No." }));
      s.loaded("trackers", { trackers: [OWN], changed: false });
      s.expect(box).toHaveValue("udp://new.test:80");
      s.expect(text("No.")).toBeAbsent();
    }));

  test("of a finished one can only be read", () =>
    run({ state: "done" }, (s) => {
      s.click(tab("Trackers"));
      s.loaded("trackers", { trackers: [OWN], changed: false });
      s.expect(Locator.text(OWN)).toExist();
      s.expect(box).toBeAbsent();
    }));

  test("reach the server and come back", () =>
    play(
      {
        prepare: async (server) =>
          void (await server.runtime.runPromise(
            Jobs.use((jobs) =>
              jobs.createTorrent(
                { source: { metainfo: TEST_TORRENT }, chosen: null },
                { createdBy: null, createdByKeyId: null },
              ),
            ),
          )),
      },
      (server, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(row("A series")).toExist());
          yield* page.fire(row("A series"), "dblclick");
          yield* page.click(tab("Trackers"));
          yield* eventually(page.expect(box).toHaveValue(OWN));
          yield* page.type(box, "tracker.test");
          yield* page.click(button("Save"));
          yield* eventually(page.expect(text("Not a tracker's address: tracker.test")).toExist());
          yield* page.type(box, "udp://new.test:80");
          yield* page.click(button("Save"));
          yield* eventually(page.expect(button("Use the torrent's own")).toExist());
          yield* page.expect(box).toHaveValue("udp://new.test:80");
          yield* page.click(button("Use the torrent's own"));
          yield* eventually(page.expect(box).toHaveValue(OWN));
          expect(server.requests.filter((one) => one.startsWith("PUT"))).toHaveLength(3);
        }),
    ));

  test("are read line by line", () => {
    expect(trackerLines(" a \r\n\n b")).toEqual(["a", "b"]);
  });
});

describe("the upload of a finished torrent", () => {
  const uploading: Partial<Job> = {
    state: "done",
    sizeBytes: 1024 ** 3,
    uploading: true,
    uploadedBytes: 512 * 1024 ** 2,
    uploadBps: 2 * 1024 ** 2,
  };

  test("shows its amount, ratio and speed, and can be stopped", () =>
    run(uploading, (s) => {
      s.expect(text("Uploading")).toExist();
      s.expect(text("512.0 MiB (ratio 0.50)")).toExist();
      s.expect(text("2.0 MiB/s")).toExist();
      s.click(button("Stop uploading"));
      s.emitted(DetailsEvents.StoppedUpload({ id: "series" }));
    }));

  test("has a line of its own in the graph of the speed", () => {
    const facts = { stepMs: 1000, peakBps: 4096, averageBps: 2048 };
    const speed = {
      ...facts,
      points: [4096, 4096],
      activeMs: 2000,
      upload: { ...facts, points: [0, 1024, 2048, 1024], activeMs: 4000 },
    };
    const graph = role("slider", { name: "Download and upload speed over time" });
    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(SpeedChart, { speed });
          s.expect(graph).toHaveAttribute("aria-valuetext", /^1\.0 KiB\/s up after 4s$/);
          s.keydown(graph, "Home");
          s.expect(graph).toHaveAttribute(
            "aria-valuetext",
            /^4\.0 KiB\/s down, 0 B\/s up after 1s$/,
          );
          const details = yield* scene(uploading);
          details.click(tab("Speed"));
          details.loaded("speed", speed);
          details.expect(text("Highest upload")).toExist();
        }),
      ),
    );
  });

  test("is marked in the list, and its menu stops it", () =>
    play(
      { jobs: [job({ id: "up", engine: "torrent", fileName: "Pack", ...uploading })] },
      (server, page) =>
        Effect.gen(function* () {
          yield* eventually(page.expect(row("Pack")).toHaveText(/Uploading/));
          yield* page.click(more("Pack"));
          yield* page.click(menuItem("Pack", "Stop uploading"));
          yield* eventually(page.expect(row("Pack")).toHaveText(/Done/));
          expect(server.requests).toContain("POST /api/jobs/up/stop-upload");
        }),
    ));

  test("that cannot be stopped says so inside a phone's details", () => {
    const jobs = [
      job({ id: "up", engine: "torrent", fileName: "Pack", ...uploading }),
      job({ id: "other", fileName: "other.pdf", state: "done" }),
    ];
    return play({ jobs, phone: true }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(more("Pack")).toExist());
        yield* page.click(more("Pack"));
        yield* page.click(menuItem("Pack", "Details…"));
        const dialog = role("dialog", { name: "Download details" });
        yield* eventually(page.expect(dialog).toExist());
        server.state.fail.set("/api/jobs/up/stop-upload", 500);
        yield* page.click(Locator.inside(dialog, button("Stop uploading")));
        yield* eventually(page.expect(Locator.inside(dialog, role("alert"))).toExist());
        yield* page.click(Locator.inside(dialog, button("Done")));
        yield* page.click(more("other.pdf"));
        yield* page.click(menuItem("other.pdf", "Details…"));
        yield* page.expect(dialog).toExist();
        yield* page.expect(Locator.inside(dialog, role("alert"))).toBeAbsent();
      }),
    );
  });

  test("shares the time it is read at with a much shorter download", () => {
    const speed = {
      stepMs: 1000,
      points: [4096],
      peakBps: 4096,
      averageBps: 4096,
      activeMs: 1000,
      upload: {
        stepMs: 4000,
        points: [1024, 2048],
        peakBps: 2048,
        averageBps: 1536,
        activeMs: 8000,
      },
    };
    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const s = yield* HtmlScene.make(SpeedChart, { speed });
          const graph = role("slider");
          s.keydown(graph, "Home");
          // The download was over by then.
          s.expect(graph).toHaveAttribute("aria-valuetext", /^1\.0 KiB\/s up after 4s$/);
        }),
      ),
    );
  });

  test("is told in words only once something was sent", () => {
    expect(uploadedWords({ sizeBytes: 100 })).toBeNull();
    expect(uploadedWords({ sizeBytes: 100, uploading: true })).toBe("0 B (ratio 0.00)");
    expect(uploadedWords({ sizeBytes: null, uploadedBytes: 100 })).toBe("100 B");
  });
});
