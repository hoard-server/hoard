import { expect, test } from "bun:test";

import { formatBytes, formatDay, formatEta, formatSpeed } from "./format.ts";

test("sizes and speeds use binary units", () => {
  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(1023)).toBe("1023 B");
  expect(formatBytes(1536)).toBe("1.5 KiB");
  expect(formatSpeed(3 * 1024 * 1024)).toBe("3.0 MiB/s");
});

test("time left needs a size and a moving transfer", () => {
  expect(formatEta(null, 0, 10)).toBeNull();
  expect(formatEta(100, 0, 0)).toBeNull();
  expect(formatEta(100, 100, 10)).toBeNull();
  expect(formatEta(100, 0, 10)).toBe("10 s");
  expect(formatEta(1000, 0, 10)).toBe("1 min 40 s");
  expect(formatEta(100_000, 0, 10)).toBe("2 h 46 min");
});

test("a day is said as people say it", () => {
  const now = new Date(2026, 0, 20, 9).getTime();
  const at = (day: number, hour: number) =>
    formatDay(new Date(2026, 0, day, hour).toISOString(), now);
  expect(at(20, 1)).toBe("today");
  // Ten hours ago, but the day before.
  expect(at(19, 23)).toBe("yesterday");
  expect(at(17, 9)).toBe("3 days ago");
  expect(at(2, 9)).toBe("on January 2, 2026");
});
