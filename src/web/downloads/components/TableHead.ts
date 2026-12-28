/**
 * The head of the downloads table: the box that ticks every row, and the
 * columns, which sort, are dragged to another place, and are resized by the
 * edge at their start. A component of its own, so a drag of an edge redraws
 * only the head.
 */
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { icon, type IconName } from "../../../ui/icons.ts";
import {
  COLUMN_INFO,
  COLUMN_WIDTH,
  type Column,
  ColumnKey,
  dropSide,
  ListLayout,
  moveColumn,
  moveEdge,
  remOf,
  shownColumns,
  widthOf,
} from "../listLayout.ts";
import { SortDirection, SortKey } from "../sort.ts";

/** The drag type of a column, so nothing else can be dropped on a head. */
export const COLUMN_DRAG = "application/x-hoard-column";

/** How far an arrow key moves an edge, in pixels at the usual text size. */
const KEY_STEP = 16;

/** Facts the head reacts to. */
export const TableHeadMessage = UiSchema.TaggedEnum({
  ClickedSort: { key: SortKey },
  ToggledAll: {},
  /** The edge at the start of a column was pressed, `at` this place across the window. */
  StartedResize: { key: ColumnKey, at: Schema.Finite },
  /** How wide the column really is, to tell how large the reader's text is. */
  MeasuredColumn: { width: Schema.Finite },
  MovedEdge: { at: Schema.Finite },
  EndedResize: {},
  CancelledResize: {},
  /** An arrow key on the edge: `by` pixels towards the end. */
  SteppedEdge: { key: ColumnKey, by: Schema.Finite },
  StartedDrag: { key: ColumnKey },
  DraggedOver: { key: ColumnKey },
  DraggedOut: { key: ColumnKey },
  DroppedOn: { key: ColumnKey },
  EndedDrag: {},
});

/** Decoded form of {@link TableHeadMessage}. */
export type TableHeadMessage = typeof TableHeadMessage.Type;

/** What the head tells the page. */
export const TableHeadEvents = UiSchema.TaggedEnum({
  Sorted: { key: SortKey },
  ToggledAll: {},
  /** The columns were resized or moved; `announcement` says a move in words. */
  ChangedColumns: { columns: ListLayout.fields.columns, announcement: Schema.String },
});

const Model = Schema.Struct({
  /** An edge being dragged: from where, by how much, and how many pixels one of the usual is. */
  resizing: Schema.NullOr(
    Schema.Struct({
      key: ColumnKey,
      at: Schema.Finite,
      by: Schema.Finite,
      scale: Schema.Finite,
    }),
  ),
  /** A column being dragged by its head, and the one it is over. */
  moving: Schema.NullOr(Schema.Struct({ key: ColumnKey, over: Schema.NullOr(ColumnKey) })),
});

type H = Html.H<TableHeadMessage>;

/** Each column's head, measured as its edge is pressed. */
const HeadRef = Html.ref("ColumnHead", "th");

/** Where a column is among those the table shows, in words. */
export const placeWords = (columns: ReadonlyArray<Column>, key: ColumnKey): string =>
  `${COLUMN_INFO[key].label}, column ${columns.findIndex((column) => column.key === key) + 1} of ${columns.length}.`;

/** The button of a head that sorts. */
const sortButton = (
  h: H,
  key: SortKey,
  label: string,
  short: string | undefined,
  sort: SortKey,
  dir: SortDirection,
) => {
  const active = sort === key;
  const glyph: IconName = !active ? "sortable" : dir === "asc" ? "sortAscending" : "sortDescending";
  return h.button
    .class("sort-button")
    .attrs({
      type: "button",
      "aria-description": "Sortable",
      "aria-label": short === undefined ? undefined : label,
      title: short === undefined ? undefined : label,
    })
    .on("click", TableHeadMessage.ClickedSort({ key }))
    .children(
      short ?? label,
      h.span
        .class(active ? "sort-icon is-active" : "sort-icon")
        .children(icon(h, glyph, { size: "size-3.5" })),
    );
};

/** `aria-sort` for the column the list is sorted by. */
const ariaSort = (active: boolean, dir: SortDirection) =>
  active ? (dir === "asc" ? "ascending" : "descending") : undefined;

/** The head of the table. */
export const TableHead = Html.component({
  name: "TableHead",
  props: Schema.Struct({
    columns: ListLayout.fields.columns,
    sort: SortKey,
    dir: SortDirection,
    /** How many of the rows shown are ticked. */
    ticked: Schema.Literals(["none", "some", "all"]),
    /** The Unfinished view's first column: each waiting download's number, and its handle. */
    queue: Schema.Boolean,
  }),
  model: Model,
  message: TableHeadMessage,
  events: TableHeadEvents,
  restore: false,
}).make({
  init: () => ({ resizing: null, moving: null }),
  update: {
    ClickedSort: ($, { key }) => $.emit(TableHeadEvents.Sorted({ key })),
    ToggledAll: ($) => $.emit(TableHeadEvents.ToggledAll()),
    StartedResize: ($, { key, at }) =>
      $.evolve({ resizing: () => ({ key, at, by: 0, scale: 1 }) }).run(
        HtmlCommand.measure(HeadRef.at(key), (box) =>
          TableHeadMessage.MeasuredColumn({
            width: Option.match(box, { onNone: () => 0, onSome: ({ width }) => width }),
          }),
        ),
      ),
    MeasuredColumn: ($, { width }) => {
      const { resizing } = $.model;
      const column = $.props.columns.find(({ key }) => key === resizing?.key);
      return resizing === null || column === undefined || width <= 0
        ? $.model
        : $.evolve({ resizing: { ...resizing, scale: width / widthOf(column) } });
    },
    MovedEdge: ($, { at }) => {
      const { resizing } = $.model;
      return resizing === null
        ? $.model
        : $.evolve({ resizing: { ...resizing, by: (at - resizing.at) / resizing.scale } });
    },
    EndedResize: ($) => {
      const { resizing } = $.model;
      if (resizing === null) return $.model;
      const columns = moveEdge($.props.columns, resizing.key, resizing.by);
      const next = $.evolve({ resizing: null });
      return columns === $.props.columns
        ? next
        : next.emit(TableHeadEvents.ChangedColumns({ columns, announcement: "" }));
    },
    CancelledResize: ($) => $.evolve({ resizing: null }),
    SteppedEdge: ($, { key, by }) => {
      const columns = moveEdge($.props.columns, key, by);
      return columns === $.props.columns
        ? $.model
        : $.emit(TableHeadEvents.ChangedColumns({ columns, announcement: "" }));
    },
    StartedDrag: ($, { key }) => $.evolve({ moving: () => ({ key, over: null }) }),
    DraggedOver: ($, { key }) =>
      $.model.moving === null
        ? $.model
        : $.evolve({ moving: { key: $.model.moving.key, over: key } }),
    DraggedOut: ($, { key }) =>
      $.model.moving?.over === key
        ? $.evolve({ moving: { key: $.model.moving.key, over: null } })
        : $.model,
    DroppedOn: ($, { key: over }) => {
      const { moving } = $.model;
      if (moving === null) return $.model;
      const columns = moveColumn($.props.columns, moving.key, over);
      const next = $.evolve({ moving: null });
      return columns === $.props.columns
        ? next
        : next.emit(
            TableHeadEvents.ChangedColumns({
              columns,
              announcement: placeWords(shownColumns(columns), moving.key),
            }),
          );
    },
    EndedDrag: ($) => ($.model.moving === null ? $.model : $.evolve({ moving: null })),
  },
  view: (h, { resizing, moving }) => {
    const { sort, dir, ticked, queue } = h.props;
    const all = h.props.columns;
    const columns = shownColumns(
      resizing === null ? all : moveEdge(all, resizing.key, resizing.by),
    );

    /** The edge at a column's start: dragging it gives this column's room to the one before. */
    const edge = (column: Column) => {
      const dragged = resizing?.key === column.key;
      const bar = h.span
        .key("edge")
        .class("column-edge")
        .attrs({
          role: "separator",
          tabindex: "0",
          "aria-orientation": "vertical",
          "aria-label": `Width of ${COLUMN_INFO[column.key].label}`,
          "aria-valuemin": `${COLUMN_WIDTH.min}`,
          "aria-valuemax": `${COLUMN_WIDTH.max}`,
          "aria-valuenow": `${widthOf(column)}`,
          "aria-valuetext": `${widthOf(column)} pixels`,
          "data-dragging": dragged ? "" : undefined,
        })
        .on(
          "pointerdown",
          ({ button, x }) =>
            button === 0 ? TableHeadMessage.StartedResize({ key: column.key, at: x }) : undefined,
          { capturePointer: true },
        )
        .on("pointerup", TableHeadMessage.EndedResize())
        .on("pointercancel", TableHeadMessage.CancelledResize())
        .on(
          "keydown",
          ({ key, ctrl, meta, alt }) => {
            const by =
              ctrl || meta || alt
                ? 0
                : key === "ArrowLeft"
                  ? -KEY_STEP
                  : key === "ArrowRight"
                    ? KEY_STEP
                    : 0;
            return by === 0 ? undefined : TableHeadMessage.SteppedEdge({ key: column.key, by });
          },
          { preventDefault: true },
        );
      return dragged
        ? bar.on("pointermove", ({ x }) => TableHeadMessage.MovedEdge({ at: x }))
        : bar;
    };

    const head = (column: Column) => {
      const { key } = column;
      const { label, short, sort: by, end } = COLUMN_INFO[key];
      return h.th
        .key(key)
        .ref(HeadRef.at(key))
        .class(`c-${key}`, end && "is-end")
        .style({ width: remOf(widthOf(column)) })
        .attrs({
          scope: "col",
          // Its edge has a name of its own, which is not the column's.
          "aria-label": label,
          "aria-sort": ariaSort(by === sort, dir),
          "data-dragged": moving?.key === key ? "" : undefined,
          "data-drop":
            moving !== null && moving.over === key && moving.key !== key
              ? dropSide(all, moving.key, key)
              : undefined,
        })
        .dropTarget({ accepts: [COLUMN_DRAG], dropEffect: "move" })
        .on("dragenter", TableHeadMessage.DraggedOver({ key }))
        .on("dragleave", TableHeadMessage.DraggedOut({ key }))
        .on("drop", TableHeadMessage.DroppedOn({ key }))
        .children(
          edge(column),
          h.span
            .key("label")
            .class("column-label")
            .draggable({ [COLUMN_DRAG]: key }, { effectAllowed: "move" })
            .on("dragstart", TableHeadMessage.StartedDrag({ key }))
            .on("dragend", TableHeadMessage.EndedDrag())
            .children(by === undefined ? label : sortButton(h, by, label, short, sort, dir)),
        );
    };

    /** A head that stays where it is. */
    const fixed = (key: string, label: string, by: SortKey) =>
      h.th
        .key(key)
        .class(`c-${key}`)
        .attrs({ scope: "col", "aria-sort": ariaSort(by === sort, dir) })
        .children(sortButton(h, by, label, undefined, sort, dir));

    const silent = (key: string, label: string) =>
      h.th
        .key(key)
        .class(`c-${key}`)
        .attr("scope", "col")
        .children(h.span.class("sr-only").children(label));

    return (
      h.thead
        // Its controls keep their own keys.
        .on("keydown", () => undefined)
        .children(
          h.tr.children(
            h.th
              .key("check")
              .class("c-check")
              .attr("scope", "col")
              .children(
                h.label.class("check-target").children(
                  h.input
                    .class("check")
                    .attrs({
                      type: "checkbox",
                      "aria-label": "Select all shown downloads",
                      // The property is the live state; the attribute lets tests and styles see it too.
                      "data-mixed": ticked === "some" ? "" : undefined,
                    })
                    .checked(ticked === "all")
                    .prop("indeterminate", ticked === "some")
                    .on("change", () => TableHeadMessage.ToggledAll()),
                ),
              ),
            queue ? fixed("queue", "Queue", "queue") : null,
            silent("tile", "Type"),
            fixed("name", "Name", "name"),
            columns.map(head),
            silent("actions", "Actions"),
          ),
        )
    );
  },
});
