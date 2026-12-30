import { describe, expect, test } from "bun:test";

import { BUILT_IN_CATEGORIES } from "../domain/Category.ts";
import type { TorrentInfo } from "../domain/Torrent.ts";
import {
  applyPick,
  MAX_ROWS,
  NO_PICKS,
  progressByRow,
  Pick,
  type Picks,
  rowsOf,
  sentFiles,
  sentTorrentCategory,
  torrentLabel,
} from "./torrentModel.ts";

const torrent = (files: Readonly<Record<string, number>>): TorrentInfo => ({
  infoHash: "a".repeat(40),
  name: "Pack",
  folder: true,
  files: Object.entries(files).map(([path, sizeBytes], at) => ({ index: at + 1, path, sizeBytes })),
});

const PACK = torrent({ "a/one.mkv": 1000, "Read me.txt": 1, "a/two.mkv": 2000, "b/c/en.srt": 10 });

const after = (...picks: ReadonlyArray<Pick>): Picks =>
  picks.reduce((all, pick) => applyPick(all, PACK, pick), NO_PICKS);
const folder = (name: string | null) => Pick.ToggledFiles({ folder: name });

describe("the files of a torrent", () => {
  test("are all taken at first, in their folders, with those beside them last", () => {
    const { folders, ticked } = rowsOf(PACK, NO_PICKS);
    expect(folders.map((row) => [row.folder, row.ticked, row.sizeBytes])).toEqual([
      ["a", "all", 3000],
      ["b/c", "all", 10],
      ["", "all", 1],
    ]);
    expect(ticked).toBe("all");
    expect(sentFiles(PACK, NO_PICKS)).toBeNull();
  });

  test("a mixed box takes everything, then nothing", () => {
    const one = after(Pick.ToggledFile({ index: 1 }));
    expect(rowsOf(PACK, one).folders[0]?.ticked).toBe("some");
    expect(sentFiles(PACK, one)).toEqual([2, 3, 4]);
    const whole = applyPick(one, PACK, folder("a"));
    expect(sentFiles(PACK, whole)).toBeNull();
    expect(sentFiles(PACK, applyPick(whole, PACK, folder("a")))).toEqual([2, 4]);
    const none = after(folder(null));
    expect(torrentLabel(PACK, none)).toBe("Choose a file");
  });

  test("a search opens folders, and its boxes change only what it finds", () => {
    const found = after(
      Pick.FoldedFolder({ folder: "a" }),
      Pick.Searched({ find: "MKV" }),
      folder(null),
    );
    const { folders, ticked } = rowsOf(PACK, found);
    expect(folders).toHaveLength(1);
    expect(folders[0]?.files).toHaveLength(2);
    expect(ticked).toBe("none");
    expect(sentFiles(PACK, found)).toEqual([2, 4]);
    // Without the search the folder is folded again.
    const all = applyPick(found, PACK, Pick.Searched({ find: "" }));
    expect(rowsOf(PACK, all).folders[0]?.files).toEqual([]);
  });

  test("a very long list is cut, and says by how much", () => {
    const many = torrent(
      Object.fromEntries(Array.from({ length: MAX_ROWS + 20 }, (_, at) => [`d/${at}.bin`, 1])),
    );
    const { folders, hidden } = rowsOf(many, NO_PICKS);
    expect(folders[0]?.files).toHaveLength(MAX_ROWS);
    expect(hidden).toBe(20);
    expect(rowsOf(many, { ...NO_PICKS, folded: ["d"] }).hidden).toBe(0);
  });

  test("the largest file taken says the category, until one is chosen", () => {
    const sent = (picks: Picks, chosen: string | null = null) =>
      sentTorrentCategory(chosen, BUILT_IN_CATEGORIES, PACK, picks);
    expect(sent(NO_PICKS)).toBe("video");
    // Nothing known: the server decides.
    expect(sent(after(folder("a")))).toBeNull();
    expect(sent(after(folder("a")), "other")).toBe("other");
    expect(sent(NO_PICKS, "music")).toBe("music");
  });
});

test("each file and folder says how far it is, and a skipped one says only that", () => {
  const files = [
    { index: 1, path: "S/a", sizeBytes: 100 },
    { index: 2, path: "S/b", sizeBytes: 300 },
    { index: 3, path: "x", sizeBytes: 10 },
    { index: 5, path: "y", sizeBytes: 1000 },
  ];
  const of = (state: "downloading" | "paused", doneBytes: ReadonlyArray<number>) =>
    progressByRow(
      { infoHash: "0", name: "T", folder: true, files },
      { state, kept: { ...NO_PICKS, skipped: [3] }, doneBytes },
    );
  const running = of("downloading", [100, 299, 10, 0]);
  expect(running.files.get(1)).toEqual({ status: "Downloaded", doneBytes: 100, percent: 100 });
  expect(running.files.get(2)).toEqual({ status: "Downloading", doneBytes: 299, percent: 99 });
  expect(running.files.get(3)).toMatchObject({ status: "Skipped" });
  expect(running.files.get(5)).toMatchObject({ status: "Waiting", percent: 0 });
  expect(running.folders.get("S")).toEqual({ status: "Downloading", doneBytes: 399, percent: 99 });
  expect(of("paused", [0, 150, 0, 0]).files.get(2)).toMatchObject({
    status: "Paused",
    percent: 50,
  });
});

test("a folder's progress counts only the files the search finds, as its size does", () => {
  const info = torrent({ "S/a.mkv": 300, "S/a.srt": 100, "S/b.srt": 100 });
  const progress = { state: "downloading", kept: NO_PICKS, doneBytes: [0, 100, 50] } as const;
  const { files, folders } = progressByRow(info, progress, "srt");
  expect(folders.get("S")).toEqual({ status: "Downloading", doneBytes: 150, percent: 75 });
  expect(rowsOf(info, { ...NO_PICKS, find: "srt" }).folders[0]?.sizeBytes).toBe(200);
  // Each keeps its own bytes, though the first is not shown.
  expect([...files.values()].map(({ doneBytes }) => doneBytes)).toEqual([100, 50]);
});
