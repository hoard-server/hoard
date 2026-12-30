/** The cells of a job's row that only show: its state, its bar and numbers, and where it comes from. */
import type { Html } from "effect/ui/html";

import type { Job, JobState } from "../../../domain/Job.ts";
import { icon, type IconName } from "../../../ui/icons.ts";
import { meter, percentOf } from "../../../ui/Meter.ts";
import { PEERS_HINT, PEERS_LABEL } from "../../../ui/torrentModel.ts";
import {
  formatAdded,
  formatBytes,
  formatDateTime,
  formatEta,
  formatSpeed,
} from "../../shared/format.ts";
import { ENGINE_NAME, jobHost, jobName, STATE_LABEL } from "../../shared/parts.ts";
import type { H } from "../components/model.ts";
import { hasProgress } from "../list.ts";
import type { ColumnKey } from "../listLayout.ts";

interface Look {
  readonly icon: IconName;
  readonly tone: string;
  readonly spin?: boolean;
}

/** Each state's icon and colour, so the column reads by shape, colour and word. */
const STATE_LOOK: Readonly<Record<JobState, Look>> = {
  queued: { icon: "queued", tone: "text-slate-500 dark:text-slate-400" },
  resolving: { icon: "loading", tone: "text-sky-700 dark:text-sky-300", spin: true },
  downloading: { icon: "downloading", tone: "text-emerald-700 dark:text-emerald-400" },
  "post-processing": { icon: "loading", tone: "text-sky-700 dark:text-sky-300", spin: true },
  done: { icon: "done", tone: "text-emerald-700 dark:text-emerald-400" },
  failed: { icon: "failed", tone: "text-red-700 dark:text-red-400" },
  paused: { icon: "paused", tone: "text-amber-700 dark:text-amber-400" },
};

/** An en dash for a number that doesn't apply, hidden from screen readers with words instead. */
export const none = (h: H, words: string) =>
  h.span.children(
    h.span.class("text-slate-400 dark:text-slate-600").attr("aria-hidden", "true").children("–"),
    h.span.class("sr-only").children(words),
  );

/** A torrent nobody sends anything: it runs, but looks like what waits. */
const PEERS_LOOK: Look = STATE_LOOK.queued;

/** A finished torrent that is sent to others. */
const UPLOAD_LOOK: Look = { icon: "upload", tone: "text-orange-700 dark:text-orange-400" };
const UPLOAD_HINT = "Finished. It is uploaded to others now.";

/** The state as an icon and a word; `place` is a card's place in the queue, a table's has a column. */
export const statusLabel = <M>(
  h: Html.H<M>,
  {
    state,
    waitingForPeers = false,
    uploading = false,
  }: Pick<Job, "state" | "waitingForPeers" | "uploading">,
  place: number | null = null,
) => {
  const look = waitingForPeers ? PEERS_LOOK : uploading ? UPLOAD_LOOK : STATE_LOOK[state];
  return h.span
    .class(`inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap ${look.tone}`)
    .attr("title", waitingForPeers ? PEERS_HINT : uploading ? UPLOAD_HINT : undefined)
    .children(
      icon(h, look.icon, { size: "size-4", spin: look.spin ?? false }),
      waitingForPeers ? PEERS_LABEL : uploading ? "Uploading" : STATE_LABEL[state],
      place === null
        ? null
        : h.span.class("queue-place font-normal tabular-nums").children(`· number ${place}`),
    );
};

/** The bar, and the numbers a card shows with it: the table has columns for those. */
export const progressCell = (h: H, job: Job, name: string) => {
  const percent = percentOf(job);
  const moving = job.state === "downloading";
  // Nothing to say before the first byte of a file of unknown size.
  const amount =
    job.sizeBytes === null
      ? job.doneBytes === 0
        ? ""
        : formatBytes(job.doneBytes)
      : `${formatBytes(job.doneBytes)} of ${formatBytes(job.sizeBytes)}`;
  const eta = moving ? formatEta(job.sizeBytes, job.doneBytes, job.speedBps) : null;
  // A job that hasn't started has nothing to say beside its empty bar.
  const quiet = percent === null && !moving && amount === "";
  return h.div.class("progress-cell min-w-0 space-y-1.5").children(
    quiet
      ? null
      : h.p
          .class("progress-numbers text-xs text-slate-500 tabular-nums dark:text-slate-400")
          .children(
            h.span
              .class("font-medium text-slate-700 dark:text-slate-200")
              .class("whitespace-nowrap")
              .attr("data-empty", percent === null && !moving ? "" : undefined)
              .children(percent === null ? (moving ? "Unknown size" : "–") : `${percent}%`),
            h.span.class("truncate").children(amount),
            // A card has no speed or time-left columns: they follow the numbers under the bar.
            moving
              ? h.span
                  .class("progress-rate")
                  .children(
                    eta === null
                      ? formatSpeed(job.speedBps)
                      : `${formatSpeed(job.speedBps)} · ${eta} left`,
                  )
              : null,
          ),
    meter(h, {
      label: `Progress of ${name}`,
      percent,
      state: job.state,
      pieces: job.pieces,
      thin: true,
    }),
  );
};

/** What {@link columnCell} needs besides its job. */
export interface CellContext {
  readonly now: number;
  readonly categoryName: string;
  readonly queue: { readonly place: number } | null;
  readonly queueColumn: boolean;
}

/** A moment, short, with the whole of it as its tooltip. */
const moment = (h: H, iso: string, now: number) =>
  h.time.attrs({ datetime: iso, title: formatDateTime(iso) }).children(formatAdded(iso, now));

/** Text that may be cut short, whole in its tooltip. */
const cut = (h: H, text: string) =>
  h.span.class("block truncate").attr("title", text).children(text);

/** What a job's row says in a column. */
export const columnCell = (h: H, job: Job, key: ColumnKey, context: CellContext) => {
  const moving = job.state === "downloading";
  switch (key) {
    case "size":
      return job.sizeBytes === null ? none(h, "Unknown size") : formatBytes(job.sizeBytes);
    case "downloaded":
      return job.doneBytes === 0 ? none(h, "Nothing yet") : formatBytes(job.doneBytes);
    case "status":
      return statusLabel(h, job, context.queueColumn ? (context.queue?.place ?? null) : null);
    case "percent": {
      const percent = hasProgress(job) ? percentOf(job) : null;
      return percent === null
        ? none(h, hasProgress(job) ? "Unknown" : "Not started")
        : `${percent}%`;
    }
    case "progress":
      return hasProgress(job) ? progressCell(h, job, jobName(job)) : none(h, "Not started");
    case "speed":
      return moving ? formatSpeed(job.speedBps) : none(h, "Not moving");
    case "upload":
      return job.uploadBps === undefined || job.uploadBps === 0
        ? none(h, "Nothing is sent")
        : formatSpeed(job.uploadBps);
    case "eta":
      return (
        (moving ? formatEta(job.sizeBytes, job.doneBytes, job.speedBps) : null) ??
        none(h, "Unknown")
      );
    case "added":
      return moment(h, job.createdAt, context.now);
    case "finished":
      return job.finishedAt === null
        ? none(h, job.state === "done" ? "Finish time unknown" : "Not finished")
        : moment(h, job.finishedAt, context.now);
    case "site":
      return cut(h, jobHost(job));
    case "category":
      return cut(h, context.categoryName);
    case "engine":
      return cut(h, ENGINE_NAME[job.engine]);
  }
};

/**
 * Where a job comes from, in one run of text cut once at its end:
 * host · who added it, then a failed job's error in the danger colour.
 * The whole line is its tooltip.
 */
export const metaLine = (h: H, job: Job, source: string | null, failed: boolean) => {
  const host = jobHost(job);
  const words = [host, source, failed ? job.error : null].filter(
    (part): part is string => part !== null,
  );
  const segments = [
    h.span.key("host").children(host),
    source === null ? null : h.span.key("source").children(source),
    failed ? h.span.key("error").class("text-red-700 dark:text-red-400").children(job.error) : null,
  ].filter((segment) => segment !== null);
  return h.p
    .class("meta")
    .attr("title", words.join(" · "))
    .children(
      segments.flatMap((segment, index) => [
        index === 0 ? null : h.span.key(`sep:${index}`).class("sep").children(" · "),
        segment,
      ]),
    );
};
