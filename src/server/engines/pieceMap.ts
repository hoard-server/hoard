/**
 * Which parts of an unfinished file have arrived, read from the control file
 * aria2 keeps beside it. Only for display: anything unexpected is `null`.
 */
import { PIECE_CELLS, PIECE_FULL } from "../../domain/Job.ts";

/** aria2 counts what it has of an unfinished piece in blocks of this size. */
const BLOCK_BYTES = 16 * 1024;

/** The set bits of a bitfield, highest bit first, as `[from, to)` runs. */
const runsOf = (bits: Uint8Array, count: number): ReadonlyArray<readonly [number, number]> => {
  const runs: Array<readonly [number, number]> = [];
  let from = -1;
  for (let i = 0; i <= count; i += 1) {
    const set = i < count && ((bits[i >> 3] ?? 0) & (0x80 >> (i & 7))) !== 0;
    if (set && from === -1) from = i;
    if (!set && from !== -1) {
      runs.push([from, i]);
      from = -1;
    }
  }
  return runs;
};

/**
 * The file as {@link PIECE_CELLS} equal cells, a hexadecimal digit each: `0`
 * for none of it, `f` for all of it, and how much of it in between.
 *
 * The control file (version 1, all numbers big-endian): version (2 bytes),
 * extension (4), info hash length (4) and hash, piece length (4), total length
 * (8), uploaded (8), bitfield length (4) and bitfield of whole pieces, then the
 * number of unfinished pieces (4), each its index (4), length (4), bitfield
 * length (4) and a bitfield of its blocks.
 */
export const pieceMap = (control: Uint8Array): string | null => {
  try {
    const view = new DataView(control.buffer, control.byteOffset, control.byteLength);
    if (view.getUint16(0) !== 1) return null;
    let at = 6;
    const word = () => {
      const value = view.getUint32(at);
      at += 4;
      return value;
    };
    const bits = (length: number) => {
      if (at + length > control.length) throw new RangeError("Cut short");
      const field = control.subarray(at, at + length);
      at += length;
      return field;
    };
    bits(word());
    const pieceLength = word();
    const total = Number(view.getBigUint64(at));
    at += 16;
    if (total <= 0 || pieceLength <= 0) return null;

    const cell = total / PIECE_CELLS;
    const filled = new Array<number>(PIECE_CELLS).fill(0);
    const add = (from: number, end: number) => {
      const to = Math.min(end, total);
      for (let i = Math.floor(from / cell); i < PIECE_CELLS && i * cell < to; i += 1) {
        const part = Math.min(to, (i + 1) * cell) - Math.max(from, i * cell);
        filled[i] = (filled[i] ?? 0) + Math.max(0, part);
      }
    };
    const pieces = Math.ceil(total / pieceLength);
    for (const [from, to] of runsOf(bits(word()), pieces))
      add(from * pieceLength, to * pieceLength);
    for (let left = word(); left > 0; left -= 1) {
      const start = word() * pieceLength;
      const length = word();
      for (const [from, to] of runsOf(bits(word()), Math.ceil(length / BLOCK_BYTES))) {
        add(start + from * BLOCK_BYTES, start + Math.min(to * BLOCK_BYTES, length));
      }
    }
    return filled
      .map((bytes) => {
        if (bytes === 0) return 0;
        // A little room, as the cells' edges are fractions, of a byte in a tiny file.
        if (bytes >= cell - Math.min(0.5, cell / 2)) return PIECE_FULL;
        const level = Math.floor((bytes / cell) * PIECE_FULL);
        return Math.max(1, Math.min(PIECE_FULL - 1, level));
      })
      .map((level) => level.toString(16))
      .join("");
  } catch {
    // Cut short, or not a control file.
    return null;
  }
};
