/**
 * What the details of a download show, one function for each tab: its facts,
 * a torrent's files, the blocks of its file, its speed and its log.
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
import type { Category } from "../../../domain/Category.ts";
import type { JobTorrent, TorrentInfo } from "../../../domain/Torrent.ts";
import { button } from "../../../ui/IconButton.ts";
import { fileList } from "../../../ui/TorrentForm.ts";
import { changedFiles, PEERS_HINT, type Picks, takenFiles } from "../../../ui/torrentModel.ts";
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
import { DetailsMessage, type DetailsH as H } from "../components/detailsModel.ts";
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

/** What was sent to others, and how that compares to the torrent's size; `null` for nothing. */
export const uploadedWords = ({
  uploadedBytes = 0,
  sizeBytes,
  uploading,
}: Pick<Job, "uploadedBytes" | "sizeBytes" | "uploading">): string | null => {
  if (uploadedBytes === 0 && uploading !== true) return null;
  const amount = formatBytes(uploadedBytes);
  return sizeBytes === null || sizeBytes === 0
    ? amount
    : `${amount} (ratio ${(uploadedBytes / sizeBytes).toFixed(2)})`;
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
export const generalTab = (
  h: H,
  job: Job,
  category: string | null,
  source: string | null,
  actionError: string | null,
) => {
  const added = formatDateTime(job.createdAt);
  return [
    h.div
      .key("state")
      .class("flex flex-wrap items-center gap-x-4 gap-y-2")
      .children(
        statusLabel(h, job),
        job.uploading === true
          ? button(h, {
              kind: "icon-text",
              key: "stop-upload",
              label: "Stop uploading",
              icon: "pause",
              onClick: DetailsMessage.ClickedStopUpload(),
            })
          : null,
      ),
    actionError === null
      ? null
      : Notice(h, "danger", { announce: true, className: "mt-3" })
          .key("action-error")
          .children(actionError),
    job.waitingForPeers === true
      ? h.p.key("peers").class(`mt-1 ${HINT}`).children(PEERS_HINT)
      : null,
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
        fact(h, "Uploaded", uploadedWords(job)),
        fact(
          h,
          "Upload speed",
          job.uploading === true || (job.uploadBps ?? 0) > 0
            ? formatSpeed(job.uploadBps ?? 0)
            : null,
        ),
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

/** `1 file`, `12 files`. */
const filesWord = (count: number): string =>
  `${count.toLocaleString("en")} ${count === 1 ? "file" : "files"}`;

/** What applying would change, such as `Not applied yet: downloads 2 more files, skips 1 file.` */
const changeWords = (added: number, dropped: number): string =>
  `Not applied yet: ${[
    added === 0
      ? null
      : `downloads ${added.toLocaleString("en")} more ${added === 1 ? "file" : "files"}`,
    dropped === 0 ? null : `skips ${filesWord(dropped)}`,
  ]
    .filter((part) => part !== null)
    .join(", ")}.`;

/** What the ticks of a torrent's files mean, and whether they can be changed. */
const ticksMean = (job: Job, alone: boolean): string => {
  if (job.state === "done") return "Ticked files were downloaded, the others were skipped.";
  if (job.state === "failed") return "This download has ended, so its files can't be changed.";
  if (alone) return "This torrent is a single file.";
  return "Ticked files are downloaded, the others are skipped. You can change this at any time until the download is finished.";
};

/** A torrent's files: which are downloaded and which are skipped, and the change of that. */
export const filesTab = (
  h: H,
  options: {
    readonly job: Job;
    readonly torrent: AsyncResult.AsyncResult<JobTorrent, ApiError>;
    /** The choice the server has, and as it is ticked now; `null` while the list is not known. */
    readonly files: {
      readonly info: TorrentInfo;
      readonly kept: Picks;
      readonly picks: Picks;
    } | null;
    /** Bytes that have arrived of each file, for an unfinished one; `null` while not known. */
    readonly arrived: ReadonlyArray<number> | null;
    /** Why the last change could not be applied. */
    readonly error: string | null;
    readonly categories: ReadonlyArray<Category> | null;
    readonly applying: boolean;
  },
) => {
  const { job, torrent, files, applying } = options;
  const reason =
    options.error ??
    Option.getOrNull(Option.map(AsyncResult.error(torrent), (error) => error.reason));
  const problem =
    reason === null
      ? null
      : Notice(h, "danger", { announce: true }).key("problem").children(reason);
  if (files === null) {
    if (problem !== null) return problem;
    if (Option.isNone(AsyncResult.value(torrent))) return waiting(h, "Loading the files…");
    return h.p
      .key("no-list")
      .class(HINT)
      .children(
        isFinished(job.state)
          ? "The list of files never arrived."
          : "The list of files is not here yet. Hoard gets it from the people who share this torrent; it shows here once it arrives.",
      );
  }
  const { info, kept, picks } = files;
  const alone = info.files.length === 1;
  const locked = isFinished(job.state) || alone;
  const { added, dropped } = changedFiles(kept, picks);
  const changed = !locked && added + dropped > 0;
  const none = takenFiles(info, picks).length === 0;
  const doneBytes =
    job.state === "done"
      ? info.files.map(({ sizeBytes }) => sizeBytes)
      : job.state === "failed"
        ? []
        : options.arrived;
  return h.div
    .key("files")
    .class("details-files")
    .children(
      h.div
        .key("about")
        .class("min-w-0 space-y-3")
        .children(
          h.p.class(HINT).children(ticksMean(job, alone)),
          problem,
          h.p
            .key("change")
            .class("text-sm font-medium empty:hidden")
            .attr("role", "status")
            .children(
              !changed ? null : none ? "Tick at least one file." : changeWords(added, dropped),
            ),
          changed
            ? h.div
                .key("actions")
                .class("flex flex-wrap gap-2")
                .children(
                  button(h, {
                    kind: "icon-text",
                    tone: "primary",
                    key: "apply",
                    label: "Apply",
                    busyLabel: "Applying…",
                    icon: "check",
                    busy: applying,
                    softDisabled: none,
                    onClick: DetailsMessage.ClickedApplyFiles(),
                  }),
                  button(h, {
                    kind: "text",
                    key: "undo",
                    label: "Undo",
                    disabled: applying,
                    onClick: DetailsMessage.ClickedUndoFiles(),
                  }),
                )
            : null,
        ),
      fileList(h, {
        info,
        picks,
        categories: options.categories,
        disabled: applying,
        locked,
        progress:
          doneBytes === null
            ? undefined
            : {
                // Nothing arrives while it waits for peers, so its files wait too.
                state: job.waitingForPeers === true ? "queued" : job.state,
                kept,
                doneBytes,
              },
        onPick: (pick) => DetailsMessage.PickedFiles({ pick }),
      }).key("list"),
    );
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
      ...(speed.upload === undefined
        ? []
        : [
            fact(h, "Average upload", formatSpeed(speed.upload.averageBps)),
            fact(h, "Highest upload", formatSpeed(speed.upload.peakBps)),
          ]),
    );

/** Which line is which, once there are two. */
export const speedLegend = (h: H) =>
  h.div
    .key("legend")
    .class("swarm-legend mb-3")
    .children(
      h.span.key("download").attr("data-means", "have").children("Download"),
      h.span.key("upload").attr("data-means", "send").children("Upload"),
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
