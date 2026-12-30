/**
 * Which parts of an unfinished file have arrived, read from the control file
 * aria2 keeps beside it. Only for display: anything unexpected is `null`.
 */
import { PIECE_CELLS, PIECE_FULL } from "../../domain/Job.ts";

/** aria2 counts what it has of an unfinished piece in blocks of this size. */
const BLOCK_BYTES = 16 * 1024;

/** Bytes `[from, to)` of a download. */
export type Range = readonly [from: number, to: number];

/** What has arrived of a download of `total` bytes: ranges in order that do not overlap. */
export interface Arrived {
  readonly total: number;
  readonly ranges: ReadonlyArray<Range>;
}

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

/** {@link PIECE_CELLS} equal cells of `total` bytes, to fill with ranges of bytes and read as digits. */
const cellsOf = (total: number) => {
  const cell = total / PIECE_CELLS;
  const filled = new Array<number>(PIECE_CELLS).fill(0);
  return {
    add: (from: number, end: number) => {
      const to = Math.min(end, total);
      for (let i = Math.floor(from / cell); i < PIECE_CELLS && i * cell < to; i += 1) {
        const part = Math.min(to, (i + 1) * cell) - Math.max(from, i * cell);
        filled[i] = (filled[i] ?? 0) + Math.max(0, part);
      }
    },
    digits: () =>
      filled
        .map((bytes) => {
          if (bytes === 0) return 0;
          // A little room, as the cells' edges are fractions, of a byte in a tiny file.
          if (bytes >= cell - Math.min(0.5, cell / 2)) return PIECE_FULL;
          const level = Math.floor((bytes / cell) * PIECE_FULL);
          return Math.max(1, Math.min(PIECE_FULL - 1, level));
        })
        .map((level) => level.toString(16))
        .join(""),
  };
};

/** The whole pieces of a bitfield as bytes. */
const wholePieces = (field: Uint8Array, pieceLength: number, total: number): ReadonlyArray<Range> =>
  runsOf(field, Math.ceil(total / pieceLength)).map(([from, to]) => [
    from * pieceLength,
    Math.min(total, to * pieceLength),
  ]);

/** What has arrived of a torrent, from the bitfield of its whole pieces in hexadecimal. */
export const readBitfield = (field: string, pieceLength: number, total: number): Arrived | null =>
  !/^(?:[0-9a-f]{2})+$/i.test(field) || pieceLength <= 0 || total <= 0
    ? null
    : { total, ranges: wholePieces(Buffer.from(field, "hex"), pieceLength, total) };

/**
 * The download as {@link PIECE_CELLS} equal cells, a hexadecimal digit each: `0`
 * for none of it, `f` for all of it, and how much of it in between.
 */
export const mapOf = ({ total, ranges }: Arrived): string => {
  const { add, digits } = cellsOf(total);
  for (const [from, to] of ranges) add(from, to);
  return digits();
};

/** How many bytes have arrived of each part of a download; the parts are in order. */
export const bytesOf = (
  { ranges }: Arrived,
  parts: ReadonlyArray<{ readonly offset: number; readonly sizeBytes: number }>,
): ReadonlyArray<number> => {
  let first = 0;
  return parts.map(({ offset, sizeBytes }) => {
    const end = offset + sizeBytes;
    while ((ranges[first]?.[1] ?? Infinity) <= offset) first += 1;
    let bytes = 0;
    for (let i = first; (ranges[i]?.[0] ?? Infinity) < end; i += 1) {
      const [from, to] = ranges[i] as Range;
      bytes += Math.min(to, end) - Math.max(from, offset);
    }
    return bytes;
  });
};

/**
 * What a control file says has arrived.
 *
 * The control file (version 1, all numbers big-endian): version (2 bytes),
 * extension (4), info hash length (4) and hash, piece length (4), total length
 * (8), uploaded (8), bitfield length (4) and bitfield of whole pieces, then the
 * number of unfinished pieces (4), each its index (4), length (4), bitfield
 * length (4) and a bitfield of its blocks.
 */
export const readControl = (control: Uint8Array): Arrived | null => {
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

    const ranges = [...wholePieces(bits(word()), pieceLength, total)];
    for (let left = word(); left > 0; left -= 1) {
      const start = word() * pieceLength;
      const length = word();
      for (const [from, to] of runsOf(bits(word()), Math.ceil(length / BLOCK_BYTES))) {
        ranges.push([start + from * BLOCK_BYTES, start + Math.min(to * BLOCK_BYTES, length)]);
      }
    }
    return { total, ranges: ranges.toSorted(([a], [b]) => a - b) };
  } catch {
    // Cut short, or not a control file.
    return null;
  }
};

/** The file of a control file as {@link mapOf} draws it. */
export const pieceMap = (control: Uint8Array): string | null => {
  const arrived = readControl(control);
  return arrived && mapOf(arrived);
};
