import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fileSink } from "./fileSink.ts";

/** Whether this process has `path` open. */
const isOpen = (path: string): boolean =>
  readdirSync("/proc/self/fd").some((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`) === path;
    } catch {
      return false;
    }
  });

// Bun's own writer left about 1 in 200 open, and such a program does not start (ETXTBSY).
test.skipIf(process.platform !== "linux")(
  "a written file is closed, and whole",
  async () => {
    const folder = mkdtempSync(join(tmpdir(), "hoard-sink-"));
    try {
      const path = join(folder, "program");
      let open = 0;
      for (let i = 0; i < 2000; i += 1) {
        const sink = await fileSink(path);
        await sink.write(new TextEncoder().encode("#!/bin/sh\n"));
        await sink.write(new TextEncoder().encode(`echo ${i}\n`));
        await sink.end();
        if (isOpen(path)) open += 1;
      }
      expect(open).toBe(0);
      expect(readFileSync(path, "utf8")).toBe("#!/bin/sh\necho 1999\n");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    // A slow disk, as GitHub's sometimes is, takes longer than the usual 5 seconds.
  },
  60_000,
);
