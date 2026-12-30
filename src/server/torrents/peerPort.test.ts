import { afterAll, describe, expect, test } from "bun:test";
import { networkInterfaces } from "node:os";

import { listensByLsof, listensByProc } from "./peerPort.ts";

const IPV6 = Object.values(networkInterfaces()).some((all) =>
  all?.some(({ address }) => address === "::1"),
);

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
      if (!IPV6) return;
      // IPv6 is not what the check from outside tries.
      const newer = Bun.listen({ hostname: "::1", port, socket: { data: () => {} } });
      expect(await listens(process.pid, port)).toBe(false);
      newer.stop(true);
    });
  }
});
