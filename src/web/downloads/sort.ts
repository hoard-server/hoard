/**
 * The order of the downloads list: the sortable columns, how each compares,
 * which way a column starts, and what a sort announces. Pure, so the column
 * heads, the cards' Sort menu and the tests share one set of rules.
 */
import { Schema } from "effect";

import { isFinished, type Job, type JobState } from "../../domain/Job.ts";
import { percentOf } from "../../ui/Meter.ts";
import { ENGINE_NAME, jobHost, jobName } from "../shared/parts.ts";
import type { DownloadsView } from "./list.ts";

/** A sortable column. `queue` is the order downloads start in, for the Unfinished view only. */
export const SortKey = Schema.Literals([
  "queue",
  "name",
  "size",
  "status",
  "added",
  "percent",
  "downloaded",
  "finished",
  "site",
  "category",
  "engine",
]);

/** Decoded form of {@link SortKey}. */
export type SortKey = typeof SortKey.Type;

/** Which way a column is sorted. */
export const SortDirection = Schema.Literals(["asc", "desc"]);

/** Decoded form of {@link SortDirection}. */
export type SortDirection = typeof SortDirection.Type;

/** The order states sort in: what needs attention first. */
export const STATE_ORDER: Readonly<Record<JobState, number>> = {
  downloading: 0,
  resolving: 1,
  "post-processing": 2,
  queued: 3,
  paused: 4,
  failed: 5,
  done: 6,
};

/** The sort as the address holds it: a sort it leaves out is the view's own. */
export interface SortSearch {
  readonly sort?: SortKey;
  readonly dir: SortDirection;
}

/** The order a view opens in: Unfinished as the queue, the others newest first. */
const defaultSort = (view: DownloadsView): SortKey => (view === "unfinished" ? "queue" : "added");

/** The sort keys a view offers. */
export const sortKeysOf = (view: DownloadsView): ReadonlyArray<SortKey> =>
  SortKey.literals.filter((key) => key !== "queue" || view === "unfinished");

/** What the cards sort by: only what a card shows. */
export const CARD_SORTS: ReadonlySet<SortKey> = new Set([
  "queue",
  "name",
  "size",
  "status",
  "added",
]);

/** The order shown for an address. The queue has one direction, and only Unfinished shows it. */
export const sortOf = (
  search: SortSearch & { readonly view: DownloadsView },
): { readonly sort: SortKey; readonly dir: SortDirection } => {
  const { view, sort = defaultSort(view), dir } = search;
  if (sort !== "queue") return { sort, dir };
  return view === "unfinished" ? { sort, dir: "asc" } : { sort: "added", dir: "desc" };
};

/** The address's sort for an order in `view`; the view's own order leaves it out. */
export const sortSearch = (
  view: DownloadsView,
  sort: SortKey,
  dir: SortDirection,
): { readonly sort: SortKey | undefined; readonly dir: SortDirection } => ({
  sort: sort === defaultSort(view) ? undefined : sort,
  dir: sort === "queue" ? "desc" : dir,
});

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** In the queue's order: what runs, what waits, then what neither runs nor waits. */
const queueRank = (state: JobState): number =>
  state === "queued" ? 1 : state === "paused" || isFinished(state) ? 2 : 0;

/** Whether a job has nothing to compare in a column: such rows go last. */
const isUnknown = (key: SortKey, job: Job): boolean => {
  switch (key) {
    case "size":
      return job.sizeBytes === null;
    case "percent":
      return percentOf(job) === null;
    case "finished":
      return job.finishedAt === null;
    default:
      return false;
  }
};

/** Compares two jobs by one column, ascending; {@link sortJobs} puts what is unknown last. */
const compare = (key: SortKey, a: Job, b: Job, categoryName: (id: string) => string): number => {
  switch (key) {
    case "queue": {
      const rank = queueRank(a.state);
      return rank - queueRank(b.state) || (rank === 2 ? 0 : a.queuePosition - b.queuePosition);
    }
    case "name":
      return collator.compare(jobName(a), jobName(b));
    case "size":
      return (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0);
    case "status":
      return STATE_ORDER[a.state] - STATE_ORDER[b.state];
    case "added":
      return a.createdAt.localeCompare(b.createdAt);
    case "percent":
      return (percentOf(a) ?? 0) - (percentOf(b) ?? 0);
    case "downloaded":
      return a.doneBytes - b.doneBytes;
    case "finished":
      return (a.finishedAt ?? "").localeCompare(b.finishedAt ?? "");
    case "site":
      return collator.compare(jobHost(a), jobHost(b));
    case "category":
      return collator.compare(categoryName(a.category), categoryName(b.category));
    case "engine":
      return collator.compare(ENGINE_NAME[a.engine], ENGINE_NAME[b.engine]);
  }
};

/** The jobs in the order the table shows: by `key` and `direction`, newest first among equals. */
export const sortJobs = (
  jobs: ReadonlyArray<Job>,
  key: SortKey,
  direction: SortDirection,
  /** A category's name by its id. */
  categoryName: (id: string) => string = (id) => id,
): ReadonlyArray<Job> => {
  const factor = direction === "asc" ? 1 : -1;
  return [...jobs].sort((a, b) => {
    // What is unknown goes last whichever way the column runs: the direction
    // applies only between two known ones.
    if (isUnknown(key, a) !== isUnknown(key, b)) return isUnknown(key, a) ? 1 : -1;
    return factor * compare(key, a, b, categoryName) || b.createdAt.localeCompare(a.createdAt);
  });
};

/** The direction a column starts in when first chosen: names A to Z, the rest largest or newest first. */
export const FIRST_DIRECTION: Readonly<Record<SortKey, SortDirection>> = {
  queue: "asc",
  name: "asc",
  size: "desc",
  status: "asc",
  added: "desc",
  percent: "desc",
  downloaded: "desc",
  finished: "desc",
  site: "asc",
  category: "asc",
  engine: "asc",
};

/** The sort after a click on `clicked`: the same column turns around (but the queue), another starts afresh. */
export const nextSort = (
  current: SortKey,
  direction: SortDirection,
  clicked: SortKey,
): { readonly sort: SortKey; readonly dir: SortDirection } =>
  clicked === current && clicked !== "queue"
    ? { sort: clicked, dir: direction === "asc" ? "desc" : "asc" }
    : { sort: clicked, dir: FIRST_DIRECTION[clicked] };

/** How each column is named in words, for the sort control and the announcement. */
export const SORT_LABEL: Readonly<Record<SortKey, string>> = {
  queue: "Queue order",
  name: "Name",
  size: "Size",
  status: "Status",
  added: "Added",
  percent: "Percentage",
  downloaded: "Downloaded",
  finished: "Finished",
  site: "Site",
  category: "Category",
  engine: "Downloaded by",
};

/** What a sort announces: "Sorted by date added, descending." */
export const sortAnnouncement = (sort: SortKey, dir: SortDirection): string =>
  sort === "queue"
    ? "In queue order."
    : `Sorted by ${sort === "added" ? "date added" : SORT_LABEL[sort].toLowerCase()}, ${
        dir === "asc" ? "ascending" : "descending"
      }.`;
