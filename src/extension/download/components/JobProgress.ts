import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { isFinished, type Job, type JobState } from "../../../domain/Job.ts";
import { isDownloadedTorrentFile } from "../../../domain/Torrent.ts";
import { button } from "../../../ui/IconButton.ts";
import { blockMap, blocksOf } from "../../../ui/BlockMap.ts";
import { meter, percentOf } from "../../../ui/Meter.ts";
import { PEERS_HINT, PEERS_LABEL } from "../../../ui/torrentModel.ts";
import { Notice } from "../../../ui/Notice.ts";
import { openQuestion } from "../../../ui/TorrentForm.ts";
import { CARD, FOCUS, HINT } from "../../../ui/tokens.ts";
import { ExtensionPage, FeatureStore } from "../../shared/Browser.ts";
import { OpenDashboard } from "../../shared/commands.ts";
import { formatBytes, formatEta, formatSpeed } from "../../shared/format.ts";
import {
  loading,
  REMOVED_TONE,
  STATE_BADGE,
  STATE_TONE,
  windowHeader,
} from "../../shared/parts.ts";
import { WatchJob } from "../queries/WatchJob.ts";
import { jobName } from "../services/jobName.ts";
import { JobsApi } from "../services/JobsApi.ts";
import type { Following } from "../services/watchJob.ts";
import { progressTitle } from "../titles.ts";

/** How each state reads to the user. */
export const STATE_LABEL: Readonly<Record<JobState, string>> = {
  queued: "Queued",
  resolving: "Resolving",
  downloading: "Downloading",
  "post-processing": "Processing",
  done: "Done",
  failed: "Failed",
  paused: "Paused",
};

const Action = Schema.Literals(["pause", "resume", "remove"]);

/** Facts the progress step reacts to. */
export const ProgressMessage = UiSchema.TaggedEnum({
  ClickedControl: { action: Action },
  ClickedOpenDashboard: {},
  ClickedAgain: {},
  /** The question about a downloaded torrent file was answered. */
  ClickedOpenTorrent: { url: Schema.String, name: Schema.String },
  ClickedNotNow: { name: Schema.String },
  SucceededControlJob: {},
  FailedControlJob: { reason: Schema.String },
  /** The watched job ended, well or not. */
  FinishedJob: { name: Schema.String, done: Schema.Boolean, asks: Schema.Boolean },
  CompletedAfterFinish: {},
});

/** What the progress step tells its parent. */
export const ProgressEvents = UiSchema.TaggedEnum({
  /** Its link is to be downloaded once more, though this one is not done. */
  AskedAgain: {},
  /** It is a torrent file, which is to be opened. */
  AskedOpen: { jobId: Schema.String, url: Schema.String, name: Schema.String },
});

/**
 * Pauses, resumes or removes a job. Removing stops an unfinished job and
 * deletes its partial files; this window never deletes a finished file. The
 * watched job shows the outcome.
 */
export class ControlJob extends Command.Service<ControlJob>()("extension/ControlJob", {
  args: { id: Schema.String, action: Action },
  success: ProgressMessage,
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id, action }) =>
        (action === "remove"
          ? Effect.asVoid(api.remove(id))
          : Effect.asVoid(api.control(id, action))
        ).pipe(
          Effect.match({
            onSuccess: () => ProgressMessage.SucceededControlJob(),
            onFailure: ({ reason }) => ProgressMessage.FailedControlJob({ reason }),
          }),
        );
    }),
  );
}

/** How long "Done" stays to be read before the window closes. */
const READ_DONE = "1 second";

/** What this browser is set to do once a download ended: say so, and close its window. */
export class AfterFinish extends Command.Service<AfterFinish>()("extension/AfterFinish", {
  args: {
    name: Schema.String,
    done: Schema.Boolean,
    /** Something in the window is still to be read or decided. */
    stay: Schema.Boolean,
    /** The notification was shown already. */
    told: Schema.Boolean,
  },
  success: ProgressMessage,
}) {
  /** Runs over the settings and {@link ExtensionPage}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const features = yield* FeatureStore;
      const page = yield* ExtensionPage;
      return ({ name, done, stay, told }) =>
        Effect.gen(function* () {
          const { closeWhenDone, notify } = yield* features.load;
          if (notify && !told) {
            yield* Effect.ignore(page.notify(done ? "Download finished" : "Download failed", name));
          }
          if (!closeWhenDone || !done || stay) return;
          yield* Effect.sleep(READ_DONE);
          yield* page.close;
        }).pipe(Effect.ignore, Effect.as(ProgressMessage.CompletedAfterFinish()));
    }),
  );
}

/** A button for each change the job's state allows. */
const controls = (h: Html.H<typeof ProgressMessage.Type>, job: Job, busy: boolean) =>
  // A finished job has nothing to change, so it shows no empty row.
  isFinished(job.state)
    ? null
    : h.div.class("flex flex-wrap gap-2 pt-1").children(
        job.state === "paused"
          ? button(h, {
              kind: "icon-text",
              key: "resume",
              label: "Resume",
              icon: "resume",
              tone: "primary",
              disabled: busy,
              onClick: ProgressMessage.ClickedControl({ action: "resume" }),
            })
          : button(h, {
              kind: "icon-text",
              key: "pause",
              label: "Pause",
              icon: "pause",
              disabled: busy,
              onClick: ProgressMessage.ClickedControl({ action: "pause" }),
            }),
        button(h, {
          kind: "icon",
          key: "remove",
          label: "Remove",
          icon: "remove",
          tone: "danger",
          disabled: busy,
          onClick: ProgressMessage.ClickedControl({ action: "remove" }),
        }),
      );

/** One of a job's numbers, with what it is. */
const fact = <M>(h: Html.H<M>, name: string, value: string) =>
  h.div
    .key(name)
    .class("contents @2xl:flex @2xl:gap-2")
    .children(
      h.dt.class("text-slate-600 dark:text-slate-400").children(name),
      h.dd.class("font-medium tabular-nums").children(value),
    );

/**
 * Name, state, bar and numbers of one job over the window's whole width, and
 * its blocks folded away under them. The numbers share a row where they fit.
 */
const details = (
  h: Html.H<typeof ProgressMessage.Type>,
  { job, polling }: typeof Following.Type,
  reconnecting: boolean,
  busy: boolean,
) => {
  const { sizeBytes, doneBytes, speedBps, state } = job;
  const moving = state === "downloading";
  const peerless = job.waitingForPeers === true;
  const percent = percentOf(job);
  const blocks = blocksOf(job);
  const eta = moving ? formatEta(sizeBytes, doneBytes, speedBps) : null;

  return h.div.class("@container mt-4").children(
    h.div.class(`${CARD} min-w-0 space-y-4 p-4 @2xl:p-5 @2xl:[--block-size:0.875rem]`).children(
      h.p
        .class("line-clamp-3 text-base leading-snug font-semibold break-words")
        .attr("title", jobName(job))
        .children(jobName(job)),
      h.p.class("flex items-center justify-between gap-4").children(
        h.span
          .class(`${STATE_BADGE} ${STATE_TONE[peerless ? "queued" : state]}`)
          .attr("role", "status")
          .children(peerless ? PEERS_LABEL : STATE_LABEL[state]),
        percent === null
          ? null
          : h.span
              .class("text-3xl font-semibold tracking-tight tabular-nums")
              .children(`${percent}%`),
      ),
      meter(h, { label: "Download progress", percent, state, pieces: job.pieces }),
      h.dl
        .class(
          "grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1 text-sm @2xl:flex @2xl:flex-wrap @2xl:gap-x-8",
        )
        .children(
          fact(
            h,
            "Received",
            sizeBytes === null
              ? formatBytes(doneBytes)
              : `${formatBytes(doneBytes)} of ${formatBytes(sizeBytes)}`,
          ),
          moving ? fact(h, "Speed", formatSpeed(speedBps)) : null,
          eta === null ? null : fact(h, "Time left", eta),
        ),
      peerless ? h.p.class(HINT).children(PEERS_HINT) : null,
      job.error === null ? null : Notice(h, "danger", { announce: true }).children(job.error),
      reconnecting
        ? h.p.class(HINT).children("Can't reach the server. Trying again…")
        : polling === null || isFinished(state)
          ? null
          : h.p.class(HINT).children(`Updating every second. ${polling}.`),
      controls(h, job, busy),
      // The whole file, part by part. The browser keeps it open or closed as the numbers change.
      blocks === null
        ? null
        : h.details
            .key("blocks")
            .class("border-t border-slate-200 pt-3 text-sm dark:border-slate-700")
            .children(
              h.summary
                .class(
                  `w-fit cursor-pointer rounded-md font-medium tabular-nums pointer-coarse:py-3 ${FOCUS}`,
                )
                .children(
                  `Blocks: ${blocks.filter((fill) => fill === "all").length} of ${blocks.length}`,
                ),
              h.div.class("mt-3").children(blockMap(h, blocks)),
            ),
    ),
  );
};

/**
 * A job that is gone from the server: not an error, and nothing more will
 * happen here. `job` is the job as last seen, when the window saw it.
 */
const removed = (h: Html.H<typeof ProgressMessage.Type>, job: Job | null) =>
  h.div
    .class(`${CARD} mt-5 space-y-2 p-4`)
    .children(
      job === null
        ? null
        : h.p.class("font-mono text-[0.9375rem] font-medium break-all").children(jobName(job)),
      h.p.class(`${STATE_BADGE} ${REMOVED_TONE}`).attr("role", "status").children("Removed"),
      h.p
        .class(HINT)
        .children(
          "This download was removed from Hoard. Nothing more will happen here; you can close this window.",
        ),
    );

/** The whole step, to keep the focus when the question that had it goes. */
const Progress = Html.ref("Progress", "section");

const focusProgress = HtmlCommand.focus(Progress, () => ProgressMessage.CompletedAfterFinish());

/** Step 2, without its Layers, for tests. */
export const JobProgressNoDeps = Html.component({
  name: "JobProgress",
  props: Schema.Struct({
    id: Schema.String,
    /** What went wrong beside the download itself, such as a subtitle file. */
    notice: Schema.NullOr(Schema.String),
    /** It was there before this window, which was opened to add its link again. */
    already: Schema.Boolean,
  }),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** How it ended, as last seen: acted on once, however often the server says so. */
    ended: Schema.NullOr(Schema.Literals(["done", "failed"])),
    /** The torrent file it downloaded stays a file. */
    declined: Schema.Boolean,
  }),
  message: ProgressMessage,
  events: ProgressEvents,
  queries: {
    watch: {
      query: WatchJob,
      args: ({ props }) => ({ id: props.id }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) &&
        result.value._tag !== "Removed" &&
        isFinished(result.value.job.state)
          ? ProgressMessage.FinishedJob({
              name: jobName(result.value.job),
              done: result.value.job.state === "done",
              asks: isDownloadedTorrentFile(result.value.job),
            })
          : undefined,
    },
  },
}).make({
  init: () => ({ error: null, ended: null, declined: false }),
  update: {
    ClickedControl: ($, { action }) =>
      $.evolve({ error: null }).run(ControlJob.make({ id: $.props.id, action })),
    ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    ClickedAgain: ($) => $.emit(ProgressEvents.AskedAgain()),
    ClickedOpenTorrent: ($, { url, name }) =>
      $.emit(ProgressEvents.AskedOpen({ jobId: $.props.id, url, name })),
    // The window may close now, as it would have for any other file.
    ClickedNotNow: ($, { name }) =>
      $.evolve({ declined: true })
        .run(focusProgress)
        .run(
          AfterFinish.make({
            name,
            done: true,
            stay: $.props.notice !== null || $.props.already,
            told: true,
          }),
        ),
    SucceededControlJob: ($) => $.model,
    FinishedJob: ($, { name, done, asks }) => {
      const ended = done ? "done" : "failed";
      return $.model.ended === ended
        ? $.model
        : $.evolve({ ended }).run(
            // A repeated link is still to be sent again, or not.
            AfterFinish.make({
              name,
              done,
              stay: asks || $.props.notice !== null || $.props.already,
              told: false,
            }),
          );
    },
    CompletedAfterFinish: ($) => $.model,
    FailedControlJob: ($, { reason }) => $.evolve({ error: reason }),
  },
  head: ($) => [
    Head.title(
      progressTitle(
        AsyncResult.isSuccess($.queries.watch) ? $.queries.watch.value : null,
        AsyncResult.isFailure($.queries.watch),
      ),
    ),
  ],
  view: (h, model) => {
    const watched = Option.getOrNull(AsyncResult.value(h.queries.watch));
    const openable =
      watched !== null && watched._tag !== "Removed" && isDownloadedTorrentFile(watched.job)
        ? watched.job
        : null;
    return h.section
      .ref(Progress)
      .attr("tabindex", "-1")
      .class("flex flex-col outline-none")
      .children(
        windowHeader(h, "Hoard download", ProgressMessage.ClickedOpenDashboard()),
        // Also once it ended: the link this window was opened for is still not sent.
        h.props.already
          ? h.div
              .class("mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm")
              .children(
                h.p.children(
                  model.ended === null
                    ? "This link is in your list already, so here is how far it is."
                    : "This link was in your list already.",
                ),
                h.button
                  .class(
                    `min-h-8 cursor-pointer rounded-md px-2 font-medium underline underline-offset-4 hover:bg-slate-900/5 pointer-coarse:min-h-11 dark:hover:bg-white/8 ${FOCUS}`,
                  )
                  .attr("type", "button")
                  .on("click", ProgressMessage.ClickedAgain())
                  .children("Download again anyway"),
              )
          : null,
        openable === null || model.declined
          ? null
          : h.div.class("mt-4").children(
              openQuestion(h, {
                name: jobName(openable),
                busy: false,
                onOpen: ProgressMessage.ClickedOpenTorrent({
                  url: openable.url,
                  name: jobName(openable),
                }),
                onDecline: ProgressMessage.ClickedNotNow({ name: jobName(openable) }),
              }),
            ),
        AsyncResult.match(h.queries.watch, {
          onInitial: () =>
            loading(h, { title: "Connecting to Hoard", note: "Your download has been sent" }),
          onFailure: () =>
            Notice(h, "danger", { announce: true, className: "mt-5" }).children(
              Option.match(AsyncResult.error(h.queries.watch), {
                onNone: () => "Lost track of this job.",
                onSome: ({ reason }) => reason,
              }),
            ),
          onSuccess: ({ value, waiting }) =>
            value._tag === "Removed"
              ? removed(h, value.job)
              : details(h, value, waiting, h.isRunning(ControlJob)),
        }),
        h.props.notice === null
          ? null
          : Notice(h, "warning", { announce: true, className: "mt-3" }).children(h.props.notice),
        model.error === null
          ? null
          : Notice(h, "danger", { announce: true, className: "mt-3" }).children(model.error),
      );
  },
});

/** Step 2: follow and control one job. Entry modules provide the platform. */
export const JobProgress = JobProgressNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(WatchJob.layer, ControlJob.layer, AfterFinish.layer, OpenDashboard.layer).pipe(
      Layer.provide(JobsApi.layer),
    ),
  ),
);
