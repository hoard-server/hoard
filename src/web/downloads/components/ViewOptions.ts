/**
 * The View button and its panel: how the list is sorted and grouped, how high
 * its rows are, and which columns it has, in which order. A panel of fields,
 * not a menu: it stays open while things are tried.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { FOCUS } from "../../../ui/tokens.ts";
import {
  COLUMN_INFO,
  type Column,
  ColumnKey,
  DEFAULT_LIST,
  dropSide,
  GroupBy,
  ListLayout,
  moveColumn,
  RowSize,
  showColumn,
  stepColumn,
} from "../listLayout.ts";
import { FIRST_DIRECTION, SORT_LABEL, SortDirection, SortKey } from "../sort.ts";
import { COLUMN_DRAG, placeWords } from "./TableHead.ts";

/** Facts the panel reacts to. */
export const ViewOptionsMessage = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  ChoseSort: { key: SortKey },
  ClickedDirection: {},
  ChoseGroup: { group: GroupBy },
  ChoseRows: { rows: RowSize },
  ToggledColumn: { key: ColumnKey, shown: Schema.Boolean },
  ClickedStep: { key: ColumnKey, by: Schema.Literals([-1, 1]) },
  StartedDrag: { key: ColumnKey },
  DraggedOver: { key: ColumnKey },
  DraggedOut: { key: ColumnKey },
  DroppedOn: { key: ColumnKey },
  EndedDrag: {},
  ClickedReset: {},
});

/** Decoded form of {@link ViewOptionsMessage}. */
export type ViewOptionsMessage = typeof ViewOptionsMessage.Type;

/** What the panel tells the page. */
export const ViewOptionsEvents = UiSchema.TaggedEnum({
  ChoseSort: { key: SortKey, dir: SortDirection },
  /** `announcement` says in words what changed out of sight. */
  ChangedLayout: { layout: ListLayout, announcement: Schema.String },
});

const Model = Schema.Struct({
  open: Schema.Boolean,
  /** A column being dragged, and the one it is over. */
  moving: Schema.NullOr(Schema.Struct({ key: ColumnKey, over: Schema.NullOr(ColumnKey) })),
});

/** The sizes of rows, from low to high. */
const ROW_LABEL: Readonly<Record<RowSize, string>> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
};

const GROUP_LABEL: Readonly<Record<GroupBy, string>> = {
  none: "Nothing",
  status: "Status",
  date: "Date added",
  category: "Category",
  site: "Site",
};

const HEADING = "text-xs font-medium text-slate-600 dark:text-slate-400";

const SELECT = `view-select ${FOCUS}`;

/** The View button with its panel. */
export const ViewOptions = Html.component({
  name: "ViewOptions",
  props: Schema.Struct({
    layout: ListLayout,
    sort: SortKey,
    dir: SortDirection,
    /** What the view can be sorted by. */
    sorts: Schema.Array(SortKey),
  }),
  model: Model,
  message: ViewOptionsMessage,
  events: ViewOptionsEvents,
  restore: false,
}).make({
  init: () => ({ open: false, moving: null }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open, moving: null }),
    ChoseSort: ($, { key }) =>
      $.emit(ViewOptionsEvents.ChoseSort({ key, dir: FIRST_DIRECTION[key] })),
    ClickedDirection: ($) =>
      $.emit(
        ViewOptionsEvents.ChoseSort({
          key: $.props.sort,
          dir: $.props.dir === "asc" ? "desc" : "asc",
        }),
      ),
    ChoseGroup: ($, { group }) =>
      $.emit(
        ViewOptionsEvents.ChangedLayout({
          layout: { ...$.props.layout, group },
          announcement:
            group === "none" ? "Not grouped." : `Grouped by ${GROUP_LABEL[group].toLowerCase()}.`,
        }),
      ),
    ChoseRows: ($, { rows }) =>
      $.emit(
        ViewOptionsEvents.ChangedLayout({
          layout: { ...$.props.layout, rows },
          announcement: "",
        }),
      ),
    ToggledColumn: ($, { key, shown }) =>
      $.emit(
        ViewOptionsEvents.ChangedLayout({
          layout: { ...$.props.layout, columns: showColumn($.props.layout.columns, key, shown) },
          announcement: "",
        }),
      ),
    ClickedStep: ($, { key, by }) => {
      const columns = stepColumn($.props.layout.columns, key, by);
      return columns === $.props.layout.columns
        ? $.model
        : $.emit(
            ViewOptionsEvents.ChangedLayout({
              layout: { ...$.props.layout, columns },
              announcement: placeWords(columns, key),
            }),
          );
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
      const columns = moveColumn($.props.layout.columns, moving.key, over);
      const next = $.evolve({ moving: null });
      return columns === $.props.layout.columns
        ? next
        : next.emit(
            ViewOptionsEvents.ChangedLayout({
              layout: { ...$.props.layout, columns },
              announcement: placeWords(columns, moving.key),
            }),
          );
    },
    EndedDrag: ($) => ($.model.moving === null ? $.model : $.evolve({ moving: null })),
    ClickedReset: ($) =>
      $.emit(
        ViewOptionsEvents.ChangedLayout({
          layout: { ...$.props.layout, columns: DEFAULT_LIST.columns },
          announcement: "The columns are as they came.",
        }),
      ),
  },
  view: (h, { open, moving }) => {
    const { layout, sort, dir, sorts } = h.props;
    const { columns } = layout;
    const panelId = h.id("view-options");
    const sortId = h.id("view-sort");
    const groupId = h.id("view-group");
    const columnsId = h.id("view-columns");

    const columnRow = ({ key, shown }: Column, index: number) => {
      const { label } = COLUMN_INFO[key];
      return h.li
        .key(key)
        .class("view-column")
        .attrs({
          "data-column": key,
          "data-dragged": moving?.key === key ? "" : undefined,
          "data-drop":
            moving !== null && moving.over === key && moving.key !== key
              ? dropSide(columns, moving.key, key)
              : undefined,
        })
        .dropTarget({ accepts: [COLUMN_DRAG], dropEffect: "move" })
        .on("dragenter", ViewOptionsMessage.DraggedOver({ key }))
        .on("dragleave", ViewOptionsMessage.DraggedOut({ key }))
        .on("drop", ViewOptionsMessage.DroppedOn({ key }))
        .children(
          // For a mouse; the arrows do the same for the keyboard and touch.
          h.span
            .class("queue-handle")
            .attrs({ "aria-hidden": "true", title: "Drag to change the order" })
            .draggable({ [COLUMN_DRAG]: key }, { effectAllowed: "move" })
            .on("dragstart", ViewOptionsMessage.StartedDrag({ key }))
            .on("dragend", ViewOptionsMessage.EndedDrag())
            .children(icon(h, "drag", { size: "size-4" })),
          h.label.class("view-check").children(
            h.input
              .class("check")
              .attr("type", "checkbox")
              .checked(shown)
              .on("change", ({ checked }) =>
                ViewOptionsMessage.ToggledColumn({ key, shown: checked }),
              ),
            label,
          ),
          button(h, {
            kind: "icon",
            ghost: true,
            key: `up:${key}`,
            label: `Move ${label} earlier`,
            icon: "moveUp",
            softDisabled: index === 0,
            className: "view-step",
            onClick: ViewOptionsMessage.ClickedStep({ key, by: -1 }),
          }),
          button(h, {
            kind: "icon",
            ghost: true,
            key: `down:${key}`,
            label: `Move ${label} later`,
            icon: "moveDown",
            softDisabled: index === columns.length - 1,
            className: "view-step",
            onClick: ViewOptionsMessage.ClickedStep({ key, by: 1 }),
          }),
        );
    };

    return h.div.class("view-options").children(
      button(h, {
        kind: "icon-text",
        key: "view-trigger",
        label: "View",
        icon: "view",
        attrs: { popovertarget: panelId, "aria-expanded": open ? "true" : "false" },
      }),
      h.div
        .key("panel")
        .class("menu view-panel")
        .attrs({ id: panelId, role: "group", "aria-label": "View" })
        .popover("auto", open)
        .on("toggle", ({ open: shown }) => ViewOptionsMessage.Toggled({ open: shown }))
        .children(
          !open
            ? null
            : [
                h.div
                  .key("order")
                  .class("view-fields")
                  .children(
                    h.label.class(HEADING).attr("for", sortId).children("Sort by"),
                    h.div.class("flex items-center gap-1").children(
                      h.select
                        .class(SELECT)
                        .attr("id", sortId)
                        .value(sort)
                        .on("change", ({ value }) => {
                          const key = sorts.find((one) => one === value);
                          return key === undefined
                            ? undefined
                            : ViewOptionsMessage.ChoseSort({ key });
                        })
                        .children(
                          sorts.map((key) =>
                            h.option.key(key).attr("value", key).children(SORT_LABEL[key]),
                          ),
                        ),
                      button(h, {
                        kind: "icon",
                        ghost: true,
                        key: "direction",
                        label: dir === "asc" ? "Ascending: turn around" : "Descending: turn around",
                        icon: dir === "asc" ? "sortAscending" : "sortDescending",
                        // The queue has one order only.
                        softDisabled: sort === "queue",
                        onClick: ViewOptionsMessage.ClickedDirection(),
                      }),
                    ),
                    h.label.class(HEADING).attr("for", groupId).children("Group by"),
                    h.select
                      .class(SELECT)
                      .attr("id", groupId)
                      .value(layout.group)
                      .on("change", ({ value }) => {
                        const group = GroupBy.literals.find((one) => one === value);
                        return group === undefined
                          ? undefined
                          : ViewOptionsMessage.ChoseGroup({ group });
                      })
                      .children(
                        GroupBy.literals.map((group) =>
                          h.option.key(group).attr("value", group).children(GROUP_LABEL[group]),
                        ),
                      ),
                  ),
                h.fieldset
                  .key("rows")
                  .class("view-rows")
                  .children(
                    h.legend.class(HEADING).children("Rows"),
                    h.div.class("view-sizes").children(
                      RowSize.literals.map((rows) =>
                        h.label
                          .key(rows)
                          .class("view-size")
                          .children(
                            h.input
                              .class("sr-only")
                              .attrs({ type: "radio", name: "view-rows", value: rows })
                              .checked(layout.rows === rows)
                              .on("change", ViewOptionsMessage.ChoseRows({ rows })),
                            ROW_LABEL[rows],
                          ),
                      ),
                    ),
                  ),
                h.div
                  .key("columns-head")
                  .class("view-columns-head")
                  .children(
                    h.p.class(HEADING).attr("id", columnsId).children("Columns"),
                    button(h, {
                      kind: "text",
                      ghost: true,
                      key: "reset",
                      label: "Reset columns",
                      onClick: ViewOptionsMessage.ClickedReset(),
                    }),
                  ),
                h.ul
                  .key("columns")
                  .class("view-columns")
                  .attrs({ role: "list", "aria-labelledby": columnsId })
                  .children(columns.map(columnRow)),
              ],
        ),
    );
  },
});
