/**
 * How fast a download went, over the time it was downloading: one line with a
 * soft area under it, and a second one for what a torrent sent to others. The pointer, or the arrow keys once it has the focus,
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

/** What one line of the graph shows. */
type Line = Pick<JobSpeed, "stepMs" | "points" | "activeMs">;

const WAY_WORD = { download: "down", upload: "up" } as const;

/**
 * The lines, each with at least one point, over one time: a torrent may be
 * uploaded for much longer than it was downloaded, or the other way round.
 */
const linesOf = (speed: JobSpeed) => {
  const lines: ReadonlyArray<{ readonly way: keyof typeof WAY_WORD; readonly line: Line }> = [
    { way: "download" as const, line: speed as Line },
    ...(speed.upload === undefined ? [] : [{ way: "upload" as const, line: speed.upload }]),
  ].filter(({ line }) => line.points.length > 0);
  /** The longest: its points are what the pointer and the keys go along. */
  const base = lines.reduce<Line>(
    (longest, { line }) => (line.activeMs > longest.activeMs ? line : longest),
    lines[0]?.line ?? speed,
  );
  return { lines, base, total: base.activeMs };
};

/** What a line shows `ms` after the start; nothing once it has ended. */
const valueAt = ({ points, activeMs }: Line, ms: number): number | undefined =>
  ms > activeMs || activeMs === 0
    ? undefined
    : points[Math.round((ms / activeMs) * (points.length - 1))];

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
    FocusedPlot: ($) => $.evolve({ chosen: linesOf($.props.speed).base.points.length - 1 }),
    SteppedOnPlot: ($, { by }) => {
      const last = linesOf($.props.speed).base.points.length - 1;
      // A pointer resting on the plot gives way to the keys, until it moves again.
      return $.evolve({
        x: null,
        chosen: Math.min(last, Math.max(0, ($.model.chosen ?? last) + by)),
      });
    },
  },
  view: (h, model) => {
    const { speed } = h.props;
    const { base, total, lines } = linesOf(speed);
    const count = base.points.length;
    const end = scaleEnd(Math.max(...lines.flatMap(({ line }) => line.points)));
    const top = (value: number) => 1 - value / end;
    const drawn = lines.map(({ way, line: { points, activeMs } }) => {
      const share = total === 0 ? 1 : activeMs / total;
      const path = smoothPath(
        // One point alone is drawn as a level line.
        (points.length === 1 ? [...points, ...points] : points).map((value, index, all) => ({
          x: Number(((index / (all.length - 1)) * share * BOX.width).toFixed(2)),
          y: Number((top(value) * BOX.height).toFixed(2)),
        })),
      );
      return { way, path, until: Number((share * BOX.width).toFixed(2)) };
    });
    const at =
      (model.x === null ? null : indexAt(model.x, model.left, model.width, count)) ?? model.chosen;
    const read = Math.min(at ?? count - 1, count - 1);
    const place = placeOf(read, count);
    const moment = formatDuration(Math.min((read + 1) * base.stepMs, base.activeMs) / 1000);
    const values = lines.flatMap(({ way, line }) => {
      const value = line === base ? base.points[read] : valueAt(line, place * total);
      return value === undefined ? [] : [{ way, value }];
    });
    const words = values.map(({ way, value }) =>
      lines.length === 1 ? formatSpeed(value) : `${formatSpeed(value)} ${WAY_WORD[way]}`,
    );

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
          "aria-label":
            lines.length === 1 ? "Speed over the download" : "Download and upload speed over time",
          "aria-valuemin": "0",
          "aria-valuemax": `${count - 1}`,
          "aria-valuenow": `${read}`,
          "aria-valuetext": `${words.join(", ")} after ${moment}`,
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
              drawn.map(({ way, path, until }) =>
                h.g
                  .key(way)
                  .class(way === "upload" ? "speed-upload" : "")
                  .children(
                    h.path
                      .class("sparkline-area")
                      .attrs({ d: `${path} L${until},${BOX.height} L0,${BOX.height} Z` }),
                    h.path.class("sparkline-line").attrs({ d: path }),
                  ),
              ),
            ),
          at === null
            ? null
            : h.span
                .key("moment")
                .class("speed-moment")
                .attrs({ "aria-hidden": "true", "data-end": place > 0.5 ? "" : undefined })
                .style({ "--at": `${place * 100}%` })
                .children(
                  values.map(({ way, value }) =>
                    h.span
                      .key(way)
                      .class("speed-dot")
                      .attr("data-way", way)
                      .style({ "--top": `${top(value) * 100}%` }),
                  ),
                  h.span
                    .class("speed-tip")
                    .children(
                      h.span.class("font-semibold").children(words.join(" · ")),
                      h.span
                        .class("text-slate-500 dark:text-slate-400")
                        .children(`after ${moment}`),
                    ),
                ),
        ),
      h.div
        .class("speed-axis-x")
        .attr("aria-hidden", "true")
        .children(h.span.children("Start"), h.span.children(formatDuration(total / 1000))),
    );
  },
});
