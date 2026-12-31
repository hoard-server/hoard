import { expect, test } from "bun:test";

import type { Peer } from "../../domain/Torrent.ts";
import { busiestFirst, MOST_DRAWN, PICTURE, placePeers, shareWords, slicePath } from "./swarm.ts";

const peer = (fields: Partial<Peer> = {}): Peer => ({
  address: "203.0.113.7:1",
  program: null,
  share: 0.5,
  receiveBps: 0,
  sendBps: 0,
  ...fields,
});
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => peer({ address: `203.0.113.${i}:1`, receiveBps: i }));

test("lists the busiest first and tells two with one address apart", () => {
  const listed = busiestFirst([
    peer(),
    peer({ sendBps: 5 }),
    peer({ address: "a", receiveBps: 9 }),
  ]);
  expect(listed.map(({ id }) => id)).toEqual(["a", "203.0.113.7:1#1", "203.0.113.7:1"]);
});

test("draws the busiest, inside the picture and apart from each other", () => {
  for (const count of [1, 2, 18, 19, 40, 200]) {
    const spots = placePeers(busiestFirst(many(count)));
    expect(spots).toHaveLength(Math.min(count, MOST_DRAWN));
    for (const { x, y, radius } of spots) {
      expect(x - radius).toBeGreaterThanOrEqual(0);
      expect(x + radius).toBeLessThanOrEqual(PICTURE.width);
      expect(y - radius).toBeGreaterThanOrEqual(0);
      expect(y + radius).toBeLessThanOrEqual(PICTURE.height);
      expect(Math.hypot(x - PICTURE.x, y - PICTURE.y)).toBeGreaterThan(PICTURE.you + radius + 20);
    }
    for (const [i, a] of spots.entries()) {
      for (const b of spots.slice(i + 1)) {
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.radius + b.radius + 4);
      }
    }
  }
  expect(
    placePeers(busiestFirst(many(200))).every(({ peer: { receiveBps } }) => receiveBps >= 160),
  ).toBe(true);
});

test("nobody moves when only speeds change", () => {
  const places = (peers: ReadonlyArray<Peer>) =>
    placePeers(busiestFirst(peers)).map(({ peer: { id }, x, y }) => [id, x, y]);
  const before = many(12);
  expect(places(before.map((one, i) => ({ ...one, receiveBps: 100 - i })))).toEqual(places(before));
});

test("lines go the way the data goes, thicker and faster for more", () => {
  const [spot] = placePeers(busiestFirst([peer({ receiveBps: 5_000_000, sendBps: 10_000 })]));
  const [receive, send] = spot!.flows;
  const fromYou = ({ x, y }: { x: number; y: number }) => Math.hypot(x - PICTURE.x, y - PICTURE.y);
  expect(receive!.way).toBe("receive");
  expect(fromYou(receive!.from)).toBeGreaterThan(fromYou(receive!.to));
  expect(fromYou(send!.from)).toBeLessThan(fromYou(send!.to));
  expect(receive!.width).toBeGreaterThan(send!.width);
  expect(receive!.seconds).toBeLessThan(send!.seconds);
  expect(placePeers(busiestFirst([peer()]))[0]!.flows).toEqual([]);
});

test("a slice is a part of the circle, and all is said only of everything", () => {
  expect(slicePath({ x: 10, y: 10 }, 5, 0.25)).toBe("M10 10V5A5 5 0 0 1 15 10Z");
  expect(slicePath({ x: 10, y: 10 }, 5, 0.75)).toContain(" 0 1 1 ");
  expect([slicePath({ x: 0, y: 0 }, 5, 0), slicePath({ x: 0, y: 0 }, 5, 1)]).toEqual([null, null]);
  expect([shareWords(0.999), shareWords(1)]).toEqual(["99%", "100%"]);
});
