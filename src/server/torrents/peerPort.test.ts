import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listensByLsof, listensByProc } from "./peerPort.ts";

const root = mkdtempSync(join(tmpdir(), "hoard-port-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const other = Bun.spawn(["sleep", "60"], { stdio: ["ignore", "ignore", "ignore"] });
afterAll(() => other.kill());

describe("who listens on a port", () => {
  const ways = [
    {
      way: "/proc",
      listens: async (pid: number, port: number) => listensByProc(pid, port),
      able: process.platform === "linux",
    },
    { way: "lsof", listens: listensByLsof, able: Bun.which("lsof") !== null },
  ];
  for (const { way, listens, able } of ways) {
    test.skipIf(!able)(`is told by ${way}`, async () => {
      const open = Bun.listen({ hostname: "0.0.0.0", port: 0, socket: { data: () => {} } });
      const { port } = open;
      expect(await listens(process.pid, port)).toBe(true);
      // Somebody has it, but not that process.
      expect(await listens(other.pid, port)).toBe(false);
      open.stop(true);
      expect(await listens(process.pid, port)).toBe(false);
    });
  }

  test("is told on a computer without IPv6 too, which has one table less", () => {
    mkdirSync(join(root, "7/net"), { recursive: true });
    mkdirSync(join(root, "7/fd"));
    writeFileSync(
      join(root, "7/net/tcp"),
      "  sl  local_address rem_address   st\n" +
        "   0: 00000000:CCBD 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 4242 1\n",
    );
    symlinkSync("socket:[4242]", join(root, "7/fd/5"));
    expect(listensByProc(7, 0xccbd, root)).toBe(true);
    expect(listensByProc(7, 0xccbe, root)).toBe(false);
  });
});
