/**
 * What the details of a download show, one function for each tab: its facts,
 * the blocks of its file, its speed and its log.
 */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ApiError } from "../../../domain/ApiError.ts";
import {
  isFinished,
  type Job,
  type JobEngine,
  type JobLogEntry,
  type JobSpeed,
  type LogLevel,
  type Media,
} from "../../../domain/Job.ts";
import { Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { blockMap, blocksOf, blockWords } from "../../../ui/BlockMap.ts";
import { percentOf } from "../../../ui/Meter.ts";
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  formatLogTime,
  formatSpeed,
} from "../../shared/format.ts";
import { waiting } from "../../shared/parts.ts";
import type { DetailsH as H } from "../components/detailsModel.ts";
import { statusLabel } from "./RowCells.ts";

/** What downloads it, in words. */
const ENGINE_LABEL: Readonly<Record<JobEngine, string>> = {
  aria2: "aria2, for direct links",
  ytdlp: "yt-dlp, for pages with video or sound",
  torrent: "aria2, from the torrent's peers",
  auto: "Chosen when it starts",
};

/** What is taken from a page, such as `Video up to 1080p, subtitles en, ja`. */
export const mediaWords = ({ kind, maxHeight, subtitles = [] }: Media): string => {
  if (kind === "audio") return "Sound only";
  const video = maxHeight === null ? "Best video" : `Video up to ${maxHeight}p`;
  return subtitles.length === 0
    ? video
    : `${video}, subtitles ${subtitles.map(({ lang, auto }) => (auto ? `${lang} (automatic)` : lang)).join(", ")}`;
};

/** How much has arrived, such as `1.0 GiB of 4.0 GiB (25%)`. */
export const sizeWords = (job: Pick<Job, "state" | "sizeBytes" | "doneBytes">): string => {
  if (job.sizeBytes === null) {
    return job.doneBytes === 0 ? "Unknown" : `${formatBytes(job.doneBytes)} so far`;
  }
  if (job.state === "done") return formatBytes(job.sizeBytes);
  const percent = percentOf(job);
  const amount = `${formatBytes(job.doneBytes)} of ${formatBytes(job.sizeBytes)}`;
  return percent === null ? amount : `${amount} (${percent}%)`;
};

/** Each level's colour, and the word that goes with it, so it is not told by colour alone. */
const LEVEL: Readonly<Record<LogLevel, { readonly word: string | null; readonly tone: string }>> = {
  info: { word: null, tone: "" },
  warning: { word: "Warning", tone: "text-amber-800 dark:text-amber-300" },
  error: { word: "Error", tone: "text-red-700 dark:text-red-400" },
};

/** One entry: when, how serious, and what happened. */
const entry = (h: H, { id, at, level, text }: JobLogEntry) => {
  const { word, tone } = LEVEL[level];
  return h.li
    .key(String(id))
    .class("log-entry")
    .children(
      h.time
        .class("text-slate-500 tabular-nums dark:text-slate-400")
        .attrs({ datetime: at, title: formatDateTime(at) })
        .children(formatLogTime(at)),
      h.span
        .class(`min-w-0 wrap-anywhere ${tone}`)
        .children(word === null ? null : h.span.class("font-semibold").children(`${word}: `), text),
    );
};

/** The entries, newest first, or why there are none; both when only the last refresh failed. */
export const logTab = (
  h: H,
  log: AsyncResult.AsyncResult<ReadonlyArray<JobLogEntry>, ApiError>,
) => {
  const entries = Option.getOrNull(AsyncResult.value(log));
  const problem = Option.match(AsyncResult.error(log), {
    onNone: () => null,
    onSome: ({ reason }) =>
      Notice(h, "danger", { className: "mb-2" }).key("problem").children(reason),
  });
  if (entries === null) return problem ?? waiting(h, "Loading the log…");
  const list =
    entries.length === 0
      ? h.p.class(HINT).children("Nothing was logged for this download.")
      : h.ol
          .class("log")
          .attrs({ "aria-label": "Log, newest first", role: "list" })
          .children(entries.toReversed().map((one) => entry(h, one)));
  return [problem, list.key("entries")];
};

/** One fact: its name and its value. */
const fact = (h: H, name: string, value: string | null) =>
  value === null
    ? null
    : h.div
        .key(name)
        .class("min-w-0")
        .children(
          h.dt.class("text-xs text-slate-500 dark:text-slate-400").children(name),
          h.dd.class("mt-0.5 text-sm wrap-anywhere").children(value),
        );

/** Everything known of the download but its blocks, its speed and its log. */
export const generalTab = (h: H, job: Job, category: string | null, source: string | null) => {
  const added = formatDateTime(job.createdAt);
  return [
    h.p.key("state").children(statusLabel(h, job.state)),
    job.error === null
      ? null
      : Notice(h, job.state === "failed" ? "danger" : "warning", { className: "mt-3" })
          .key("error")
          .children(job.error),
    h.dl
      .key("facts")
      .class("details-facts mt-4")
      .children(
        fact(h, "Size", sizeWords(job)),
        fact(h, "Speed", job.state === "downloading" ? formatSpeed(job.speedBps) : null),
        fact(h, "Category", category),
        fact(
          h,
          "Saved in",
          job.state !== "done"
            ? null
            : job.folder === ""
              ? "The download folder"
              : `The folder ${job.folder}`,
        ),
        fact(h, "Downloaded by", ENGINE_LABEL[job.engine]),
        fact(h, "Takes", job.media === null ? null : mediaWords(job.media)),
        fact(h, "Added", source === null ? added : `${added}, ${source}`),
        fact(h, "Finished", job.finishedAt === null ? null : formatDateTime(job.finishedAt)),
        h.div
          .key("address")
          .class("col-span-full min-w-0")
          .children(
            h.dt.class("text-xs text-slate-500 dark:text-slate-400").children("Address"),
            h.dd.class("mt-0.5 font-mono text-xs wrap-anywhere").children(job.url),
          ),
      ),
  ];
};

/** The file as blocks, with how many have arrived, or that its size is not known. */
export const progressTab = (h: H, job: Job) => {
  const all = blocksOf(job);
  const each =
    all === null || job.sizeBytes === null
      ? ""
      : `, about ${formatBytes(job.sizeBytes / all.length)} each`;
  return [
    h.div
      .key("numbers")
      .class("mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1")
      .children(
        h.p.class("text-sm font-medium tabular-nums").children(sizeWords(job)),
        all === null
          ? null
          : h.p.class(`${HINT} tabular-nums`).children(`${blockWords(all)}${each}`),
      ),
    all === null
      ? h.p
          .key("blocks")
          .class(HINT)
          .children("The blocks show once the size of the file is known.")
      : blockMap(h, all).key("blocks"),
  ];
};

/** The speed in numbers; the graph, a component of its own, goes under them. */
export const speedFacts = (h: H, speed: JobSpeed) =>
  h.dl
    .key("facts")
    .class("details-facts speed-facts")
    .children(
      fact(h, "Average speed", formatSpeed(speed.averageBps)),
      fact(h, "Highest speed", formatSpeed(speed.peakBps)),
      fact(h, "Download time", formatDuration(speed.activeMs / 1000)),
    );

/** Why there is no graph. */
export const noSpeed = (h: H, { state }: Pick<Job, "state">) =>
  h.p
    .key("none")
    .class(HINT)
    .children(
      isFinished(state)
        ? "No speed was kept for this download. It was very short, or older than this feature."
        : "The graph starts with the download.",
    );
