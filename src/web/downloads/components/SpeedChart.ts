/**
 * How fast a download went, over the time it was downloading: one line with a
 * soft area under it. The pointer, or the arrow keys once it has the focus,
 * moves a line along it that reads out one moment.
 */
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { JobSpeed } from "../../../domain/Job.ts";
import { FOCUS } from "../../../ui/tokens.ts";
import { formatDuration, formatSpeed } from "../../shared/format.ts";
import { smoothPath } from "../../shared/Sparkline.ts";
import { indexAt, placeOf, scaleEnd } from "../speedScale.ts";

/** The area the line is drawn in. */
const PlotRef = Html.ref("SpeedPlot", "div");

/** The drawing's own units; CSS stretches it over the plot. */
const BOX = { width: 1000, height: 100 } as const;

/** Facts the graph reacts to. */
export const SpeedChartMessage = UiSchema.TaggedEnum({
  EnteredPlot: { x: Schema.Finite },
  /** Where the plot is on the page. */
  MeasuredPlot: { left: Schema.Finite, width: Schema.Finite },
  MovedOnPlot: { x: Schema.Finite },
  LeftPlot: {},
  FocusedPlot: {},
  /** An arrow key, Home or End: `by` points along, held at both ends. */
  SteppedOnPlot: { by: Schema.Finite },
});

/** What each key moves by; a page of points is a tenth of the graph. */
const stepOf = (key: string, count: number): number | undefined =>
  ({
    ArrowLeft: -1,
    ArrowDown: -1,
    ArrowRight: 1,
    ArrowUp: 1,
    PageDown: -Math.ceil(count / 10),
    PageUp: Math.ceil(count / 10),
    Home: -count,
    End: count,
  })[key];

/** The graph of a download with at least one point. */
export const SpeedChart = Html.component({
  name: "SpeedChart",
  props: Schema.Struct({ speed: JobSpeed }),
  model: Schema.Struct({
    /** The pointer, and the plot it is over. */
    x: Schema.NullOr(Schema.Finite),
    left: Schema.Finite,
    width: Schema.Finite,
    /** The point the arrow keys chose. */
    chosen: Schema.NullOr(Schema.Finite),
  }),
  message: SpeedChartMessage,
}).make({
  init: () => ({ x: null, left: 0, width: 0, chosen: null }),
  update: {
    EnteredPlot: ($, { x }) =>
      $.evolve({ x }).run(
        HtmlCommand.measure(PlotRef, (box) =>
          Option.match(box, {
            onNone: () => SpeedChartMessage.LeftPlot(),
            onSome: ({ left, width }) => SpeedChartMessage.MeasuredPlot({ left, width }),
          }),
        ),
      ),
    MeasuredPlot: ($, { left, width }) => $.evolve({ left, width }),
    MovedOnPlot: ($, { x }) => $.evolve({ x }),
    LeftPlot: ($) => $.evolve({ x: null, chosen: null }),
    FocusedPlot: ($) => $.evolve({ chosen: $.props.speed.points.length - 1 }),
    SteppedOnPlot: ($, { by }) => {
      const last = $.props.speed.points.length - 1;
      // A pointer resting on the plot gives way to the keys, until it moves again.
      return $.evolve({
        x: null,
        chosen: Math.min(last, Math.max(0, ($.model.chosen ?? last) + by)),
      });
    },
  },
  view: (h, model) => {
    const { points, stepMs, activeMs } = h.props.speed;
    const count = points.length;
    const end = scaleEnd(Math.max(...points));
    const top = (value: number) => 1 - value / end;
    const line = smoothPath(
      // One point alone is drawn as a level line.
      (count === 1 ? [...points, ...points] : points).map((value, index, all) => ({
        x: Number((placeOf(index, all.length) * BOX.width).toFixed(2)),
        y: Number((top(value) * BOX.height).toFixed(2)),
      })),
    );
    const at =
      (model.x === null ? null : indexAt(model.x, model.left, model.width, count)) ?? model.chosen;
    const read = Math.min(at ?? count - 1, count - 1);
    const value = points[read] ?? 0;
    const moment = formatDuration(Math.min((read + 1) * stepMs, activeMs) / 1000);
    const place = placeOf(read, count);

    return h.div.class("speed-chart").children(
      h.div
        .class("speed-axis-y")
        .attr("aria-hidden", "true")
        .children(
          [end, end / 2, 0].map((tick) => h.span.key(`${tick}`).children(formatSpeed(tick))),
        ),
      h.div
        .class(`speed-plot ${FOCUS}`)
        .ref(PlotRef)
        .attrs({
          role: "slider",
          tabindex: "0",
          "aria-label": "Speed over the download",
          "aria-valuemin": "0",
          "aria-valuemax": `${count - 1}`,
          "aria-valuenow": `${read}`,
          "aria-valuetext": `${formatSpeed(value)} after ${moment}`,
        })
        .on("pointerenter", ({ x }) => SpeedChartMessage.EnteredPlot({ x }))
        .on("pointermove", ({ x }) => SpeedChartMessage.MovedOnPlot({ x }))
        .on("pointerleave", SpeedChartMessage.LeftPlot())
        .on("focus", ({ focusVisible }) =>
          focusVisible ? SpeedChartMessage.FocusedPlot() : undefined,
        )
        .on("blur", SpeedChartMessage.LeftPlot())
        .on(
          "keydown",
          ({ key, ctrl, meta, alt }) => {
            const by = ctrl || meta || alt ? undefined : stepOf(key, count);
            return by === undefined ? undefined : SpeedChartMessage.SteppedOnPlot({ by });
          },
          { preventDefault: true },
        )
        .children(
          h.svg
            .class("speed-line")
            .attrs({
              viewBox: `0 0 ${BOX.width} ${BOX.height}`,
              preserveAspectRatio: "none",
              "aria-hidden": "true",
            })
            .children(
              h.path
                .class("sparkline-area")
                .attrs({ d: `${line} L${BOX.width},${BOX.height} L0,${BOX.height} Z` }),
              h.path.class("sparkline-line").attrs({ d: line }),
            ),
          at === null
            ? null
            : h.span
                .key("moment")
                .class("speed-moment")
                .attrs({ "aria-hidden": "true", "data-end": place > 0.5 ? "" : undefined })
                .style({ "--at": `${place * 100}%`, "--top": `${top(value) * 100}%` })
                .children(
                  h.span
                    .class("speed-tip")
                    .children(
                      h.span.class("font-semibold").children(formatSpeed(value)),
                      h.span
                        .class("text-slate-500 dark:text-slate-400")
                        .children(`after ${moment}`),
                    ),
                ),
        ),
      h.div
        .class("speed-axis-x")
        .attr("aria-hidden", "true")
        .children(h.span.children("Start"), h.span.children(formatDuration(activeMs / 1000))),
    );
  },
});
