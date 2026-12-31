import { describe, expect, test } from "bun:test";

import {
  BadTorrent,
  checkedTrackers,
  magnetTrackers,
  readLayout,
  readMagnet,
  readTorrent,
  readTrackers,
} from "./metainfo.ts";
import { bencode, madeFiles, makeTorrent, type PlainDictionary } from "./torrent.testing.ts";

const ANNOUNCE = "http://tracker.test/announce";
const HASH = "0123456789abcdef0123456789abcdef01234567";

/** A torrent whose `info` is given as it is. */
const withInfo = (info: PlainDictionary) =>
  bencode({ info: { name: "Pack", "piece length": 1, pieces: new Uint8Array(20), ...info } });

describe("a torrent file", () => {
  test("names its files, their sizes and numbers", () => {
    const files = madeFiles({ "a.bin": 10, "sub/映画.srt": 20 });
    expect(readTorrent(makeTorrent("Pack", files, ANNOUNCE))).toEqual({
      infoHash: expect.stringMatching(/^[0-9a-f]{40}$/),
      name: "Pack",
      folder: true,
      files: [
        { index: 1, path: "a.bin", sizeBytes: 10 },
        { index: 2, path: "sub/映画.srt", sizeBytes: 20 },
      ],
    });
  });

  test("of one file is that file", () => {
    const info = readTorrent(makeTorrent("film.mkv", madeFiles({ x: 5 }), ANNOUNCE, true));
    expect(info.folder).toBe(false);
    expect(info.files).toEqual([{ index: 1, path: "film.mkv", sizeBytes: 5 }]);
  });

  test("has a hash of its info alone, as every client counts it", () => {
    const info = { length: 1, name: "a", "piece length": 1, pieces: new Uint8Array(20) };
    const expected = new Bun.CryptoHasher("sha1").update(bencode(info)).digest("hex");
    expect(readTorrent(bencode({ announce: "x", info })).infoHash).toBe(expected);
    expect(readTorrent(bencode({ comment: "other", info })).infoHash).toBe(expected);
  });

  test("cannot name a path outside its folder", () => {
    const { files, name } = readTorrent(
      withInfo({
        name: "../../etc",
        files: [
          { length: 1, path: ["..", "..", "passwd"] },
          { length: 1, path: ["/abs", "a/b"] },
        ],
      }),
    );
    expect(name).not.toContain("/");
    for (const { path } of files) {
      expect(path.split("/").every((part) => part !== "" && !part.startsWith("."))).toBe(true);
      expect(path.startsWith("/")).toBe(false);
    }
  });

  test("leaves filler out, but keeps the numbers and places of the files after it", () => {
    const torrent = withInfo({
      files: [
        { length: 1, path: ["a"] },
        { length: 9, path: [".pad", "9"], attr: "p" },
        { length: 2, path: ["b"] },
      ],
    });
    const { files } = readTorrent(torrent);
    expect(readLayout(torrent)).toEqual({
      total: 12,
      count: 3,
      files: [
        { offset: 0, sizeBytes: 1 },
        { offset: 10, sizeBytes: 2 },
      ],
    });
    expect(files.map(({ index, path }) => [index, path])).toEqual([
      [1, "a"],
      [3, "b"],
    ]);
  });

  test("gives files different names where a disk would see the same one", () => {
    const { files } = readTorrent(
      withInfo({
        files: [
          { length: 1, path: ["d", "a.txt"] },
          { length: 1, path: ["d", "A.txt"] },
        ],
      }),
    );
    expect(files.map(({ path }) => path)).toEqual(["d/a.txt", "d/1-A.txt"]);
  });

  test.each([
    [
      ["a.", "a/b"],
      ["1-a", "a/b"],
    ],
    [
      ["A/b/c", "a/B"],
      ["A/b/c", "a/1-B"],
    ],
    [
      ["\u304c.mkv", "\u304b\u3099.mkv"],
      ["\u304c.mkv", "1-\u304b\u3099.mkv"],
    ],
  ])("keeps what a disk would see as the same name apart: %j", (paths, expected) => {
    const files = paths.map((path) => ({ length: 1, path: path.split("/") }));
    expect(readTorrent(withInfo({ files })).files.map(({ path }) => path)).toEqual(expected);
  });

  test("with thousands of names that become the same one is read at once", () => {
    const files = Array.from({ length: 8000 }, (_, n) => ({
      length: 1,
      path: ["x".repeat(200) + n],
    }));
    const started = performance.now();
    const paths = readTorrent(withInfo({ files })).files.map(({ path }) => path);
    expect(new Set(paths).size).toBe(8000);
    // It took half a minute when each was counted from the start.
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("is refused when it is something else, damaged or of the newer kind only", () => {
    const torrent = makeTorrent("Pack", madeFiles({ a: 10 }), ANNOUNCE);
    const wrong: ReadonlyArray<Uint8Array> = [
      new Uint8Array(),
      new TextEncoder().encode("<html>Sign in</html>"),
      torrent.subarray(0, -1),
      Buffer.concat([torrent, Buffer.from("x")]),
      new TextEncoder().encode("l".repeat(100_000)),
      new TextEncoder().encode("99999999999:a"),
      bencode({ info: 1 }),
      withInfo({ files: [{ length: -1, path: ["a"] }] }),
      withInfo({ files: [{ length: 1, path: [] }] }),
      withInfo({ files: [] }),
      withInfo({ length: 1, "piece length": 0 }),
      withInfo({ length: 1, "piece length": "x" }),
      withInfo({ length: 1, pieces: new Uint8Array(21) }),
      // Each is a size, but not what they are together.
      withInfo({
        files: ["a", "b"].map((name) => ({ length: Number.MAX_SAFE_INTEGER, path: [name] })),
      }),
    ];
    for (const bytes of wrong) expect(() => readTorrent(bytes)).toThrow(BadTorrent);
    expect(() =>
      readTorrent(bencode({ info: { name: "a", "meta version": 2, "file tree": {} } })),
    ).toThrow(/v2/);
  });
});

describe("trackers", () => {
  test("of a torrent file are read from both places, each once, those Hoard can ask", () => {
    const info = { length: 1, name: "a", "piece length": 1, pieces: new Uint8Array(20) };
    const file = bencode({
      announce: ANNOUNCE,
      "announce-list": [
        [ANNOUNCE, "udp://b.test:80"],
        ["wss://c.test/", "file:///etc/passwd"],
      ],
      info,
    });
    expect(readTrackers(file)).toEqual([ANNOUNCE, "udp://b.test:80"]);
    expect(readTrackers(bencode({ info }))).toEqual([]);
  });

  test("of a magnet link are read back", () => {
    const { link } = readMagnet(`magnet:?xt=urn:btih:${HASH}&tr=udp%3A%2F%2Fb.test%3A80%2Fa%26b`);
    expect(magnetTrackers(link)).toEqual(["udp://b.test:80/a&b"]);
  });

  test("that are typed lose empty lines and doubles, and cannot become two", () => {
    expect(checkedTrackers([` ${ANNOUNCE} `, "", ANNOUNCE, "http://a.test/?x=1,2"])).toEqual([
      ANNOUNCE,
      "http://a.test/?x=1%2C2",
    ]);
    expect(() => checkedTrackers(["tracker.test"])).toThrow(
      "Not a tracker's address: tracker.test",
    );
    for (const wrong of ["http://a b", "http://:80/x", "udp://t.test:99999", "https://t.test:x/"]) {
      expect(() => checkedTrackers([wrong])).toThrow(BadTorrent);
    }
    expect(checkedTrackers(["udp://t.test:1337", "udp://[2001:db8::1]:80/x"])).toHaveLength(2);
    expect(() => checkedTrackers(Array.from({ length: 51 }, (_, i) => `udp://t${i}:1`))).toThrow(
      "at most 50",
    );
  });
});

describe("a magnet link", () => {
  test("gives its hash, name and trackers", () => {
    const tracker = encodeURIComponent("udp://t.test:1337/announce");
    expect(
      readMagnet(`magnet:?xt=urn:btih:${HASH.toUpperCase()}&dn=My+Pack&tr=${tracker}`),
    ).toEqual({
      infoHash: HASH,
      name: "My Pack",
      link: `magnet:?xt=urn:btih:${HASH}&dn=My%20Pack&tr=${tracker}`,
    });
  });

  test("may write its hash in base32", () => {
    expect(readMagnet("magnet:?xt=urn:btih:AERUKZ4JVPG66AJDIVTYTK6N54ASGRLH").infoHash).toBe(HASH);
  });

  test("keeps no peer or web address it names", () => {
    const { link } = readMagnet(
      `magnet:?xt=urn:btih:${HASH}&x.pe=192.168.1.1:80&ws=http://192.168.1.1/&tr=file:///etc/passwd`,
    );
    expect(link).toBe(`magnet:?xt=urn:btih:${HASH}`);
  });

  test("is refused without a hash Hoard can use", () => {
    for (const link of ["https://a.test/", "magnet:?dn=a", "magnet:?xt=urn:btih:123"]) {
      expect(() => readMagnet(link)).toThrow(BadTorrent);
    }
    expect(() => readMagnet("magnet:?xt=urn:btmh:1220aa")).toThrow(/v2/);
  });
});
