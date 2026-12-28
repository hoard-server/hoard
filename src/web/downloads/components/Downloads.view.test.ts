/** The downloads page: the View panel, and the columns' own heads. */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { EVERY_STATE, eventually } from "../../testing.ts";
import {
  button,
  currentRoute,
  inRow,
  jobRows,
  order,
  play,
  playApp,
  role,
  textOfNode,
} from "../testing.ts";
import { DEFAULT_LIST } from "../listLayout.ts";
import { INITIAL, withList } from "./model.ts";
import { COLUMN_DRAG } from "./TableHead.ts";

const view = button("View");
const box = (name: string) => role("checkbox", { name });
const head = (name: string) => role("columnheader", { name });
const edge = (name: string) => role("separator", { name: `Width of ${name}` });
const said = (text: string) => Locator.text(text);

/** The heads between the name and the buttons. */
const heads = (page: { readonly root: { readonly container: Parameters<typeof textOfNode>[0] } }) =>
  Locator.all(page.root.container, HtmlLocator.role("columnheader"))
    .map((node) => (node._tag === "Text" ? "" : (node.attrs["aria-label"] ?? "")))
    .filter((label) => label !== "");

const SHOWN = ["Size", "Status", "Percentage", "Progress", "Speed", "Time left", "Added"];

describe("Downloads: the View panel", () => {
  test("shows and hides columns, and puts them back", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        expect(heads(page)).toEqual(SHOWN);
        yield* page.click(view);
        yield* page.expect(view).toHaveAttribute("aria-expanded", "true");
        yield* page.click(box("Site"));
        yield* page.click(box("Downloaded by"));
        yield* page.click(box("Speed"));
        expect(heads(page)).toEqual([
          ...SHOWN.filter((name) => name !== "Speed"),
          "Site",
          "Downloaded by",
        ]);
        yield* page.expect(inRow("ubuntu.iso", Locator.text("aria2"))).toExist();
        // Chosen columns stay on a narrow window.
        yield* page.expect(role("table")).toHaveAttribute("data-own", "");
        yield* page.click(button("Reset columns"));
        expect(heads(page)).toEqual(SHOWN);
        yield* page.expect(role("table")).toHaveAttribute("data-own", false);
      }),
    ));

  test("moves a column with the arrows and by dragging, and says where it went", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(view);
        yield* page.click(button("Move Status earlier"));
        yield* page.expect(said("Status, column 2 of 12.")).toExist();
        yield* page.click(button("Move Status earlier"));
        expect(heads(page).slice(0, 2)).toEqual(["Status", "Size"]);
        yield* page.expect(button("Move Status earlier")).toHaveAttribute("aria-disabled", "true");
        // By its handle, onto the first one.
        const line = (key: string) => Locator.attr("data-column", key);
        yield* page.fire(
          Locator.inside(line("speed"), Locator.className("queue-handle")),
          "dragstart",
          {},
        );
        yield* page.fire(line("status"), "dragenter", { types: [COLUMN_DRAG] });
        yield* page.expect(line("status")).toHaveAttribute("data-drop", "before");
        yield* page.drop(line("status"), { data: { [COLUMN_DRAG]: "speed" } });
        expect(heads(page).slice(0, 3)).toEqual(["Speed", "Status", "Size"]);
      }),
    ));

  test("says of a finished download without a time that it is not known", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(view);
        yield* page.click(box("Finished"));
        yield* page.expect(inRow("done.pdf", said("Finish time unknown"))).toExist();
        yield* page.expect(inRow("failed.bin", said("Not finished"))).toExist();
      }),
    ));

  test("sets how high the rows are", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(role("table")).toHaveAttribute("data-rows", "medium"));
        yield* page.click(view);
        yield* page.click(role("radio", { name: "Large" }));
        yield* page.expect(role("table")).toHaveAttribute("data-rows", "large");
      }),
    ));

  test("groups the rows; the arrow keys and Shift follow what is shown", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.click(view);
        yield* page.change(role("combobox", { name: "Group by" }), { value: "status" });
        expect(
          Locator.all(page.root.container, Locator.className("group-row")).map(textOfNode),
        ).toEqual(["Downloading 1", "Queued 1", "Paused 1", "Failed 1", "Done 1"]);
        expect(order(page)).toEqual(["downloading", "queued", "paused", "failed", "done"]);
        yield* page.expect(said("Grouped by status.")).toExist();
        const list = role("region", { name: "All downloads" });
        yield* page.keydown(list, "End");
        yield* page.expect(said("done.pdf, selected.")).toExist();
        yield* page.keydown(list, "ArrowUp");
        yield* page.expect(said("failed.bin, selected.")).toExist();
      }),
    ));

  test("sorts, and keeps it in the address", () =>
    playApp({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* page.click(view);
        const by = role("combobox", { name: "Sort by" });
        yield* page.change(by, { value: "percent" });
        yield* eventually(
          page.expect(head("Percentage")).toHaveAttribute("aria-sort", "descending"),
        );
        yield* page.click(button("Descending: turn around"));
        yield* eventually(
          page.expect(head("Percentage")).toHaveAttribute("aria-sort", "ascending"),
        );
        const route = yield* currentRoute;
        expect(route._tag === "Downloads" && route.search.sort).toBe("percent");
      }),
    ));

  test("a phone keeps its cards as they are, without the panel", () =>
    play({ jobs: EVERY_STATE, phone: true }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(jobRows).toHaveCount(5));
        yield* page.expect(view).toBeAbsent();
      }),
    ));
});

describe("Downloads: the columns' heads", () => {
  test("an edge is dragged or moved with the arrow keys; the column before gives way", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(edge("Status")).toHaveAttribute("aria-valuenow", "136"));
        yield* page.fire(edge("Status"), "pointerdown", { button: 0, x: 100 });
        yield* page.fire(edge("Status"), "pointermove", { x: 120 });
        yield* page.expect(edge("Status")).toHaveAttribute("aria-valuenow", "116");
        yield* page.expect(edge("Size")).toHaveAttribute("aria-valuenow", "116");
        yield* page.fire(edge("Status"), "pointerup", { button: 0, x: 120 });
        yield* page.expect(edge("Status")).toHaveAttribute("aria-valuenow", "116");
        yield* page.keydown(edge("Status"), "ArrowLeft");
        yield* page.expect(edge("Status")).toHaveAttribute("aria-valuenow", "132");
        yield* page.expect(edge("Size")).toHaveAttribute("aria-valuenow", "100");
        // The name keeps its room now, and the usual columns still step aside.
        yield* page.expect(role("table")).toHaveAttribute("data-sized", "");
        yield* page.expect(role("table")).toHaveAttribute("data-own", false);
        // A drag the browser takes away changes nothing.
        yield* page.fire(edge("Status"), "pointerdown", { button: 0, x: 100 });
        yield* page.fire(edge("Status"), "pointermove", { x: 110 });
        yield* page.fire(edge("Status"), "pointercancel", {});
        yield* page.expect(edge("Status")).toHaveAttribute("aria-valuenow", "132");
      }),
    ));

  test("a head is dropped on another, and takes its place", () =>
    play({ jobs: EVERY_STATE }, (_, page) =>
      Effect.gen(function* () {
        yield* eventually(page.expect(head("Speed")).toExist());
        const label = Locator.inside(head("Speed"), Locator.className("column-label"));
        yield* page.fire(label, "dragstart", {});
        yield* page.fire(head("Size"), "dragenter", { types: [COLUMN_DRAG] });
        yield* page.expect(head("Size")).toHaveAttribute("data-drop", "before");
        yield* page.fire(head("Size"), "drop", { data: { [COLUMN_DRAG]: "speed" } });
        expect(heads(page).slice(0, 2)).toEqual(["Speed", "Size"]);
        yield* page.expect(said("Speed, column 1 of 7.")).toExist();
      }),
    ));
});

test("the list follows what this browser keeps, not an older page that Back brings back", () => {
  const kept = { ...DEFAULT_LIST, rows: "small" } as const;
  expect(withList({ model: INITIAL, props: { list: kept } }).list).toBe(kept);
  expect(withList({ model: INITIAL, props: {} })).toBe(INITIAL);
});
