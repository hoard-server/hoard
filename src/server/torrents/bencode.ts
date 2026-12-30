/** Reading bencode, the format of `.torrent` files. */

/** A value in bencode; text is left as bytes, since its encoding is not told. */
export type Bencode = number | Uint8Array | ReadonlyArray<Bencode> | BencodeDictionary;

/** A dictionary, with where each of its values stood in the file. */
export interface BencodeDictionary {
  readonly entries: ReadonlyMap<string, Bencode>;
  /** The bytes of each value as they were, for a hash of them. */
  readonly raw: ReadonlyMap<string, Uint8Array>;
}

/** Deeper than any real file; stops one made to exhaust the stack. */
const MAX_DEPTH = 32;

const END = 0x65; // e
const text = new TextDecoder();

/** Whether a value is a dictionary. */
export const isDictionary = (value: Bencode | undefined): value is BencodeDictionary =>
  typeof value === "object" && "entries" in value && "raw" in value;

/**
 * Reads one value that fills `bytes`.
 *
 * @throws When it is not bencode, or something follows it.
 */
export const readBencode = (bytes: Uint8Array): Bencode => {
  let at = 0;
  const fail = (): never => {
    throw new Error("Not bencode");
  };
  /** The whole number before `end`, which is passed. */
  const number = (end: number): number => {
    const stop = bytes.indexOf(end, at);
    // No number in a torrent needs more digits than this.
    if (stop === -1 || stop - at > 17) return fail();
    const digits = text.decode(bytes.subarray(at, stop));
    if (!/^(?:0|-?[1-9]\d*)$/.test(digits)) return fail();
    at = stop + 1;
    return Number(digits);
  };
  const string = (): Uint8Array => {
    const length = number(0x3a);
    if (length < 0 || at + length > bytes.length) return fail();
    at += length;
    return bytes.subarray(at - length, at);
  };
  const value = (depth: number): Bencode => {
    if (depth > MAX_DEPTH) return fail();
    const kind = bytes[at];
    if (kind === 0x69) {
      at += 1;
      return number(END);
    }
    if (kind === 0x6c) {
      at += 1;
      const list: Array<Bencode> = [];
      while (bytes[at] !== END) list.push(value(depth + 1));
      at += 1;
      return list;
    }
    if (kind === 0x64) {
      at += 1;
      const entries = new Map<string, Bencode>();
      const raw = new Map<string, Uint8Array>();
      while (bytes[at] !== END) {
        const key = text.decode(string());
        const from = at;
        const read = value(depth + 1);
        entries.set(key, read);
        raw.set(key, bytes.subarray(from, at));
      }
      at += 1;
      return { entries, raw };
    }
    // Past the end there is no kind, and this fails as anything unknown does.
    return string();
  };
  const read = value(0);
  return at === bytes.length ? read : fail();
};
