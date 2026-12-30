import { describe, expect, test } from "bun:test";

import { PIECE_CELLS } from "../../domain/Job.ts";
import { bytesOf, pieceMap, readBitfield } from "./pieceMap.ts";

const MB = 1024 * 1024;

/** A control file as aria2 writes one. */
const control = (
  total: number,
  whole: ReadonlyArray<number>,
  partial: ReadonlyArray<{ readonly index: number; readonly blocks: number }> = [],
  version = 1,
): Uint8Array => {
  const field = (count: number, set: ReadonlyArray<number>) => {
    const bits = Buffer.alloc(Math.ceil(count / 8));
    for (const i of set) bits[i >> 3] = (bits[i >> 3] ?? 0) | (0x80 >> (i & 7));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bits.length);
    return Buffer.concat([length, bits]);
  };
  const head = Buffer.alloc(30);
  head.writeUInt16BE(version, 0);
  head.writeUInt32BE(MB, 10);
  head.writeBigUInt64BE(BigInt(total), 14);
  const count = Buffer.alloc(4);
  count.writeUInt32BE(partial.length);
  return Buffer.concat([
    head,
    field(Math.ceil(total / MB), whole),
    count,
    ...partial.flatMap(({ index, blocks }) => {
      const place = Buffer.alloc(8);
      place.writeUInt32BE(index, 0);
      place.writeUInt32BE(MB, 4);
      return [
        place,
        field(
          64,
          Array.from({ length: blocks }, (_, i) => i),
        ),
      ];
    }),
  ]);
};

describe("pieceMap", () => {
  test("shows whole pieces where they are, and how much there is of the others", () => {
    const map = pieceMap(control(100 * MB, [0, 1, 50], [{ index: 75, blocks: 32 }]));
    expect(map).toHaveLength(PIECE_CELLS);
    expect(map).toBe(
      `${"f".repeat(8)}${"0".repeat(192)}ffff${"0".repeat(96)}ff00${"0".repeat(96)}`,
    );
  });

  test("spreads a piece over the cells it covers, and ends with the file", () => {
    // Ten pieces, the last one short: forty cells each.
    const total = 10 * MB - 1000;
    expect(pieceMap(control(total, [9]))).toMatch(/^0{360}[1-9a-e]f{39}$/);
    expect(
      pieceMap(
        control(
          total,
          Array.from({ length: 10 }, (_, i) => i),
        ),
      ),
    ).toBe("f".repeat(PIECE_CELLS));
    expect(pieceMap(control(total, []))).toBe("0".repeat(PIECE_CELLS));
  });

  test("several pieces share a cell of a large file, which is full only with all of them", () => {
    const total = 4000 * MB;
    expect(pieceMap(control(total, [0]))?.[0]).toBe("1");
    expect(pieceMap(control(total, [0, 1, 2, 3, 4, 5, 6, 7, 8]))?.[0]).toBe("d");
    expect(pieceMap(control(total, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))?.[0]).toBe("f");
  });

  test("a file smaller than its cells is empty until it has arrived", () => {
    expect(pieceMap(control(100, []))).toBe("0".repeat(PIECE_CELLS));
    expect(pieceMap(control(100, [0]))).toBe("f".repeat(PIECE_CELLS));
  });

  test("is nothing for a file cut short, of another version or of unknown size", () => {
    const whole = control(100 * MB, [0], [{ index: 5, blocks: 3 }]);
    for (const length of [0, 5, 20, 36, whole.length - 1]) {
      expect(pieceMap(whole.subarray(0, length))).toBeNull();
    }
    expect(pieceMap(control(100 * MB, [0], [], 2))).toBeNull();
    expect(pieceMap(control(0, []))).toBeNull();
  });
});

test("each part of a download gets the bytes that arrived in it", () => {
  // Pieces 0, 1 and 3 of four pieces of 100 bytes, the last one short.
  const arrived = readBitfield("d0", 100, 350)!;
  expect(arrived.ranges).toEqual([
    [0, 200],
    [300, 350],
  ]);
  const parts = [
    { offset: 0, sizeBytes: 150 },
    { offset: 150, sizeBytes: 0 },
    { offset: 150, sizeBytes: 170 },
    { offset: 320, sizeBytes: 30 },
  ];
  expect(bytesOf(arrived, parts)).toEqual([150, 0, 70, 30]);
});
