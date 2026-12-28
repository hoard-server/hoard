/** The downloads list in the order it is drawn: sorted, then in groups under headings. */
import type { Category } from "../../domain/Category.ts";
import type { Job } from "../../domain/Job.ts";
import { jobHost, STATE_LABEL } from "../shared/parts.ts";
import type { GroupBy } from "./listLayout.ts";
import { type SortDirection, type SortKey, sortJobs, STATE_ORDER } from "./sort.ts";

/** Rows under one heading; `title` is `null` for a list without groups. */
export interface JobGroup {
  readonly key: string;
  readonly title: string | null;
  readonly jobs: ReadonlyArray<Job>;
}

/** What the order and the groups are made from. */
export interface Arrangement {
  readonly sort: SortKey;
  readonly dir: SortDirection;
  readonly group: GroupBy;
  /** Epoch milliseconds, to tell today from yesterday. */
  readonly now: number;
  /** `null` until they have loaded. */
  readonly categories: ReadonlyArray<Category> | null;
}

/** When something was added, newest first. */
const AGES = ["Today", "Yesterday", "Last 7 days", "Last 30 days", "Older"] as const;

/** Which of {@link AGES} a time falls in, by the reader's own calendar days. */
const ageOf = (iso: string, now: number): number => {
  const then = Date.parse(iso);
  const today = new Date(now);
  const daysAgo = (days: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - days).getTime();
  const age = [0, 1, 6, 29].findIndex((days) => then >= daysAgo(days));
  return age === -1 ? AGES.length - 1 : age;
};

/** A category's name, as the rows, the sort and the groups say it. */
export const categoryName = (id: string, categories: ReadonlyArray<Category> | null): string =>
  categories?.find((one) => one.id === id)?.name ?? (categories === null ? "" : "Deleted category");

/** The heading a job goes under, and the heading's place among the others. */
const headingOf = (
  job: Job,
  { group, now, categories }: Arrangement,
): { readonly key: string; readonly title: string; readonly rank: number } => {
  switch (group) {
    case "status":
      return { key: job.state, title: STATE_LABEL[job.state], rank: STATE_ORDER[job.state] };
    case "date": {
      const age = ageOf(job.createdAt, now);
      return { key: `${age}`, title: AGES[age] ?? "Older", rank: age };
    }
    case "category": {
      const at = categories?.findIndex(({ id }) => id === job.category) ?? -1;
      return {
        // Every category that is gone shares one heading.
        key: at === -1 ? "" : job.category,
        title: categoryName(job.category, categories) || "Category",
        rank: at === -1 ? Number.MAX_SAFE_INTEGER : at,
      };
    }
    default:
      return { key: jobHost(job), title: jobHost(job), rank: 0 };
  }
};

/** The jobs as the list shows them, top to bottom. */
export const arrange = (
  jobs: ReadonlyArray<Job>,
  arrangement: Arrangement,
): ReadonlyArray<JobGroup> => {
  const { sort, dir, group, categories } = arrangement;
  const sorted = sortJobs(jobs, sort, dir, (id) => categoryName(id, categories));
  if (group === "none") return [{ key: "all", title: null, jobs: sorted }];
  const groups = new Map<string, { title: string; rank: number; jobs: Array<Job> }>();
  for (const job of sorted) {
    const { key, title, rank } = headingOf(job, arrangement);
    const found = groups.get(key);
    if (found === undefined) groups.set(key, { title, rank, jobs: [job] });
    else found.jobs.push(job);
  }
  // Oldest first turns the days around with their downloads.
  const factor = group === "date" && sort === "added" && dir === "asc" ? -1 : 1;
  return [...groups]
    .sort(
      ([, a], [, b]) =>
        factor * (a.rank - b.rank) ||
        a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
    )
    .map(([key, { title, jobs: under }]) => ({ key, title, jobs: under }));
};

/** Whether the rows of one group are still in the order of the queue, so they can be dragged. */
export const keepsQueueOrder = (group: GroupBy): boolean => group === "none" || group === "status";
