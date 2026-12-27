/** What a plugin's own page shows below its card: what is new in it, and the times it was asked. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ApiError } from "../../../domain/ApiError.ts";
import type { InstalledPlugin, PluginRun } from "../../../domain/Plugin.ts";
import { Notice } from "../../../ui/Notice.ts";
import { CARD, HINT } from "../../../ui/tokens.ts";
import { formatDateTime, formatLogTime } from "../../shared/format.ts";
import { waiting } from "../../shared/parts.ts";
import type { H } from "../components/model.ts";
import { releaseNotes } from "./ReleaseNotes.ts";

/** What is new in the installed version. */
export const newsCard = (h: H, { release }: Pick<InstalledPlugin, "release">) => {
  const headingId = h.id("news");
  return h.section
    .key("news")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("mb-3 text-base font-semibold").attr("id", headingId).children("What's new"),
      release === null
        ? h.p
            .class(HINT)
            .children(
              "Not known for this version. It is read when a plugin is installed or updated.",
            )
        : releaseNotes(h, release),
    );
};

/** How long a run took, such as `0.8 s`. */
const seconds = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(1)} s`;

/** What a run was for. */
const purpose = ({ jobId, jobName }: PluginRun): string =>
  jobId === null ? "Looked up" : (jobName ?? "A download");

/** One run: when, for what, and what came of it. */
const runEntry = (h: H, run: PluginRun) =>
  h.li
    .key(String(run.id))
    .class("log-entry")
    .children(
      h.time
        .class("text-slate-500 tabular-nums dark:text-slate-400")
        .attrs({ datetime: run.at, title: formatDateTime(run.at) })
        .children(formatLogTime(run.at)),
      h.div
        .class("min-w-0 space-y-0.5 wrap-anywhere")
        .children(
          run.error === null
            ? h.p.children("Found the media")
            : h.p
                .class("text-red-700 dark:text-red-400")
                .children(h.span.class("font-semibold").children("Error: "), run.error),
          h.p.class(HINT).children(`${purpose(run)} · ${run.site} · ${seconds(run.milliseconds)}`),
          run.said === ""
            ? null
            : h.details.children(
                h.summary.class("cursor-pointer").children("What it printed"),
                h.pre
                  .class("mt-1 overflow-x-auto font-mono text-xs whitespace-pre-wrap")
                  .children(run.said),
              ),
        ),
    );

/** The times the plugin was asked, newest first. */
export const activityCard = (
  h: H,
  log: AsyncResult.AsyncResult<ReadonlyArray<PluginRun>, ApiError>,
) => {
  const headingId = h.id("activity");
  const runs = Option.getOrNull(AsyncResult.value(log));
  const problem = Option.match(AsyncResult.error(log), {
    onNone: () => null,
    onSome: ({ reason }) =>
      Notice(h, "danger", { className: "mb-3" }).key("problem").children(reason),
  });
  return h.section
    .key("activity")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", headingId)
    .children(
      h.h2.class("mb-3 text-base font-semibold").attr("id", headingId).children("Recent activity"),
      problem,
      runs === null
        ? problem === null
          ? waiting(h, "Loading the activity…")
          : null
        : runs.length === 0
          ? h.p.key("none").class(HINT).children("Hoard has not asked this plugin yet.")
          : h.ol
              .key("runs")
              .class("log plugin-log")
              // It scrolls, so the keyboard must reach it.
              .attrs({ tabindex: "0", "aria-labelledby": headingId, role: "list" })
              .children(runs.map((run) => runEntry(h, run))),
    );
};
