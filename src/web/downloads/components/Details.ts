/**
 * The details of one download, in tabs: its facts, the blocks of its file, its
 * speed and its log. On a wide window a panel under the list or at its right,
 * whose edge is dragged, or moved with the arrow keys, to resize it; on a phone
 * the body of a dialog. The log and the speed are asked for only while shown.
 */
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import type { ApiError } from "../../../domain/ApiError.ts";
import { Job } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { FOCUS, HINT } from "../../../ui/tokens.ts";
import { jobName, waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { DetailsLayout, PANEL_SIZE } from "../../shell/Preferences.ts";
import { GetJobLog } from "../queries/GetJobLog.ts";
import { GetJobSpeed } from "../queries/GetJobSpeed.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { generalTab, logTab, noSpeed, progressTab, speedFacts } from "../views/DetailsTabs.ts";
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
  { tab: "progress", label: "Progress" },
  { tab: "speed", label: "Speed" },
  { tab: "log", label: "Log" },
];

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
    /** Who added it, such as `from dashboard`; `null` when that is not known. */
    source: Schema.NullOr(Schema.String),
    /** How the panel is laid out; `null` inside a dialog, which has its own frame. */
    layout: Schema.NullOr(DetailsLayout),
  }),
  model: DetailsModel,
  message: DetailsMessage,
  events: DetailsEvents,
  queries: {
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
  init: () => ({ tab: "general" as const, roomy: false, size: null, drag: null }),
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
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery(ROOMY, (roomy) => DetailsMessage.ChangedRoom({ roomy })),
  ],
  view: (h, model) => {
    const { job, gone, category, source, layout } = h.props;
    const tabId = (tab: DetailsTab) => h.id("tab", tab);

    const tabs = h.div
      .key("tabs")
      .class("details-tabs")
      // Chosen with Enter or a click, not by the arrow keys alone: a tab asks the server.
      .attrs({ role: "tablist", focusgroup: "tablist nomemory", "aria-label": "Details" })
      .children(
        TABS.map(({ tab, label }) =>
          h.button
            .key(tab)
            .class(`details-tab ${FOCUS}`)
            .attrs({
              id: tabId(tab),
              type: "button",
              role: "tab",
              "aria-selected": tab === model.tab ? "true" : "false",
              focusgroupstart: tab === model.tab ? "" : undefined,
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
        .key(`${shown.id}:${model.tab}`)
        .class(`details-body ${FOCUS}`)
        .attrs({ role: "tabpanel", tabindex: "0", "aria-labelledby": tabId(model.tab) })
        .children(
          model.tab === "general"
            ? generalTab(h, shown, category, source)
            : model.tab === "progress"
              ? progressTab(h, shown)
              : model.tab === "speed"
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
    Layer.mergeAll(GetJobLog.layer, GetJobSpeed.layer).pipe(Layer.provide(JobsApi.layer)),
  ),
);
