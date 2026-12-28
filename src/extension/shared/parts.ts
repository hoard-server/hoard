import type { Html } from "effect/ui/html";

import type { JobState } from "../../domain/Job.ts";
import { icon } from "../../ui/icons.ts";
import { FOCUS } from "../../ui/tokens.ts";
import type { ConnectionPill } from "./connection.ts";

/**
 * The brand mark, from the extension's own icon. Decorative: the heading beside
 * it names the page.
 */
export const brandMark = <M>(h: Html.H<M>, look = "size-7 rounded-md") =>
  h.img
    .class(`${look} shrink-0`)
    .attrs({ src: "../icons/hoard.svg", alt: "", width: "28", height: "28" });

/** A turning ring beside a wait, still for people who prefer less motion. */
export const spinner = <M>(h: Html.H<M>) =>
  h.span
    .class(
      "inline-block size-4 shrink-0 rounded-full border-2 border-slate-300 border-t-emerald-600 motion-safe:animate-spin dark:border-slate-600 dark:border-t-emerald-400",
    )
    .attr("aria-hidden", "true");

/** A message with a spinner, for something small loading in a page. */
export const waiting = <M>(h: Html.H<M>, text: string) =>
  h.p
    .class("mt-6 flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400")
    .children(spinner(h), text);

/** How wide and tall the field of blocks of {@link loading} is. */
const FIELD = { columns: 9, rows: 5 };

/** What {@link loading} says. */
export interface Loading {
  /** What is going on, such as `Looking up a.example`. */
  readonly title: string;
  /** What it is about, such as the page's title. */
  readonly about?: string | undefined;
  /** What to expect. */
  readonly note: string;
  /** Nothing is happening to this one yet: the blocks only breathe. */
  readonly inLine?: boolean;
}

/**
 * A wait that fills the window: the download's own blocks, filling in a wave,
 * and what is going on in words. Its motion is in `styles.css`.
 */
export const loading = <M>(h: Html.H<M>, { title, about, note, inLine = false }: Loading) =>
  h.div
    .class(
      "grid min-h-64 flex-1 place-content-center justify-items-center gap-1.5 pb-7 text-center",
    )
    .attr("data-loading", inLine ? "in-line" : "busy")
    .children(
      h.div
        .class("loading-field")
        .attr("aria-hidden", "true")
        .children(
          Array.from({ length: FIELD.columns * FIELD.rows }, (_, at) => {
            const column = at % FIELD.columns;
            const row = Math.floor(at / FIELD.columns);
            return h.span.key(String(at)).style({
              "--wave": String(column + row),
              "--aside": String(Math.abs(column - (FIELD.columns - 1) / 2)),
            });
          }),
        ),
      h.p.class("text-lg font-semibold tracking-tight").attr("role", "status").children(title),
      about === undefined || about === ""
        ? null
        : h.p.class("max-w-[46ch] truncate").attr("title", about).children(about),
      h.p.class("mt-1.5 text-sm text-slate-600 dark:text-slate-400").children(note),
    );

/** Dot and tint of a job's state, so a list can be scanned by colour as well as by word. */
export const STATE_TONE: Readonly<Record<JobState, string>> = {
  queued: "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200",
  resolving: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  downloading: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  "post-processing": "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  done: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  failed: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  paused: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
};

/** Tint of a job that was removed from Hoard: no longer a state, so not in {@link STATE_TONE}. */
export const REMOVED_TONE = "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300";

/** The pill that names a job's state. */
export const STATE_BADGE =
  "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium before:size-1.5 before:rounded-full before:bg-current before:content-['']";

/** Colours of a connection pill, by what it says. */
const PILL_TONE: Readonly<Record<ConnectionPill["tone"], string>> = {
  success:
    "bg-emerald-50 text-emerald-800 ring-emerald-600/25 before:bg-emerald-500 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-400/30 dark:before:bg-emerald-400",
  danger:
    "bg-red-50 text-red-800 ring-red-600/25 before:bg-red-500 dark:bg-red-950/70 dark:text-red-300 dark:ring-red-400/30 dark:before:bg-red-400",
  warning:
    "bg-amber-50 text-amber-900 ring-amber-600/30 before:bg-amber-500 dark:bg-amber-950/70 dark:text-amber-200 dark:ring-amber-400/30 dark:before:bg-amber-400",
  neutral:
    "bg-slate-100 text-slate-700 ring-slate-500/25 before:bg-slate-400 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-400/25 dark:before:bg-slate-500",
};

/**
 * A rounded pill with a coloured dot, such as `Connected · v0.1.0`. The dot
 * repeats the colour; the words carry the meaning.
 */
export const pill = <M>(h: Html.H<M>, { text, tone }: ConnectionPill) =>
  h.span
    .class(
      `inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold whitespace-nowrap ring-1 ring-inset before:size-2 before:shrink-0 before:rounded-full before:content-[''] forced-colors:before:bg-[CanvasText] ${PILL_TONE[tone]}`,
    )
    .children(text);

/** Colours of the dashboard's button, by how the server is doing. */
const DASHBOARD_TONE: Readonly<Record<ConnectionPill["tone"], string>> = {
  success:
    "border-emerald-300 bg-emerald-100 text-emerald-800 before:bg-emerald-600 not-aria-disabled:hover:bg-emerald-200 dark:border-emerald-700 dark:bg-emerald-900 dark:text-emerald-200 dark:before:bg-emerald-400 dark:not-aria-disabled:hover:bg-emerald-800",
  danger:
    "border-red-300 bg-red-100 text-red-800 before:bg-red-600 not-aria-disabled:hover:bg-red-200 dark:border-red-900 dark:bg-red-950 dark:text-red-200 dark:before:bg-red-400 dark:not-aria-disabled:hover:bg-red-900",
  warning:
    "border-amber-300 bg-amber-100 text-amber-900 before:bg-amber-600 not-aria-disabled:hover:bg-amber-200 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200 dark:before:bg-amber-400 dark:not-aria-disabled:hover:bg-amber-900",
  neutral:
    "border-slate-300 bg-slate-100 text-slate-700 before:bg-slate-400 not-aria-disabled:hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:before:bg-slate-500 dark:not-aria-disabled:hover:bg-slate-700",
};

/** What {@link dashboardButton} draws. */
export interface DashboardButton<M> {
  readonly text: string;
  readonly tone: ConnectionPill["tone"];
  readonly onClick: M;
  /** Its name, when `text` says how the server is rather than where the button leads. */
  readonly name?: string | undefined;
  /** There is no dashboard to open; still focusable, so the hint that says why is read. */
  readonly off?: boolean;
  readonly describedBy?: string | undefined;
}

/** The small button to the dashboard, with a dot for how the server is doing. */
export const dashboardButton = <M>(h: Html.H<M>, options: DashboardButton<M>) => {
  const { text, tone, off = false } = options;
  const element = h.button
    .class(
      `inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[0.8125rem] font-semibold whitespace-nowrap tabular-nums transition-colors select-none before:size-2 before:shrink-0 before:rounded-full before:content-[''] aria-disabled:cursor-not-allowed aria-disabled:opacity-60 pointer-coarse:min-h-11 forced-colors:before:bg-[CanvasText] ${FOCUS} ${DASHBOARD_TONE[tone]}`,
    )
    .attrs({
      type: "button",
      "aria-label": options.name,
      "aria-disabled": off ? "true" : undefined,
      "aria-describedby": options.describedBy,
    })
    .children(text, off ? null : icon(h, "external", { size: "size-3.5" }));
  return off ? element : element.on("click", options.onClick);
};

/** The window's header: the mark, the step's title, and a way to the dashboard. */
export const windowHeader = <M>(h: Html.H<M>, title: string, openDashboard: M) =>
  h.header
    .class("flex items-center gap-3")
    .children(
      brandMark(h),
      h.h1.class("min-w-0 flex-1 text-lg font-semibold tracking-tight").children(title),
      dashboardButton(h, { text: "Dashboard", tone: "success", onClick: openDashboard }),
    );
