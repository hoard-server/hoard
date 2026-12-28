import { describe, expect, test } from "bun:test";

import { LIMITS } from "../../domain/Job.ts";
import { LONGEST_GAP_MS, NO_SPEED, SpeedHistory, SpeedSampler } from "./speedHistory.ts";

describe("SpeedHistory", () => {
  test("starts with nothing", () => {
    expect(new SpeedHistory().snapshot()).toEqual(NO_SPEED);
  });

  test("averages each second, and is right for less than one", () => {
    const history = new SpeedHistory();
    history.add(250, 100);
    history.add(250, 300);
    expect(history.snapshot()).toEqual({
      stepMs: 1000,
      points: [200],
      peakBps: 300,
      averageBps: 200,
      activeMs: 500,
    });
    // 500 ms more fill the first second; the rest begins the second one.
    history.add(1000, 600);
    expect(history.snapshot()).toEqual({
      stepMs: 1000,
      points: [400, 600],
      peakBps: 600,
      averageBps: 700_000 / 1500,
      activeMs: 1500,
    });
  });

  test("keeps the whole course of a long download in the points allowed", () => {
    const history = new SpeedHistory();
    for (let second = 0; second < LIMITS.speedPoints; second++) history.add(1000, second);
    expect(history.snapshot().points).toHaveLength(LIMITS.speedPoints);
    history.add(1000, 1000);
    const { stepMs, points, averageBps, peakBps } = history.snapshot();
    expect(stepMs).toBe(2000);
    expect(points).toHaveLength(LIMITS.speedPoints / 2 + 1);
    // Rounded averages of 0 and 1, 2 and 3; the new second stands alone.
    expect(points.slice(0, 2)).toEqual([1, 3]);
    expect(points.at(-1)).toBe(1000);
    expect(peakBps).toBe(1000);
    expect(averageBps).toBeCloseTo(((299 * 300) / 2 + 1000) / 301, 9);

    for (let hour = 0; hour < 48; hour++) history.add(3_600_000, 50);
    const long = history.snapshot();
    expect(long.points.length).toBeLessThanOrEqual(LIMITS.speedPoints);
    expect(long.points.length * long.stepMs).toBeGreaterThanOrEqual(long.activeMs);
    expect(long.activeMs).toBe(301_000 + 48 * 3_600_000);
  });

  test("goes on from a stored history as if it never stopped", () => {
    const whole = new SpeedHistory();
    whole.add(2500, 400);
    const resumed = new SpeedHistory(whole.snapshot());
    for (const history of [whole, resumed]) history.add(1500, 800);
    expect(resumed.snapshot()).toEqual(whole.snapshot());
    expect(resumed.snapshot().points).toEqual([400, 400, 600, 800]);
  });

  test("keeps the same average however often it is stopped", () => {
    const whole = new SpeedHistory();
    let resumed = new SpeedHistory();
    for (const bps of [100, 101, 101, 7, 8, 8]) {
      whole.add(1000, bps);
      resumed = new SpeedHistory(resumed.snapshot());
      resumed.add(1000, bps);
    }
    expect(resumed.snapshot().averageBps).toBeCloseTo(whole.snapshot().averageBps, 9);
    expect(whole.snapshot().averageBps).toBeCloseTo(325 / 6, 9);
  });
});

describe("SpeedSampler", () => {
  test("counts the time since the last snapshot, and a long silence only in part", () => {
    const sampler = new SpeedSampler(new SpeedHistory(), 1000);
    sampler.sample(2000, { speedBps: 100, doneBytes: 100 });
    sampler.sample(3_600_000, { speedBps: 100, doneBytes: 200 });
    // A clock set back counts for nothing.
    sampler.sample(5000, { speedBps: 100, doneBytes: 300 });
    expect(sampler.history.snapshot().activeMs).toBe(1000 + LONGEST_GAP_MS);
  });

  test("leaves out looking up and putting together", () => {
    const sampler = new SpeedSampler(new SpeedHistory(), 0);
    sampler.sample(3000, { phase: "resolving", speedBps: 0, doneBytes: 0 });
    sampler.sample(4000, { phase: "downloading", speedBps: 100, doneBytes: 100 });
    sampler.sample(9000, { phase: "post-processing", speedBps: 0, doneBytes: 100 });
    expect(sampler.history.snapshot()).toMatchObject({ points: [100], activeMs: 1000 });
  });

  test("gives last bytes without a speed the speed before, but a stalled download none", () => {
    const sampler = new SpeedSampler(new SpeedHistory(), 0);
    sampler.sample(1000, { speedBps: 100, doneBytes: 100 });
    sampler.sample(2000, { speedBps: 0, doneBytes: 200 });
    sampler.sample(3000, { speedBps: 0, doneBytes: 200 });
    expect(sampler.history.snapshot().points).toEqual([100, 100, 0]);
  });
});
