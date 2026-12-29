/** Bytes in one page of {@link contentOf}, each of which starts with its own number. */
const PAGE = 4096;
/** The pages' shared filling: the same in every run, and not worth compressing. */
const FILLING = (() => {
  const bytes = new Uint8Array(PAGE);
  let seed = 0x9e3779b9;
  for (let at = 0; at < PAGE; at += 1) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    bytes[at] = seed & 0xff;
  }
  return bytes;
})();

/**
 * Bytes `from` up to `to` of an endless file. Every page differs from every
 * other, so a part that is shifted, repeated or missing shows in a comparison,
 * and a file of any size needs no memory and no disk.
 */
export const contentOf = (from: number, to: number): Uint8Array => {
  const first = Math.floor(from / PAGE);
  const last = Math.ceil(to / PAGE);
  const pages = new Uint8Array(Math.max(0, last - first) * PAGE);
  const view = new DataView(pages.buffer);
  for (let page = first; page < last; page += 1) {
    const at = (page - first) * PAGE;
    pages.set(FILLING, at);
    view.setUint32(at, page);
  }
  return pages.subarray(from - first * PAGE, to - first * PAGE);
};
