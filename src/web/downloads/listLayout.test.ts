/** The columns of the downloads list: moving, resizing, and what an older browser kept. */
import { describe, expect, test } from "bun:test";

import {
  type ColumnKey,
  type Columns,
  COLUMN_WIDTH,
  completeColumns,
  DEFAULT_LIST,
  dropSide,
  hasOwnColumns,
  hasOwnWidths,
  moveColumn,
  moveEdge,
  showColumn,
  shownColumns,
  stepColumn,
  widthOf,
} from "./listLayout.ts";

const { columns } = DEFAULT_LIST;
const keys = (of: Columns) => of.map(({ key }) => key);
const width = (of: Columns, key: ColumnKey) => widthOf(of.find((column) => column.key === key)!);

test("percentage, bar and size are columns of their own; what has arrived is hidden at first", () => {
  expect(keys(shownColumns(columns))).toEqual([
    "size",
    "status",
    "percent",
    "progress",
    "speed",
    "eta",
    "added",
  ]);
  expect(hasOwnColumns(columns)).toBe(false);
});

describe("moving", () => {
  test("a column takes the place of the one it is dropped on, from either side", () => {
    const later = moveColumn(columns, "size", "status");
    expect(keys(later).slice(0, 3)).toEqual(["downloaded", "status", "size"]);
    expect(dropSide(columns, "size", "status")).toBe("after");
    const earlier = moveColumn(columns, "percent", "downloaded");
    expect(keys(earlier).slice(0, 3)).toEqual(["size", "percent", "downloaded"]);
    expect(dropSide(columns, "percent", "downloaded")).toBe("before");
    expect(moveColumn(columns, "size", "size")).toBe(columns);
  });

  test("one step, and none past the ends", () => {
    expect(keys(stepColumn(columns, "size", 1)).slice(0, 2)).toEqual(["downloaded", "size"]);
    expect(stepColumn(columns, "size", -1)).toBe(columns);
    expect(stepColumn(columns, "engine", 1)).toBe(columns);
  });
});

describe("resizing", () => {
  test("the column before the edge takes what the one after gives", () => {
    const next = moveEdge(columns, "status", 30);
    expect(width(next, "size")).toBe(width(columns, "size") + 30);
    expect(width(next, "status")).toBe(width(columns, "status") - 30);
    // The hidden column between them is left alone, and so is what is shown.
    expect(width(next, "downloaded")).toBe(width(columns, "downloaded"));
    expect(hasOwnColumns(next)).toBe(false);
    expect(hasOwnWidths(next)).toBe(true);
    expect(hasOwnWidths(columns)).toBe(false);
  });

  test("the name takes the room of the first column", () => {
    const next = moveEdge(columns, "size", -40);
    expect(width(next, "size")).toBe(width(columns, "size") + 40);
    expect(next.filter((column) => column.width !== null)).toHaveLength(1);
  });

  test("no column gets too narrow or too wide", () => {
    for (const by of [-5000, 5000]) {
      for (const key of ["size", "status", "added"] as const) {
        for (const column of moveEdge(columns, key, by)) {
          expect(widthOf(column)).toBeGreaterThanOrEqual(COLUMN_WIDTH.min);
          expect(widthOf(column)).toBeLessThanOrEqual(COLUMN_WIDTH.max);
        }
      }
    }
    expect(moveEdge(columns, "site", 10)).toBe(columns);
  });
});

test("columns kept by an older version get the new ones, and none twice", () => {
  const [size, , status] = showColumn(columns, "status", false);
  const complete = completeColumns([status!, size!, status!]);
  expect(keys(complete).slice(0, 3)).toEqual(["status", "size", "downloaded"]);
  expect(complete).toHaveLength(columns.length);
  expect(complete[0]?.shown).toBe(false);
  expect(hasOwnColumns(complete)).toBe(true);
});
