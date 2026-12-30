import { describe, expect, test } from "bun:test";
import { Effect, Fiber, Layer, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { Job } from "../../../domain/Job.ts";
import type { Features } from "../../shared/featureModel.ts";
import { testBrowser } from "../../testing.ts";
import { following, Removed } from "../services/watchJob.ts";
import {
  AfterFinish,
  ControlJob,
  JobProgressNoDeps,
  ProgressEvents,
  ProgressMessage,
} from "./JobProgress.ts";

const downloading: Job = {
  id: "j1",
  url: "https://a.example/big.iso",
  engine: "aria2",
  media: null,
  fileName: "big.iso",
  state: "downloading",
  category: "compressed",
  folder: "",
  sizeBytes: 4 * 1024 * 1024,
  doneBytes: 1024 * 1024,
  speedBps: 1024 * 1024,
  error: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  createdBy: "laptop",
  createdByKeyId: 1,
  finishedAt: null,
  queuePosition: 1,
};

const role = HtmlLocator.role;
const bar = role("progressbar", { name: "Download progress" });
const button = (name: string) => role("button", { name });

/** The view of a watched job, with no server. */
const scene = Effect.fn("scene")(function* (
  job: Job,
  polling: string | null = null,
  removed = false,
) {
  const s = yield* HtmlScene.make(JobProgressNoDeps, { id: job.id, notice: null, already: false });
  s.loaded("watch", removed ? Removed.make({ job }) : following(job, polling));
  return s;
});

const run = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

describe("JobProgress", () => {
  test("shows progress, size, speed and time left", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene(downloading);
        s.expect(role("status"))
          .toHaveText("Downloading")
          .expect(bar)
          .toHaveAttributes({ "aria-valuenow": "25", "aria-valuemin": "0", "aria-valuemax": "100" })
          .expect(Locator.text("1.0 MiB of 4.0 MiB"))
          .toExist()
          .expect(Locator.text("1.0 MiB/s"))
          .toExist()
          .expect(button("Pause"))
          .toExist()
          .expect(button("Remove"))
          .toExist()
          .expect(button("Resume"))
          .toBeAbsent()
          .expect(Locator.text("every second"))
          .toBeAbsent();
      }),
    ));

  test("a torrent nobody sends anything says that it waits, and what for", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene({
          ...downloading,
          engine: "torrent",
          speedBps: 0,
          waitingForPeers: true,
        });
        s.expect(role("status")).toHaveText("Waiting for peers");
        s.expect(Locator.text("Peers are the people who share this torrent.")).toExist();
        s.expect(button("Pause")).toExist();
      }),
    ));

  test("shows which blocks of the file have arrived, once its size is known", () =>
    run(
      Effect.gen(function* () {
        const map = Locator.className("block-map");
        const parts = yield* scene({ ...downloading, pieces: "f0ff" });
        parts.expect(map).toHaveAttribute("aria-label", "3 of 4 blocks have arrived");
        // Folded away until asked for.
        const fold = Locator.tag("details");
        parts.expect(fold).toHaveAttribute("open", false);
        parts.expect(Locator.inside(fold, map)).toExist();
        parts.expect(Locator.inside(fold, Locator.text("Blocks: 3 of 4"))).toExist();
        const unknown = yield* scene({ ...downloading, sizeBytes: null });
        unknown.expect(map).toBeAbsent();
      }),
    ));

  test("leaves the bar indeterminate while the size is unknown", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene({ ...downloading, sizeBytes: null });
        s.expect(bar).toHaveAttributes({ "aria-valuenow": false, "data-indeterminate": "" });
      }),
    ));

  test("a moving bar of unknown size has no value, and a still one starts at 0", () =>
    run(
      Effect.gen(function* () {
        const moving = yield* scene({ ...downloading, sizeBytes: null });
        moving.expect(bar).toHaveAttributes({
          "aria-valuenow": false,
          "data-state": "downloading",
        });

        const queued = yield* scene({ ...downloading, state: "queued", sizeBytes: null });
        queued.expect(bar).toHaveAttributes({
          "aria-valuenow": "0",
          "data-indeterminate": false,
          "data-state": "queued",
        });
      }),
    ));

  test("the controls have an icon, and Remove its name alone as a tooltip", () =>
    run(
      Effect.gen(function* () {
        const running = yield* scene(downloading);
        for (const name of ["Pause", "Remove"]) {
          running
            .expect(button(name))
            .toHaveAttributes({ type: "button" })
            .expect(Locator.inside(button(name), Locator.tag("svg")))
            .toExist();
        }
        running.expect(button("Pause")).toHaveText("Pause");
        running.expect(button("Remove")).toHaveAttributes({ title: "Remove" });
        const paused = yield* scene({ ...downloading, state: "paused" });
        paused
          .expect(button("Resume"))
          .toHaveText("Resume")
          .expect(Locator.inside(button("Resume"), Locator.tag("svg")))
          .toExist();
      }),
    ));

  test("says why it polls", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene(downloading, "No live events arrived");
        s.expect(Locator.text("Updating every second. No live events arrived.")).toExist();
      }),
    ));

  test("offers resume for a paused job and nothing for a finished one", () =>
    run(
      Effect.gen(function* () {
        const paused = yield* scene({ ...downloading, state: "paused" });
        paused.expect(button("Resume")).toExist().expect(button("Pause")).toBeAbsent();

        const failed = yield* scene({
          ...downloading,
          state: "failed",
          error: "404 from the site",
        });
        failed
          .expect(role("alert"))
          .toHaveText("404 from the site")
          .expect(button("Remove"))
          .toBeAbsent()
          .resolve(AfterFinish, ProgressMessage.CompletedAfterFinish());
      }),
    ));

  test("a removed job says so, with its last name and nothing to control", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene(downloading, null, true);
        s.expect(role("status"))
          .toHaveText("Removed")
          .expect(Locator.text("big.iso"))
          .toExist()
          .expect(Locator.text("This download was removed from Hoard."))
          .toExist()
          .expect(role("alert"))
          .toBeAbsent()
          .expect(bar)
          .toBeAbsent()
          .expect(button("Pause"))
          .toBeAbsent()
          .expect(button("Remove"))
          .toBeAbsent();
      }),
    ));

  test("sends a change once and shows why it was refused", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene(downloading);
        s.click(button("Pause"))
          .expectExact(ControlJob)
          .expect(button("Remove"))
          .toBeDisabled()
          .resolve(ControlJob, ProgressMessage.FailedControlJob({ reason: "Not possible" }))
          .expect(role("alert"))
          .toHaveText("Not possible");
      }),
    ));

  test("a job never seen before it was removed shows as removed, not as an error", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(JobProgressNoDeps, {
          id: "j1",
          notice: null,
          already: false,
        });
        s.loaded("watch", Removed.make({ job: null }));
        s.expect(role("status"))
          .toHaveText("Removed")
          .expect(Locator.text("big.iso"))
          .toBeAbsent()
          .expect(Locator.text("removed from Hoard"))
          .toExist()
          .expect(role("alert"))
          .toBeAbsent()
          .expect(bar)
          .toBeAbsent()
          .expect(button("Pause"))
          .toBeAbsent();
      }),
    ));

  test("offers the dashboard in the header, and no second download of its own link", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene(downloading);
        s.expect(button("Dashboard")).toExist();
        s.expect(button("Download again anyway")).toBeAbsent();
      }),
    ));

  test("a link that was in the list can be sent again, also once that one failed", () =>
    run(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(JobProgressNoDeps, {
          id: downloading.id,
          notice: null,
          already: true,
        });
        s.loaded("watch", following({ ...downloading, state: "failed" }, null));
        s.resolve(AfterFinish, ProgressMessage.CompletedAfterFinish());
        s.click(button("Download again anyway"));
        s.emitted(ProgressEvents.AskedAgain());
      }),
    ));
});

describe("After a download ended", () => {
  /** What the browser did, half a second and then two seconds after the window heard of the end. */
  const after = (
    features: Partial<Features>,
    end: { readonly done: boolean; readonly stay?: boolean; readonly told?: boolean },
  ) => {
    const { layer, state } = testBrowser({ features });
    return Effect.runPromise(
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(
          AfterFinish.make({ name: "big.iso", stay: false, told: false, ...end }).effect,
        );
        yield* TestClock.adjust("500 millis");
        const early = state.closed;
        yield* TestClock.adjust("1500 millis");
        yield* Fiber.join(running);
        return { early, closed: state.closed, notified: state.notified };
      }).pipe(
        Effect.provide(
          AfterFinish.layer.pipe(Layer.provide(layer), Layer.provideMerge(TestClock.layer())),
        ),
      ),
    );
  };

  test("nothing, unless it was chosen", async () => {
    expect(await after({}, { done: true })).toEqual({ early: false, closed: false, notified: [] });
  });

  test("the window closes, once Done could be read", async () => {
    const { early, closed } = await after({ closeWhenDone: true }, { done: true });
    expect({ early, closed }).toEqual({ early: false, closed: true });
  });

  test("a failed one stays open, and so does one with something to read", async () => {
    expect((await after({ closeWhenDone: true }, { done: false })).closed).toBe(false);
    expect((await after({ closeWhenDone: true }, { done: true, stay: true })).closed).toBe(false);
  });

  test("a notification says how it ended", async () => {
    expect((await after({ notify: true }, { done: true, told: true })).notified).toEqual([]);
    expect((await after({ notify: true }, { done: true })).notified).toEqual([
      "Download finished: big.iso",
    ]);
    expect((await after({ notify: true }, { done: false })).notified).toEqual([
      "Download failed: big.iso",
    ]);
  });

  test("a window for a link to be sent again stays open", () =>
    run(
      Effect.gen(function* () {
        for (const already of [true, false]) {
          const s = yield* HtmlScene.make(JobProgressNoDeps, {
            id: downloading.id,
            notice: null,
            already,
          });
          s.loaded("watch", following({ ...downloading, state: "done" }, null));
          s.expectExact(
            AfterFinish.make({ name: "big.iso", done: true, stay: already, told: false }),
          );
          s.resolve(AfterFinish, ProgressMessage.CompletedAfterFinish());
        }
      }),
    ));

  test("a torrent file asks to be opened, and the window closes only once it is not", () =>
    run(
      Effect.gen(function* () {
        const name = "series.torrent";
        const finished = { name, done: true };
        const s = yield* scene({ ...downloading, fileName: name });
        s.expect(Locator.text("Open this torrent?")).toBeAbsent();
        s.loaded("watch", following({ ...downloading, fileName: name, state: "done" }, null))
          .expectExact(AfterFinish.make({ ...finished, stay: true, told: false }))
          .resolve(AfterFinish, ProgressMessage.CompletedAfterFinish());
        s.expect(Locator.text("Open this torrent?")).toExist();
        s.click(button("Open"));
        s.emitted(ProgressEvents.AskedOpen({ jobId: "j1", url: downloading.url, name }));
        s.click(button("Not now"));
        s.expect(Locator.text("Open this torrent?")).toBeAbsent();
        s.resolve(HtmlCommand.Focus, { found: true });
        s.expectExact(AfterFinish.make({ ...finished, stay: false, told: true }));
        s.resolve(AfterFinish, ProgressMessage.CompletedAfterFinish());
      }),
    ));

  test("it is acted on once, however often the server says so", () =>
    run(
      Effect.gen(function* () {
        const s = yield* scene(downloading);
        const done: Job = { ...downloading, state: "done" };
        s.loaded("watch", following(done, null))
          .expectExact(AfterFinish)
          .resolve(AfterFinish, ProgressMessage.CompletedAfterFinish())
          .loaded("watch", following({ ...done, speedBps: 0 }, null))
          .expectExact();
      }),
    ));
});
