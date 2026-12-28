/** The downloads page: selecting rows by click and key, and the right-click menu. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Locator } from "effect/ui/testing";

import { Jobs } from "../../../server/ports/Jobs.ts";
import { EVERY_STATE, eventually } from "../../testing.ts";
import { button, inRow, jobRows, order, play, removeDialog, role, row, tick } from "../testing.ts";

const list = role("region", { name: "All downloads" });
const selected = Locator.and(jobRows, Locator.attr("data-selected"));
const details = role("region", { name: "Download details" });
const pointer = Locator.className("menu-at-pointer");
const inMenu = (name: string) => Locator.inside(pointer, button(name));
const RIGHT = { button: 2, x: 200, y: 120 };

describe("Downloads: selecting by click", () => {
  test("a click selects one row, Ctrl adds or takes one, Shift takes all between", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        const ids = order(page);
        const at = (i: number) => Locator.attr("data-id", ids[i]);
        yield* page.fire(at(1), "click", {});
        yield* page.expect(selected).toHaveCount(1);
        yield* page.fire(at(3), "click", { shift: true });
        yield* page.expect(selected).toHaveCount(3);
        yield* page.fire(at(2), "click", { ctrl: true });
        yield* page.expect(selected).toHaveCount(2);
        yield* page.expect(at(2)).toHaveAttribute("data-selected", false);
        yield* page.fire(at(4), "click", {});
        yield* page.expect(selected).toHaveCount(1);
        yield* page.expect(at(4)).toHaveAttribute("data-selected", "");
      }),
    ));

  test("a row's buttons and tick box do not select it alone", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(tick("done.pdf"));
        yield* page.click(tick("queued.zip"));
        yield* page.expect(selected).toHaveCount(2);
        yield* page.click(button("Pause ubuntu.iso"));
        yield* page.expect(selected).toHaveCount(2);
      }),
    ));
});

describe("Downloads: keys", () => {
  test("a range started with nothing selected grows from where it started", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        const ids = order(page);
        yield* page.fire(Locator.attr("data-id", ids[1]), "click", { shift: true });
        yield* page.expect(selected).toHaveCount(1);
        yield* page.fire(Locator.attr("data-id", ids[3]), "click", { shift: true });
        yield* page.expect(selected).toHaveCount(3);
        yield* page.keydown(list, "ArrowDown", { shift: true });
        yield* page.expect(selected).toHaveCount(4);
      }),
    ));

  test("arrows move the selection, Shift grows it, Escape clears it", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        const ids = order(page);
        const at = (i: number) => Locator.attr("data-id", ids[i]);
        yield* page.keydown(list, "ArrowDown");
        yield* page.expect(at(0)).toHaveAttribute("data-selected", "");
        yield* page.keydown(list, "ArrowDown");
        yield* page.keydown(list, "ArrowDown", { shift: true });
        yield* page.expect(selected).toHaveCount(2);
        yield* page.expect(at(0)).toHaveAttribute("data-selected", false);
        yield* page.keydown(list, "End");
        yield* page.expect(at(4)).toHaveAttribute("data-selected", "");
        yield* page.keydown(list, "a", { ctrl: true });
        yield* page.expect(selected).toHaveCount(5);
        yield* page.keydown(list, "Escape");
        yield* page.expect(selected).toBeAbsent();
      }),
    ));

  test("Enter opens the details, Space pauses, Delete asks first", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.fire(row("queued.zip"), "click", {});
        yield* page.keydown(list, "Enter");
        yield* page.expect(details).toExist();
        // It follows the list's cursor.
        yield* page.expect(Locator.inside(details, Locator.text("queued.zip"))).toExist();
        yield* page.keydown(list, "ArrowDown");
        yield* page.expect(Locator.inside(details, Locator.text("queued.zip"))).toBeAbsent();
        yield* page.keydown(list, "ArrowUp");
        yield* page.expect(Locator.inside(details, Locator.text("queued.zip"))).toExist();

        yield* page.keydown(list, " ");
        yield* eventually(page.expect(inRow("queued.zip", Locator.text("Paused"))).toExist());
        expect(server.requests).toContain("POST /api/jobs/queued/pause");

        yield* page.keydown(list, "Delete");
        yield* page.expect(role("dialog", { name: /^Remove/ })).toExist();
        expect(server.requests.some((one) => one.startsWith("DELETE"))).toBe(false);
      }),
    ));

  test("Delete on a tick box asks for every ticked row; Space there only ticks", () =>
    play({ jobs: EVERY_STATE }, (server, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(tick("done.pdf"));
        yield* page.click(tick("queued.zip"));
        yield* page.keydown(tick("queued.zip"), " ");
        yield* page.expectIgnored();
        expect(server.requests.some((one) => one.endsWith("/pause"))).toBe(false);
        yield* page.keydown(tick("queued.zip"), "Delete");
        yield* page.expect(removeDialog("Remove 2 selected downloads?")).toExist();
      }),
    ));
});

describe("Downloads: the right-click menu", () => {
  test("selects the row it is on, and offers what the row's own menu does", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(tick("done.pdf"));
        yield* page.fire(row("queued.zip"), "pointerup", RIGHT);
        yield* page.expect(selected).toHaveCount(1);
        yield* page.expect(row("queued.zip")).toHaveAttribute("data-selected", "");
        yield* page.expect(inMenu("Pause")).toExist();
        yield* page.click(inMenu("Details…"));
        yield* page.expect(details).toExist();
        yield* page.expect(pointer).toBeAbsent();
      }),
    ));

  test("on one of several selected rows it acts on them all", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(tick("done.pdf"));
        yield* page.click(tick("queued.zip"));
        yield* page.fire(row("queued.zip"), "pointerup", RIGHT);
        yield* page.expect(selected).toHaveCount(2);
        yield* page.click(inMenu("Remove selected…"));
        yield* page.expect(removeDialog("Remove 2 selected downloads?")).toExist();
      }),
    ));

  test("keys work again once the menu's download has left the view", () =>
    play({ jobs: EVERY_STATE, view: "unfinished" }, (server, page) =>
      Effect.gen(function* () {
        const region = role("region", { name: "Unfinished" });
        yield* eventually(page.expect(row("queued.zip")).toExist());
        yield* page.fire(row("queued.zip"), "pointerup", RIGHT);
        yield* page.expect(pointer).toExist();
        yield* Effect.promise(() =>
          server.runtime.runPromise(
            Jobs.use((jobs) => jobs.remove("queued", { deleteFile: false })),
          ),
        );
        yield* eventually(page.expect(pointer).toBeAbsent());
        yield* page.keydown(region, "ArrowDown");
        yield* page.expect(selected).toHaveCount(1);
        yield* page.expect(pointer).toBeAbsent();
      }),
    ));

  test("a left click opens no menu", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.fire(row("queued.zip"), "pointerup", { ...RIGHT, button: 0 });
        yield* page.expectIgnored();
        yield* page.expect(pointer).toBeAbsent();
      }),
    ));
});
