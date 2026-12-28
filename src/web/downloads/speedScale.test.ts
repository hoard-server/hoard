import { expect, test } from "bun:test";

import { indexAt, placeOf, scaleEnd } from "./speedScale.ts";

const MIB = 1024 ** 2;

test("the scale ends on a round number in the unit it reads in", () => {
  expect(scaleEnd(3.2 * MIB)).toBe(5 * MIB);
  expect(scaleEnd(5 * MIB)).toBe(5 * MIB);
  expect(scaleEnd(600 * 1024)).toBe(MIB);
  expect(scaleEnd(1023.9 * 1024)).toBe(MIB);
  // A stalled download is a low line, not noise.
  expect(scaleEnd(0)).toBe(1024);
});

test("the pointer finds the nearest point, and never one outside the plot", () => {
  expect(indexAt(100, 100, 200, 5)).toBe(0);
  expect(indexAt(151, 100, 200, 5)).toBe(1);
  expect(indexAt(999, 100, 200, 5)).toBe(4);
  expect(indexAt(0, 100, 200, 5)).toBe(0);
  expect(indexAt(100, 100, 0, 5)).toBeNull();
  expect(indexAt(100, 100, 200, 0)).toBeNull();
});

test("points spread over the whole plot; one alone is at its end", () => {
  expect([0, 1, 2].map((index) => placeOf(index, 3))).toEqual([0, 0.5, 1]);
  expect(placeOf(0, 1)).toBe(1);
});
