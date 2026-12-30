/**
 * How this browser shows the downloads list: its columns, their order and
 * widths, how high its rows are, and what they are grouped by. Pure, so the
 * table, its head, the View panel and the tests share one set of rules.
 */
import { Schema } from "effect";

import type { SortKey } from "./sort.ts";

/** A column that can be hidden, moved and resized. The name always leads, and takes the room left. */
export const ColumnKey = Schema.Literals([
  "size",
  "downloaded",
  "status",
  "percent",
  "progress",
  "speed",
  "upload",
  "eta",
  "added",
  "finished",
  "site",
  "category",
  "engine",
]);

/** Decoded form of {@link ColumnKey}. */
export type ColumnKey = typeof ColumnKey.Type;

/** The least and most a column may measure, in pixels at the usual text size. */
export const COLUMN_WIDTH = { min: 56, max: 640 } as const;

/** One column as laid out; `width` is `null` for its own. */
export const Column = Schema.Struct({
  key: ColumnKey,
  shown: Schema.Boolean,
  width: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: COLUMN_WIDTH.min, maximum: COLUMN_WIDTH.max })),
  ),
});

/** Decoded form of {@link Column}. */
export type Column = typeof Column.Type;

/** The columns in their order, the hidden ones too. */
export type Columns = ReadonlyArray<Column>;

/** How high the rows are. */
export const RowSize = Schema.Literals(["small", "medium", "large"]);

/** Decoded form of {@link RowSize}. */
export type RowSize = typeof RowSize.Type;

/** What the rows are grouped by. */
export const GroupBy = Schema.Literals(["none", "status", "date", "category", "site"]);

/** Decoded form of {@link GroupBy}. */
export type GroupBy = typeof GroupBy.Type;

/** Everything the View panel changes but the sort, which the address holds. */
export const ListLayout = Schema.Struct({
  columns: Schema.Array(Column),
  rows: RowSize,
  group: GroupBy,
});

/** Decoded form of {@link ListLayout}. */
export type ListLayout = typeof ListLayout.Type;

/** What a column is called, how it reads, and how wide it is unless resized. */
export interface ColumnInfo {
  readonly label: string;
  /** What its head shows where the label is too long for it. */
  readonly short?: string;
  /** In pixels at the usual text size. */
  readonly width: number;
  /** Clicking its head sorts by this. */
  readonly sort?: SortKey;
  /** Numbers and dates line up at their end. */
  readonly end?: boolean;
  /** A card shows it, whether or not the table has its column. */
  readonly card?: boolean;
  /** Not shown until chosen. */
  readonly hidden?: boolean;
}

/** Each column's facts, in the order a new browser has them. */
export const COLUMN_INFO: Readonly<Record<ColumnKey, ColumnInfo>> = {
  size: { label: "Size", width: 96, sort: "size", end: true, card: true },
  downloaded: { label: "Downloaded", width: 112, sort: "downloaded", end: true, hidden: true },
  status: { label: "Status", width: 164, sort: "status", card: true },
  percent: { label: "Percentage", short: "%", width: 72, sort: "percent", end: true },
  progress: { label: "Progress", width: 120, card: true },
  speed: { label: "Speed", width: 96, end: true },
  upload: { label: "Upload speed", short: "Upload", width: 96, end: true, hidden: true },
  eta: { label: "Time left", width: 96, end: true },
  added: { label: "Added", width: 96, sort: "added", end: true, card: true },
  finished: { label: "Finished", width: 104, sort: "finished", end: true, hidden: true },
  site: { label: "Site", width: 160, sort: "site", hidden: true },
  category: { label: "Category", width: 120, sort: "category", hidden: true },
  engine: { label: "Downloaded by", width: 136, sort: "engine", hidden: true },
};

/** The columns a card shows, whatever the table has. */
export const CARD_COLUMNS: ReadonlyArray<ColumnKey> = ColumnKey.literals.filter(
  (key) => COLUMN_INFO[key].card === true,
);

const DEFAULT_COLUMNS: Columns = ColumnKey.literals.map((key) => ({
  key,
  shown: COLUMN_INFO[key].hidden !== true,
  width: null,
}));

/** The list as a new browser shows it, and as a phone always does. */
export const DEFAULT_LIST: ListLayout = {
  columns: DEFAULT_COLUMNS,
  rows: "medium",
  group: "none",
};

/**
 * The columns as stored, each once, with those an older version did not have
 * at the end, as they come.
 */
export const completeColumns = (stored: Columns): Columns => {
  const kept = stored.filter(
    ({ key }, index) => stored.findIndex((other) => other.key === key) === index,
  );
  return [...kept, ...DEFAULT_COLUMNS.filter(({ key }) => !kept.some((one) => one.key === key))];
};

/** The columns the table has, in order. */
export const shownColumns = (columns: Columns): Columns => columns.filter(({ shown }) => shown);

/** How wide a column is, in pixels at the usual text size. */
export const widthOf = ({ key, width }: Column): number => width ?? COLUMN_INFO[key].width;

/** The CSS width of so many pixels, growing with the reader's text size. */
export const remOf = (pixels: number): string => `${pixels / 16}rem`;

/**
 * Whether other columns show than a new browser has. The usual ones step aside
 * on a narrow window; chosen ones stay, and the list scrolls sideways.
 */
export const hasOwnColumns = (columns: Columns): boolean =>
  columns.some(({ key, shown }) => shown === (COLUMN_INFO[key].hidden === true));

/** Whether a column has another width than it came with: then the name must be kept from giving all its room. */
export const hasOwnWidths = (columns: Columns): boolean =>
  columns.some(({ shown, width }) => shown && width !== null);

/** The columns with `key` shown or hidden. */
export const showColumn = (columns: Columns, key: ColumnKey, shown: boolean): Columns =>
  columns.map((column) => (column.key === key ? { ...column, shown } : column));

/** The columns with `key` moved to where `over` is, pushing it towards where `key` was. */
export const moveColumn = (columns: Columns, key: ColumnKey, over: ColumnKey): Columns => {
  const moved = columns.find((column) => column.key === key);
  const to = columns.findIndex((column) => column.key === over);
  if (moved === undefined || to === -1 || key === over) return columns;
  return columns.filter((column) => column !== moved).toSpliced(to, 0, moved);
};

/** The columns with `key` one place earlier or later. */
export const stepColumn = (columns: Columns, key: ColumnKey, by: -1 | 1): Columns => {
  const over = columns[columns.findIndex((column) => column.key === key) + by];
  return over === undefined ? columns : moveColumn(columns, key, over.key);
};

/** Which side of `over` a drop of `key` lands on. */
export const dropSide = (columns: Columns, key: ColumnKey, over: ColumnKey): "before" | "after" =>
  columns.findIndex((column) => column.key === key) <
  columns.findIndex((column) => column.key === over)
    ? "after"
    : "before";

/**
 * The columns after the edge at the start of `key` moved `by` pixels towards
 * the end. The column before it takes what this one gives, so the edge stays
 * under the pointer and no other column moves. The name, before the first,
 * takes the room by itself.
 */
export const moveEdge = (columns: Columns, key: ColumnKey, by: number): Columns => {
  const shown = shownColumns(columns);
  const at = shown.findIndex((column) => column.key === key);
  const column = shown[at];
  if (column === undefined) return columns;
  const before = shown[at - 1];
  const { min, max } = COLUMN_WIDTH;
  const width = widthOf(column);
  const least = Math.max(width - max, before === undefined ? -Infinity : min - widthOf(before));
  const most = Math.min(width - min, before === undefined ? Infinity : max - widthOf(before));
  const moved = Math.round(Math.min(most, Math.max(least, by)));
  if (moved === 0) return columns;
  return columns.map((each) =>
    each === column
      ? { ...each, width: width - moved }
      : each === before
        ? { ...each, width: widthOf(before) + moved }
        : each,
  );
};
