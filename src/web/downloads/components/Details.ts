/**
 * The details of one download, in tabs: its facts, a torrent's files, the blocks
 * of its file, its speed and its log. On a wide window a panel under the list or at its right,
 * whose edge is dragged, or moved with the arrow keys, to resize it; on a phone
 * the body of a dialog. The log and the speed are asked for only while shown.
 */
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import type { ApiError } from "../../../domain/ApiError.ts";
import { Category } from "../../../domain/Category.ts";
import { isFinished, Job } from "../../../domain/Job.ts";
import type { FilesArrived, JobTorrent, TorrentInfo } from "../../../domain/Torrent.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { FOCUS, HINT } from "../../../ui/tokens.ts";
import {
  applyPick,
  changedFiles,
  type Picks,
  picksOf,
  sentFiles,
  takenFiles,
} from "../../../ui/torrentModel.ts";
import { jobName, waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { DetailsLayout, PANEL_SIZE } from "../../shell/Preferences.ts";
import { GetJobLog } from "../queries/GetJobLog.ts";
import { GetJobSpeed } from "../queries/GetJobSpeed.ts";
import { GetFilesArrived } from "../queries/GetFilesArrived.ts";
import { GetJobTorrent } from "../queries/GetJobTorrent.ts";
import { ChooseFiles } from "../commands.ts";
import { JobsApi } from "../services/JobsApi.ts";
import {
  filesTab,
  generalTab,
  logTab,
  noSpeed,
  progressTab,
  speedFacts,
} from "../views/DetailsTabs.ts";
import { scrollingName } from "../views/JobName.ts";
import { DetailsEvents, DetailsMessage, DetailsModel, type DetailsTab } from "./detailsModel.ts";
import { SpeedChart } from "./SpeedChart.ts";

export { DetailsEvents, DetailsMessage } from "./detailsModel.ts";

/** Wide enough for the panel at the right of the list. */
export const ROOMY = "(width >= 64rem)";

/** How far an arrow key moves the edge, in pixels. */
const KEY_STEP = 24;

const TABS: ReadonlyArray<{ readonly tab: DetailsTab; readonly label: string }> = [
  { tab: "general", label: "General" },
  { tab: "files", label: "Files" },
  { tab: "progress", label: "Progress" },
  { tab: "speed", label: "Speed" },
  { tab: "log", label: "Log" },
];

/** The tab shown: only a torrent has the one of files, which waits for the next torrent. */
const tabOf = ({ tab }: { readonly tab: DetailsTab }, job: Job | null): DetailsTab =>
  tab === "files" && job?.engine !== "torrent" ? "general" : tab;

/** The torrent's files with what was done to them, once their list is known. */
const filesOf = (
  job: Job | null,
  files: (typeof DetailsModel.Type)["files"],
  {
    torrent,
    arrived,
  }: {
    readonly torrent: AsyncResult.AsyncResult<JobTorrent, ApiError>;
    readonly arrived: AsyncResult.AsyncResult<FilesArrived, ApiError>;
  },
): {
  readonly id: string;
  readonly info: TorrentInfo;
  readonly kept: Picks;
  readonly picks: Picks;
} | null => {
  const known = Option.getOrNull(AsyncResult.value(torrent));
  if (job === null || known === null || known.info === null) return null;
  // Asked again and again, unlike the list: another page may change the choice.
  const { chosen } = Option.getOrElse(AsyncResult.value(arrived), () => known);
  const kept = picksOf(known.info, chosen);
  if (files?.id !== job.id) return { id: job.id, info: known.info, kept, picks: kept };
  // What was ticked and not applied by the time it finished is not what was downloaded.
  const picks =
    files.ticks === "applied" || (files.ticks === "changed" && !isFinished(job.state))
      ? files.picks
      : { ...files.picks, skipped: kept.skipped };
  return { id: job.id, info: known.info, kept: files.ticks === "applied" ? picks : kept, picks };
};

/** The panel, whose size is measured once the page has laid it out. */
const PanelRef = Html.ref("DetailsPanel", "section");

/** Where the panel is: at the right only while there is room for it. */
const sideOf = (layout: DetailsLayout, roomy: boolean): DetailsLayout["side"] =>
  roomy ? layout.side : "bottom";

/** The size kept for the side the panel is on. */
const keptSize = (layout: DetailsLayout, side: DetailsLayout["side"]): number =>
  side === "right" ? layout.width : layout.height;

const clamped = (size: number): number =>
  Math.round(Math.min(PANEL_SIZE.max, Math.max(PANEL_SIZE.min, size)));

/** Measures the panel along the way its edge moves; nothing to tell where it is not laid out. */
const measurePanel = (side: DetailsLayout["side"], f: (size: number) => DetailsMessage) =>
  HtmlCommand.measure(PanelRef, (box) =>
    f(
      Option.match(box, {
        onNone: () => 0,
        onSome: ({ width, height }) => (side === "right" ? width : height),
      }),
    ),
  );

/** How much larger a key makes the panel, or `undefined` for a key the edge leaves alone. */
const stepOf = (key: string, side: DetailsLayout["side"]): number | undefined => {
  const [larger, smaller] =
    side === "right" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  if (key === larger) return KEY_STEP;
  if (key === smaller) return -KEY_STEP;
  if (key === "Home") return -PANEL_SIZE.max;
  if (key === "End") return PANEL_SIZE.max;
  return undefined;
};

const lostSession = (result: AsyncResult.AsyncResult<unknown, ApiError>) =>
  Option.exists(AsyncResult.error(result), isSignedOut) ? DetailsMessage.LostSession() : undefined;

/** The details, without their Layers, for tests. */
export const DetailsNoDeps = Html.component({
  name: "Details",
  props: Schema.Struct({
    /** The download shown; `null` for none. */
    job: Schema.NullOr(Job),
    /** The one that was shown is no longer in the list. */
    gone: Schema.Boolean,
    category: Schema.NullOr(Schema.String),
    /** For the pictures of a torrent's files; `null` while not known. */
    categories: Schema.NullOr(Schema.Array(Category)),
    /** Who added it, such as `from dashboard`; `null` when that is not known. */
    source: Schema.NullOr(Schema.String),
    /** How the panel is laid out; `null` inside a dialog, which has its own frame. */
    layout: Schema.NullOr(DetailsLayout),
  }),
  model: DetailsModel,
  message: DetailsMessage,
  events: DetailsEvents,
  queries: {
    torrent: {
      query: GetJobTorrent,
      args: ({ model, props }) =>
        tabOf(model, props.job) === "files" && props.job !== null
          ? { id: props.job.id }
          : undefined,
      dropPrevious: true,
      onChange: lostSession,
    },
    arrived: {
      query: GetFilesArrived,
      args: ({ model, props }) =>
        tabOf(model, props.job) === "files" && props.job !== null
          ? { id: props.job.id, over: isFinished(props.job.state) }
          : undefined,
      dropPrevious: true,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? DetailsMessage.ReadChoice()
          : lostSession(result),
    },
    log: {
      query: GetJobLog,
      args: ({ model, props }) =>
        model.tab === "log" && props.job !== null ? { id: props.job.id } : undefined,
      // Another download's log would pass for this one's while this one loads.
      dropPrevious: true,
      onChange: lostSession,
    },
    speed: {
      query: GetJobSpeed,
      args: ({ model, props }) =>
        model.tab === "speed" && props.job !== null ? { id: props.job.id } : undefined,
      dropPrevious: true,
      onChange: lostSession,
    },
  },
}).make({
  init: () => ({ tab: "general" as const, files: null, roomy: false, size: null, drag: null }),
  update: {
    ChoseTab: ($, { tab }) => $.evolve({ tab }),
    ClickedCopyLink: ($) =>
      $.props.job === null
        ? $.model
        : $.emit(DetailsEvents.CopiedLink({ url: $.props.job.url, name: jobName($.props.job) })),
    ClickedClose: ($) => $.emit(DetailsEvents.Closed()),
    ClickedMove: ($) =>
      $.props.layout === null
        ? $.model
        : $.emit(
            DetailsEvents.ChangedLayout({
              layout: {
                ...$.props.layout,
                side: $.props.layout.side === "right" ? "bottom" : "right",
              },
            }),
          ),
    StartedResize: ($, { at }) => {
      const { layout } = $.props;
      if (layout === null) return $.model;
      const side = sideOf(layout, $.model.roomy);
      const from = keptSize(layout, side);
      return $.evolve({ drag: () => ({ at, from }), size: from }).run(
        measurePanel(side, (size) => DetailsMessage.MeasuredStart({ size })),
      );
    },
    MeasuredStart: ($, { size }) =>
      $.model.drag === null || size <= 0
        ? $.model
        : $.evolve({ drag: { at: $.model.drag.at, from: size } }),
    MovedEdge: ($, { at }) =>
      $.model.drag === null
        ? $.model
        : $.evolve({ size: clamped($.model.drag.from + $.model.drag.at - at) }),
    // The page may have held it below what was asked: what it became is kept.
    EndedResize: ($) =>
      $.model.drag === null || $.props.layout === null
        ? $.model
        : $.evolve({ drag: null }).run(
            measurePanel(sideOf($.props.layout, $.model.roomy), (size) =>
              DetailsMessage.Settled({ size }),
            ),
          ),
    CancelledResize: ($) => $.evolve({ drag: null, size: null }),
    SteppedEdge: ($, { by }) => {
      const { layout } = $.props;
      if (layout === null) return $.model;
      const side = sideOf(layout, $.model.roomy);
      return $.evolve({ size: clamped(($.model.size ?? keptSize(layout, side)) + by) }).run(
        measurePanel(side, (size) => DetailsMessage.Settled({ size })),
      );
    },
    Settled: ($, { size }) => {
      const { layout } = $.props;
      if (layout === null || $.model.drag !== null) return $.model;
      const side = sideOf(layout, $.model.roomy);
      const kept = clamped(size > 0 ? size : ($.model.size ?? keptSize(layout, side)));
      return $.evolve({ size: null }).emit(
        DetailsEvents.ChangedLayout({
          layout: side === "right" ? { ...layout, width: kept } : { ...layout, height: kept },
        }),
      );
    },
    ChangedRoom: ($, { roomy }) => $.evolve({ roomy, size: null, drag: null }),
    LostSession: ($) => $.emit(DetailsEvents.LostSession()),
    PickedFiles: ($, { pick }) => {
      const now = filesOf($.props.job, $.model.files, $.queries);
      if (now === null) return $.model;
      const picks = applyPick(now.picks, now.info, pick);
      const { added, dropped } = changedFiles(now.kept, picks);
      const ticks =
        added + dropped > 0 ? "changed" : $.model.files?.ticks === "applied" ? "applied" : "server";
      return $.evolve({ files: () => ({ id: now.id, picks, ticks, error: null }) });
    },
    ClickedUndoFiles: ($) => {
      const now = filesOf($.props.job, $.model.files, $.queries);
      if (now === null) return $.model;
      return $.evolve({
        files: () => ({ id: now.id, picks: now.picks, ticks: "server", error: null }),
      });
    },
    ClickedApplyFiles: ($) => {
      const now = filesOf($.props.job, $.model.files, $.queries);
      if (now === null || takenFiles(now.info, now.picks).length === 0) return $.model;
      const { id, info, picks } = now;
      return $.evolve({ files: () => ({ id, picks, ticks: "changed", error: null }) }).run(
        ChooseFiles.make({ id, files: sentFiles(info, picks) }).pipe(
          // Else the old choice would show again for a moment.
          Command.afterRefetch("5 seconds"),
        ),
      );
    },
    // Reading them back may have failed, so they stay until that is done. A torrent
    // that finished meanwhile is asked about until it answers, and that is the last word.
    AppliedFiles: ($, { id }) => {
      const over = $.props.job !== null && isFinished($.props.job.state);
      const ticks = over ? "server" : "applied";
      return $.evolve({ files: (files) => (files?.id === id ? { ...files, ticks } : files) });
    },
    ReadChoice: ($) =>
      $.model.files?.ticks === "applied"
        ? $.evolve({ files: (files) => files && { ...files, ticks: "server" } })
        : $.model,
    FailedFiles: ($, { id, reason }) =>
      $.evolve({ files: (files) => (files?.id === id ? { ...files, error: reason } : files) }),
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery(ROOMY, (roomy) => DetailsMessage.ChangedRoom({ roomy })),
  ],
  view: (h, model) => {
    const { job, gone, category, categories, source, layout } = h.props;
    const shownTab = tabOf(model, job);
    const tabId = (tab: DetailsTab) => h.id("tab", tab);

    const tabs = h.div
      .key("tabs")
      .class("details-tabs")
      // Chosen with Enter or a click, not by the arrow keys alone: a tab asks the server.
      .attrs({ role: "tablist", focusgroup: "tablist nomemory", "aria-label": "Details" })
      .children(
        TABS.filter(({ tab }) => tab !== "files" || job?.engine === "torrent").map(
          ({ tab, label }) =>
            h.button
              .key(tab)
              .class(`details-tab ${FOCUS}`)
              .attrs({
                id: tabId(tab),
                type: "button",
                role: "tab",
                "aria-selected": tab === shownTab ? "true" : "false",
                focusgroupstart: tab === shownTab ? "" : undefined,
              })
              .on("click", DetailsMessage.ChoseTab({ tab }))
              .children(label),
        ),
      );

    const speedTab = (shown: Job) => {
      const { speed } = h.queries;
      const known = Option.getOrNull(AsyncResult.value(speed));
      const problem = Option.getOrNull(
        Option.map(AsyncResult.error(speed), ({ reason }) =>
          Notice(h, "danger", { className: "mb-2" }).key("problem").children(reason),
        ),
      );
      if (known === null) return problem ?? waiting(h, "Loading the speed…");
      return known.points.length === 0
        ? [problem, noSpeed(h, shown)]
        : [
            problem,
            speedFacts(h, known),
            SpeedChart(h, { key: `chart:${shown.id}`, props: { speed: known } }),
          ];
    };

    const body = (shown: Job) =>
      h.div
        .key(`${shown.id}:${shownTab}`)
        .class(`details-body ${FOCUS}`)
        .attrs({ role: "tabpanel", tabindex: "0", "aria-labelledby": tabId(shownTab) })
        .children(
          shownTab === "general"
            ? generalTab(h, shown, category, source)
            : shownTab === "files"
              ? filesTab(h, {
                  job: shown,
                  torrent: h.queries.torrent,
                  files: filesOf(shown, model.files, h.queries),
                  arrived:
                    Option.getOrNull(AsyncResult.value(h.queries.arrived))?.doneBytes ?? null,
                  error: model.files?.id === shown.id ? model.files.error : null,
                  categories,
                  applying: h.isRunning(ChooseFiles, { id: shown.id }),
                })
              : shownTab === "progress"
                ? progressTab(h, shown)
                : shownTab === "speed"
                  ? speedTab(shown)
                  : logTab(h, h.queries.log),
        );

    const nothing = h.p
      .key("nothing")
      .class(`details-body ${HINT}`)
      .children(
        gone ? "This download is no longer in the list." : "Select a download to see its details.",
      );

    const name =
      job === null
        ? null
        : h.p
            .key("name")
            .class("details-name marquee")
            .attrs({ title: jobName(job), "data-moving": layout === null ? "" : undefined })
            .children(scrollingName(h, jobName(job)));

    const copy =
      job === null
        ? null
        : button(h, {
            kind: "icon",
            ghost: true,
            key: "details-copy",
            label: "Copy link",
            icon: "link",
            onClick: DetailsMessage.ClickedCopyLink(),
          });

    if (layout === null) {
      return h.div.class("details-sheet").children(
        h.div
          .key("head")
          .class("details-head")
          .children(name, copy, job === null ? null : tabs),
        job === null ? nothing : body(job),
      );
    }

    const side = sideOf(layout, model.roomy);
    const size = model.size ?? keptSize(layout, side);
    const along = ({ x, y }: { readonly x: number; readonly y: number }) =>
      side === "right" ? x : y;
    const edge = h.div
      .key("edge")
      .class("details-edge")
      .attrs({
        role: "separator",
        tabindex: "0",
        "aria-label": "Resize the details",
        "aria-orientation": side === "right" ? "vertical" : "horizontal",
        "aria-valuemin": `${PANEL_SIZE.min}`,
        "aria-valuemax": `${PANEL_SIZE.max}`,
        "aria-valuenow": `${size}`,
        "aria-valuetext": `${size} pixels`,
        "data-dragging": model.drag === null ? undefined : "",
      })
      .on(
        "pointerdown",
        ({ button: pressed, x, y }) =>
          pressed === 0 ? DetailsMessage.StartedResize({ at: along({ x, y }) }) : undefined,
        { capturePointer: true },
      )
      .on("pointerup", DetailsMessage.EndedResize())
      .on("pointercancel", DetailsMessage.CancelledResize())
      .on(
        "keydown",
        ({ key, ctrl, meta, alt }) => {
          const by = ctrl || meta || alt ? undefined : stepOf(key, side);
          return by === undefined ? undefined : DetailsMessage.SteppedEdge({ by });
        },
        { preventDefault: true },
      );

    return h.section
      .ref(PanelRef)
      .class("details-panel")
      .attrs({ "aria-label": "Download details", "data-side": side })
      .style({ "--details-size": `${size}px` })
      .children(
        model.drag === null
          ? edge
          : edge.on("pointermove", (moved) => DetailsMessage.MovedEdge({ at: along(moved) })),
        h.div
          .key("head")
          .class("details-head")
          .children(
            job === null ? null : tabs,
            name,
            h.div
              .key("actions")
              .class("details-actions")
              .children(
                copy,
                model.roomy
                  ? button(h, {
                      kind: "icon",
                      ghost: true,
                      key: "details-side",
                      label: side === "right" ? "Move under the list" : "Move to the right",
                      icon: side === "right" ? "panelBottom" : "panelRight",
                      onClick: DetailsMessage.ClickedMove(),
                    })
                  : null,
                button(h, {
                  kind: "icon",
                  ghost: true,
                  key: "details-close",
                  label: "Close the details",
                  icon: "close",
                  onClick: DetailsMessage.ClickedClose(),
                }),
              ),
          ),
        job === null ? nothing : body(job),
      );
  },
});

/** The details with their Layers. The root provides the Eden client. */
export const Details = DetailsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetJobLog.layer,
      GetJobSpeed.layer,
      GetJobTorrent.layer,
      GetFilesArrived.layer,
      ChooseFiles.layer,
    ).pipe(Layer.provide(JobsApi.layer)),
  ),
);
