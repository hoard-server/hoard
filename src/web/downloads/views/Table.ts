/**
 * The downloads table: a real `<table>` whose rows may be in groups, and the
 * states around it: loading, empty, no match.
 */
import type { Option } from "effect";

import type { ApiKeyInfo } from "../../../domain/ApiKey.ts";
import type { Job } from "../../../domain/Job.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon, type IconName } from "../../../ui/icons.ts";
import type { DownloadsRoute } from "../../routes.ts";
import { DownloadsMessage, type H, layoutOf, type Model } from "../components/model.ts";
import { TableHead } from "../components/TableHead.ts";
import { categoryName, keepsQueueOrder } from "../groups.ts";
import { sourceLabel } from "../list.ts";
import {
  COLUMN_INFO,
  DEFAULT_LIST,
  type GroupBy,
  hasOwnColumns,
  hasOwnWidths,
  remOf,
  shownColumns,
  widthOf,
} from "../listLayout.ts";
import { sortOf } from "../sort.ts";
import { queueOf } from "../../../domain/queue.ts";
import type { ListFacts } from "./ListBody.ts";
import { jobRow, type QueuePlace, skeletonRow } from "./Row.ts";

/** The ids of all that wait, in the queue's order; not only those a search shows. */
export const waitingIds = (all: ReadonlyArray<Job>): ReadonlyArray<string> =>
  queueOf(all).map(({ id }) => id);

/** A waiting job's place in the queue, as the rows and the right-click menu show it. */
export const queuePlace = (
  job: Job,
  waiting: ReturnType<typeof waitingIds>,
  route: DownloadsRoute,
  group: GroupBy,
  dragging: Model["dragging"] = null,
): QueuePlace | null => {
  if (job.state !== "queued") return null;
  const at = waiting.indexOf(job.id);
  const dragged = dragging === null ? -1 : waiting.indexOf(dragging.id);
  return {
    place: at + 1,
    of: waiting.length,
    // Up and down mean something only while the rows are in the queue's order.
    ordered: sortOf(route.search).sort === "queue" && keepsQueueOrder(group),
    dragged: dragging?.id === job.id,
    // A drop puts the dragged one after this from above, before it from below.
    drop:
      dragged === -1 || dragging?.over !== job.id || dragging.id === job.id
        ? null
        : dragged < at
          ? "after"
          : "before",
  };
};

/** The room of what a table always has: the tick box, the tile and the buttons, and the name's least. */
const FIXED_ROOM = 184 + 224;

/** The Unfinished view's first column. */
const QUEUE_ROOM = 88;

/** The table and its rows, under their groups' headings. */
export const jobTable = (
  h: H,
  { groups, shown, all, info, categories }: ListFacts,
  model: Model,
  route: DownloadsRoute,
  /** The API keys; none until they have loaded. */
  keys: Option.Option<ReadonlyArray<ApiKeyInfo>>,
  busy: (id: string) => boolean,
) => {
  const selected = new Set(model.selected);
  const waiting = waitingIds(all);
  const captionId = h.id("jobs-caption");
  const unfinished = route.search.view === "unfinished";
  const layout = layoutOf(model);
  const columns = shownColumns(layout.columns);
  const shownKeys = columns.map(({ key }) => key);
  const { sort, dir } = sortOf(route.search);
  const ticked = shown.filter((job) => selected.has(job.id)).length;
  const own = hasOwnColumns(layout.columns);
  const room =
    columns.reduce((sum, column) => sum + widthOf(column), FIXED_ROOM) +
    (unfinished ? QUEUE_ROOM : 0);
  const checkless = model.compact && !model.selecting;
  // The tick box, the tile and the name, which no width hides: a heading over more columns
  // than show would add empty ones to the table.
  const lead = unfinished ? 4 : 3;

  const row = (job: Job) =>
    jobRow(h, job, {
      source: sourceLabel(job, keys),
      category: categories?.find(({ id }) => id === job.category) ?? null,
      categoryName: categoryName(job.category, categories),
      columns: shownKeys,
      now: model.now,
      selected: selected.has(job.id),
      busy: busy(job.id),
      menuOpen: model.menuFor === job.id,
      highlighted: model.highlight === job.id,
      checkless,
      holdable: model.compact,
      pressing: model.pressing?.id === job.id,
      queue: queuePlace(job, waiting, route, layout.group, model.dragging),
      queueColumn: unfinished,
    });

  return h.table
    .class("data-table jobs", checkless && "is-checkless")
    .attrs({
      "aria-labelledby": captionId,
      "data-rows": layout.rows,
      // Chosen columns stay on a narrow window, and the list scrolls sideways.
      "data-own": own ? "" : undefined,
      "data-sized": hasOwnWidths(layout.columns) ? "" : undefined,
    })
    .style({
      "--room": remOf(room),
      // What each column that may step aside gives back.
      ...Object.fromEntries(
        columns
          .filter(({ key }) => ["eta", "added", "speed", "size"].includes(key))
          .map((column) => [`--${column.key}-room`, remOf(widthOf(column))]),
      ),
    })
    .children(
      h.caption.key("caption").class("sr-only").attr("id", captionId).children(info.title),
      TableHead(h, {
        key: "head",
        props: {
          columns: layout.columns,
          sort,
          dir,
          ticked: ticked === 0 ? "none" : ticked === shown.length ? "all" : "some",
          queue: unfinished,
        },
        onEmit: {
          Sorted: ({ key }) => DownloadsMessage.ClickedSort({ key }),
          ToggledAll: () =>
            DownloadsMessage.ToggledAll({
              ids: shown.map((job) => job.id),
              checked: ticked < shown.length,
            }),
          ChangedColumns: ({ columns: changed, announcement }) =>
            DownloadsMessage.ChangedColumns({ columns: changed, announcement }),
        },
      }),
      groups.map(({ key, title, jobs }) =>
        h.tbody.key(`group:${key}`).children(
          title === null
            ? null
            : h.tr
                .key("heading")
                .class("group-row")
                .children(
                  h.th
                    .key("title")
                    .attrs({ scope: "rowgroup", colspan: `${lead}` })
                    .children(
                      h.span.children(
                        title,
                        h.span.class("group-count").children(` ${jobs.length}`),
                      ),
                    ),
                  [...shownKeys, "actions"].map((column) =>
                    h.td.key(column).class(`c-${column}`).attr("aria-hidden", "true"),
                  ),
                ),
          jobs.map(row),
        ),
      ),
    );
};

/** Grey rows while the first list loads, hidden from assistive technology. */
export const skeletonTable = (h: H) =>
  h.table
    .class("data-table jobs skeleton")
    .attrs({ "aria-busy": "true", "aria-hidden": "true", inert: "" })
    .children(
      h.thead.children(
        h.tr.children(
          h.th.key("check").class("c-check"),
          h.th.key("tile").class("c-tile"),
          h.th.key("name").class("c-name").children("Name"),
          shownColumns(DEFAULT_LIST.columns).map((column) => {
            const { label, short, end } = COLUMN_INFO[column.key];
            return h.th
              .key(column.key)
              .class(`c-${column.key}`, end && "is-end")
              .style({ width: remOf(widthOf(column)) })
              .children(short ?? label);
          }),
          h.th.key("actions").class("c-actions"),
        ),
      ),
      h.tbody.children(Array.from({ length: 8 }, (_, index) => skeletonRow(h, index))),
    );

/** A centred message in place of the table, with an action under it. */
export const emptyState = (
  h: H,
  glyph: IconName,
  title: string,
  hint: string,
  action: "add" | "clear" | null,
) =>
  h.div.class("empty-state").children(
    h.span.class("empty-icon").children(icon(h, glyph, { size: "size-6" })),
    h.p.class("text-base font-semibold text-slate-900 dark:text-slate-100").children(title),
    h.p.class("max-w-sm text-sm text-slate-500 dark:text-slate-400").children(hint),
    action === "add"
      ? button(h, {
          kind: "icon-text",
          tone: "primary",
          label: "Add URL",
          icon: "add",
          className: "mt-2",
          onClick: DownloadsMessage.ClickedAdd(),
        })
      : action === "clear"
        ? button(h, {
            kind: "text",
            label: "Clear search",
            className: "mt-2",
            onClick: DownloadsMessage.ClearedQuery(),
          })
        : null,
  );
