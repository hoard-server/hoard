import { type EnginePhase, type EngineProgress } from "../ports/DownloadEngine.ts";
import { type JobSpeed, LIMITS } from "../../domain/Job.ts";

/** What each point of a new download covers. */
const FIRST_STEP_MS = 1000;

/**
 * The most time one snapshot counts for. Engines report about every second, so
 * a longer silence is mostly not downloading: a sleeping computer, or a lookup.
 */
export const LONGEST_GAP_MS = 5000;

/** The history of a job whose speed was never kept. */
export const NO_SPEED: JobSpeed = {
  stepMs: FIRST_STEP_MS,
  points: [],
  peakBps: 0,
  averageBps: 0,
  activeMs: 0,
};

/** Bytes that came in `ms` milliseconds. */
interface Part {
  ms: number;
  bytes: number;
}

const bpsOf = ({ ms, bytes }: Part): number => (ms === 0 ? 0 : Math.round((bytes * 1000) / ms));

/**
 * Gathers a job's speed into at most `LIMITS.speedPoints` points. Once they are
 * full, each two become one and a point covers twice the time, so a download
 * of any length keeps its whole course.
 */
export class SpeedHistory {
  private stepMs: number;
  /** Every step in order; only the last may be shorter than `stepMs`. */
  private readonly parts: Array<Part>;
  private peakBps: number;
  private readonly total: Part;

  /** @param from - A history to go on from, as {@link snapshot} gave it. */
  constructor(from: JobSpeed = NO_SPEED) {
    this.stepMs = from.stepMs;
    this.peakBps = from.peakBps;
    this.total = { ms: from.activeMs, bytes: (from.averageBps * from.activeMs) / 1000 };
    this.parts = from.points.map((bps, index) => {
      const ms = Math.min(from.stepMs, from.activeMs - index * from.stepMs);
      return { ms, bytes: (bps * ms) / 1000 };
    });
  }

  /** Counts `ms` milliseconds of downloading at `bps` bytes per second. */
  add(ms: number, bps: number): void {
    if (ms <= 0) return;
    this.peakBps = Math.max(this.peakBps, bps);
    let left = ms;
    while (left > 0) {
      const part = this.openPart();
      const taken = Math.min(left, this.stepMs - part.ms);
      for (const sum of [part, this.total]) {
        sum.ms += taken;
        sum.bytes += (bps * taken) / 1000;
      }
      left -= taken;
    }
  }

  /**
   * The history so far. The average is not rounded: the total is told from it
   * when a paused download goes on.
   */
  snapshot(): JobSpeed {
    return {
      stepMs: this.stepMs,
      points: this.parts.map(bpsOf),
      peakBps: Math.round(this.peakBps),
      averageBps: this.total.ms === 0 ? 0 : (this.total.bytes * 1000) / this.total.ms,
      activeMs: this.total.ms,
    };
  }

  /** The step that still has room, a new one when the last is full. */
  private openPart(): Part {
    const last = this.parts.at(-1);
    if (last !== undefined && last.ms < this.stepMs) return last;
    if (this.parts.length >= LIMITS.speedPoints) this.halve();
    const next = this.parts.at(-1);
    // An odd number of points leaves a last one that is only half full now.
    if (next !== undefined && next.ms < this.stepMs) return next;
    const part = { ms: 0, bytes: 0 };
    this.parts.push(part);
    return part;
  }

  /** Makes one point of each two, and doubles what a point covers. */
  private halve(): void {
    const pairs = this.parts.splice(0);
    for (let index = 0; index < pairs.length; index += 2) {
      const both = pairs.slice(index, index + 2);
      this.parts.push({
        ms: both.reduce((sum, { ms }) => sum + ms, 0),
        bytes: both.reduce((sum, { bytes }) => sum + bytes, 0),
      });
    }
    this.stepMs *= 2;
  }
}

const isDownloading = (phase: EnginePhase | undefined): boolean =>
  phase === undefined || phase === "downloading";

/**
 * Feeds one run's snapshots into a job's history. Each snapshot tells the speed
 * of the time since the one before it; looking up and putting together count
 * for nothing.
 */
export class SpeedSampler {
  private lastBps = 0;
  private lastBytes = 0;

  /**
   * @param history - Where the speed goes, continued from earlier runs.
   * @param lastAt - When the run began, in milliseconds.
   */
  constructor(
    readonly history: SpeedHistory,
    private lastAt: number,
  ) {}

  /** Counts the time up to `at`, when `progress` came. */
  sample(
    at: number,
    { phase, speedBps, doneBytes }: Pick<EngineProgress, "phase" | "speedBps" | "doneBytes">,
  ): void {
    const ms = Math.min(at - this.lastAt, LONGEST_GAP_MS);
    // yt-dlp gives no speed with a stream's last bytes, which came as fast as those before.
    const bps = speedBps === 0 && doneBytes > this.lastBytes ? this.lastBps : speedBps;
    this.lastAt = at;
    this.lastBytes = doneBytes;
    if (!isDownloading(phase)) return;
    this.lastBps = bps;
    this.history.add(ms, bps);
  }
}
