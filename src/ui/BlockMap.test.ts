import { describe, expect, test } from "bun:test";

import { PIECE_CELLS } from "../domain/Job.ts";
import { blocksOf, blockWords } from "./BlockMap.ts";

const job = { state: "downloading", sizeBytes: 1000, doneBytes: 0 } as const;

describe("blocksOf", () => {
  test("shows the parts where they are in the file", () => {
    expect(blocksOf({ ...job, pieces: "f07f" })).toEqual(["all", "none", "some", "all"]);
  });

  test("fills from the start when the parts are not known", () => {
    const blocks = blocksOf({ ...job, doneBytes: 251 }) ?? [];
    expect(blocks).toHaveLength(PIECE_CELLS);
    expect(blocks.lastIndexOf("all")).toBe(PIECE_CELLS / 4 - 1);
    expect(blocks[PIECE_CELLS / 4]).toBe("some");
    expect(blockWords(blocks)).toBe("100 of 400 blocks");
  });

  test("is full once done, whatever was last known, and nothing without a size", () => {
    expect(new Set(blocksOf({ ...job, state: "done", pieces: "f0" }))).toEqual(new Set(["all"]));
    expect(blocksOf({ ...job, sizeBytes: null })).toBeNull();
  });
});
