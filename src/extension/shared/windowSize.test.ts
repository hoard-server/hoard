import { describe, expect, test } from "bun:test";

import { heightFor, LANDSCAPE, LANDSCAPE_PROGRESS, PORTRAIT, sizeFor } from "./windowSize.ts";

describe("the download window's size", () => {
  test("is wide where there is room, and tall elsewhere", () => {
    expect(sizeFor(1920)).toEqual(LANDSCAPE);
    expect(sizeFor(900)).toEqual(PORTRAIT);
  });

  test("is lower while a download is followed, and grows back for the choices", () => {
    expect(heightFor("follow", LANDSCAPE)).toBe(LANDSCAPE_PROGRESS.height);
    expect(heightFor("choose", LANDSCAPE_PROGRESS)).toBe(LANDSCAPE.height);
  });

  test("may be a rounding away from what was asked for", () => {
    expect(heightFor("follow", { width: 881, height: 639 })).toBe(LANDSCAPE_PROGRESS.height);
  });

  test("stays as it is when tall, or when someone resized it", () => {
    expect(heightFor("follow", PORTRAIT)).toBeNull();
    expect(heightFor("follow", { width: 1200, height: 640 })).toBeNull();
    expect(heightFor("follow", { width: 880, height: 900 })).toBeNull();
    expect(heightFor("follow", { width: 880, height: 650 })).toBeNull();
    expect(heightFor("choose", { width: 880, height: 700 })).toBeNull();
  });
});
