import { describe, expect, test } from "bun:test";

import {
  BUTTON_PLACES,
  MAX_SITE_PLACES,
  positionAt,
  readSpot,
  siteOf,
  spotFrom,
  spotOf,
  withPlace,
} from "./buttonPlace.ts";

const WINDOW = { width: 1000, height: 800 };
const VIDEO = { left: 100, top: 100, width: 640, height: 360 };
const BUTTON = { width: 120, height: 34 };

describe("the button's place", () => {
  test("the eight places lie along the edges, those at the bottom above the player's controls", () => {
    const at = Object.fromEntries(
      BUTTON_PLACES.map((place) => {
        const { left, top } = positionAt(spotOf(place), VIDEO, BUTTON, WINDOW, false);
        return [place, [left, top]];
      }),
    );
    expect(at).toEqual({
      "top-left": [110, 110],
      top: [360, 110],
      "top-right": [610, 110],
      left: [110, 263],
      right: [610, 263],
      "bottom-left": [110, 368],
      bottom: [360, 368],
      "bottom-right": [610, 368],
    });
  });

  test("a button moved by hand stays where it was put, also on a video of another size", () => {
    const dropped = { left: 250, top: 416 };
    const spot = spotFrom(dropped, VIDEO, BUTTON);
    const back = positionAt(spot, VIDEO, BUTTON, WINDOW, true);
    expect(back.left).toBeCloseTo(dropped.left, 0);
    expect(back.top).toBeCloseTo(dropped.top, 0);
    const small = { left: 0, top: 0, width: 240, height: 135 };
    const inside = positionAt(spot, small, BUTTON, WINDOW, true);
    expect(inside.left + BUTTON.width).toBeLessThanOrEqual(small.width);
    expect(inside.top + BUTTON.height).toBeLessThanOrEqual(small.height);
  });

  test("dropped outside, it is on the edge; a video no larger than it has one spot", () => {
    expect(spotFrom({ left: -500, top: 5000 }, VIDEO, BUTTON)).toEqual({ x: 0, y: 1 });
    expect(spotFrom({ left: 5, top: 5 }, { ...VIDEO, width: 100, height: 20 }, BUTTON)).toEqual({
      x: 0.5,
      y: 0.5,
    });
  });

  test("it stays in sight of a video scrolled partly away", () => {
    const above = { ...VIDEO, top: -200 };
    expect(positionAt(spotOf("top-right"), above, BUTTON, WINDOW, false).top).toBe(10);
    const below = { ...VIDEO, top: 700 };
    expect(positionAt(spotOf("bottom"), below, BUTTON, WINDOW, false).top).toBe(756);
  });
});

describe("the places of sites", () => {
  test("a site is its host, without www", () => {
    expect(siteOf("https://www.video.example/watch?v=1")).toBe("video.example");
    expect(siteOf("https://m.video.example/")).toBe("m.video.example");
    expect(siteOf("chrome://extensions/")).toBeNull();
    expect(siteOf("")).toBeNull();
  });

  test("keeps the last place of each, and forgets those moved longest ago", () => {
    const one = { site: "a.test", x: 0, y: 0, on: true };
    const two = { site: "b.test", x: 1, y: 1, on: true };
    const again = { ...one, x: 0.5 };
    expect(withPlace([one, two], again)).toEqual([two, again]);
    const many = Array.from({ length: MAX_SITE_PLACES }, (_, i) => ({ ...one, site: `${i}.test` }));
    const kept = withPlace(many, two);
    expect(kept).toHaveLength(MAX_SITE_PLACES);
    expect(kept[0]?.site).toBe("1.test");
    expect(kept.at(-1)).toEqual(two);
  });

  test("takes only shares from a page", () => {
    expect(readSpot({ x: 0.2, y: 1 })).toEqual({ x: 0.2, y: 1 });
    for (const bad of [{}, { x: 2, y: 0 }, { x: Number.NaN, y: 0 }, { x: "0", y: 0 }]) {
      expect(readSpot(bad)).toBeNull();
    }
  });
});
