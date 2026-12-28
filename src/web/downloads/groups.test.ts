/** The downloads list in groups, and sorted by its newer columns. */
import { describe, expect, test } from "bun:test";

import { BUILT_IN_CATEGORIES } from "../../domain/Category.ts";
import { EVERY_STATE, job } from "../testing.ts";
import { type Arrangement, arrange } from "./groups.ts";
import { sortJobs } from "./sort.ts";

const NOW = new Date(2026, 11, 28, 15).getTime();
const setup: Arrangement = {
  sort: "added",
  dir: "desc",
  group: "none",
  now: NOW,
  categories: BUILT_IN_CATEGORIES,
};
const drawn = (jobs: Parameters<typeof arrange>[0], change: Partial<Arrangement>) =>
  arrange(jobs, { ...setup, ...change }).map(({ title, jobs: under }) => [
    title,
    ...under.map(({ id }) => id),
  ]);
const at = (id: string, day: number, hour = 12) =>
  job({ id, createdAt: new Date(2026, 11, day, hour).toISOString() });

describe("groups", () => {
  test("none is one list without a heading", () => {
    expect(drawn(EVERY_STATE, {})).toEqual([[null, ...EVERY_STATE.map(({ id }) => id)]]);
  });

  test("by status, what needs attention first, sorted within", () => {
    const jobs = [...EVERY_STATE, job({ id: "second", fileName: "a.zip" })];
    expect(drawn(jobs, { group: "status", sort: "name", dir: "asc" })).toEqual([
      ["Downloading", "downloading"],
      ["Queued", "second", "queued"],
      ["Paused", "paused"],
      ["Failed", "failed"],
      ["Done", "done"],
    ]);
  });

  test("by date, in the reader's calendar days, turned around with the oldest first", () => {
    const jobs = [
      at("morning", 28, 0),
      at("late", 27, 23),
      at("week", 22),
      at("month", 21),
      job({ id: "old", createdAt: "2026-01-02T00:00:00.000Z" }),
    ];
    const newest = [
      ["Today", "morning"],
      ["Yesterday", "late"],
      ["Last 7 days", "week"],
      ["Last 30 days", "month"],
      ["Older", "old"],
    ];
    expect(drawn(jobs, { group: "date" })).toEqual(newest);
    expect(drawn(jobs, { group: "date", dir: "asc" })).toEqual(newest.toReversed());
    expect(drawn(jobs, { group: "date", sort: "name", dir: "asc" })).toEqual(newest);
  });

  test("by category in the categories' order, with those that are gone under one heading", () => {
    const jobs = [
      job({ id: "gone", category: "x" }),
      job({ id: "gone too", category: "y" }),
      ...EVERY_STATE,
    ];
    const titles = drawn(jobs, { group: "category" }).map(([title]) => title);
    const order = BUILT_IN_CATEGORIES.map(({ name }) => name as string);
    expect(titles).toEqual([...order.filter((name) => titles.includes(name)), "Deleted category"]);
    expect(titles.length).toBeGreaterThan(2);
  });

  test("by site, in the alphabet's order", () => {
    const jobs = [
      job({ id: "1", url: "https://b.example/1" }),
      job({ id: "2", url: "https://a.example/2" }),
      job({ id: "3", url: "https://b.example/3" }),
    ];
    expect(drawn(jobs, { group: "site" }).map(([title, ...ids]) => [title, ids.length])).toEqual([
      ["a.example", 1],
      ["b.example", 2],
    ]);
  });
});

describe("sorting by the newer columns", () => {
  const ids = (...sort: Parameters<typeof sortJobs> extends [unknown, ...infer R] ? R : never) =>
    sortJobs(
      [
        job({ id: "half", sizeBytes: 10, doneBytes: 5, state: "paused" }),
        job({ id: "unknown", doneBytes: 9, state: "paused" }),
        job({
          id: "done",
          sizeBytes: 3,
          doneBytes: 3,
          state: "done",
          finishedAt: "2026-12-21T00:00:00.000Z",
        }),
      ],
      ...sort,
    ).map(({ id }) => id);

  test("what is not known goes last both ways", () => {
    expect(ids("percent", "desc")).toEqual(["done", "half", "unknown"]);
    expect(ids("percent", "asc")).toEqual(["half", "done", "unknown"]);
    expect(ids("finished", "asc")[0]).toBe("done");
    expect(ids("finished", "desc")[0]).toBe("done");
    expect(ids("downloaded", "desc")).toEqual(["unknown", "half", "done"]);
  });

  test("a category sorts by its name, not its id", () => {
    const jobs = [job({ id: "1", category: "a" }), job({ id: "2", category: "b" })];
    const name = (id: string) => (id === "a" ? "Zebra" : "Apple");
    expect(sortJobs(jobs, "category", "asc", name).map(({ id }) => id)).toEqual(["2", "1"]);
  });
});
