/**
 * The ticked rows and the long press that ticks a card, apart from drawing
 * them. Pure, so the page's handlers stay one or two lines.
 */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { Job } from "../../domain/Job.ts";
import type { DownloadsRoute } from "../routes.ts";
import type { CursorMove, Model } from "./components/model.ts";
import { isShown, matchesSearch, type Shown } from "./list.ts";

/** The selection with `id` ticked or unticked. */
export const toggleRow = (
  selected: ReadonlyArray<string>,
  id: string,
  checked: boolean,
): ReadonlyArray<string> =>
  checked ? [...new Set([...selected, id])] : selected.filter((one) => one !== id);

/** The selection with every one of `ids` ticked or unticked, as the head's box does. */
export const toggleAll = (
  selected: ReadonlyArray<string>,
  ids: ReadonlyArray<string>,
  checked: boolean,
): ReadonlyArray<string> =>
  checked ? [...new Set([...selected, ...ids])] : selected.filter((one) => !ids.includes(one));

/**
 * The jobs the page shows for what its address picks and `query`. A ticked row outside them
 * stays ticked but is not acted on.
 */
export const shownIn = (
  jobs: ReadonlyArray<Job>,
  shown: Shown,
  query: string,
): ReadonlyArray<Job> => jobs.filter((job) => isShown(shown, job) && matchesSearch(job, query));

/** The jobs of the list query, or none yet. */
export const jobsOf = (result: AsyncResult.AsyncResult<ReadonlyArray<Job>, unknown>) =>
  Option.getOrElse(AsyncResult.value(result), () => []);

/** The jobs the page shows now: its view's, as searched. What the bulk actions act on. */
export const shownNow = (
  result: AsyncResult.AsyncResult<ReadonlyArray<Job>, unknown>,
  route: DownloadsRoute,
  query: string,
): ReadonlyArray<Job> => shownIn(jobsOf(result), route.search, query);

/** The ticked ones among `jobs`. */
export const tickedOf = (jobs: ReadonlyArray<Job>, selected: ReadonlyArray<string>) => {
  const ticked = new Set(selected);
  return jobs.filter((job) => ticked.has(job.id));
};

/** Where a key takes the cursor in the shown `ids`; the first or last row when it is nowhere yet. */
export const movedCursor = (
  ids: ReadonlyArray<string>,
  cursor: string | null,
  to: typeof CursorMove.Type,
): string | null => {
  const last = ids.length - 1;
  const at = cursor === null ? -1 : ids.indexOf(cursor);
  const next =
    to === "first"
      ? 0
      : to === "last"
        ? last
        : at === -1
          ? to === "next"
            ? 0
            : last
          : Math.min(last, Math.max(0, at + (to === "next" ? 1 : -1)));
  return ids[next] ?? null;
};

/** Where a range starts: at `anchor`, or at `id` when that row is not shown any more. */
export const anchorIn = (ids: ReadonlyArray<string>, anchor: string | null, id: string): string =>
  anchor !== null && ids.includes(anchor) ? anchor : id;

/** The shown `ids` from `anchor` to `id`, whichever comes first; `id` alone when either is not there. */
export const rangeTo = (
  ids: ReadonlyArray<string>,
  anchor: string,
  id: string,
): ReadonlyArray<string> => {
  const from = ids.indexOf(anchor);
  const to = ids.indexOf(id);
  return from === -1 || to === -1 ? [id] : ids.slice(Math.min(from, to), Math.max(from, to) + 1);
};

/** How far a finger may drift, in CSS pixels, and still hold a card. */
export const DRIFT = 10;

/** Whether a press at `pressing` has drifted too far to be a hold, now at `x`, `y`. */
export const drifted = (pressing: NonNullable<Model["pressing"]>, x: number, y: number): boolean =>
  Math.hypot(x - pressing.x, y - pressing.y) > DRIFT;

/**
 * The model once a press has lasted: the card is ticked and selection mode
 * opens. A timer of an older press, or one that ended, changes nothing.
 */
export const held = (model: Model, token: number): Model => {
  const pressing = model.pressing;
  if (pressing === null || pressing.token !== token) return model;
  return {
    ...model,
    pressing: null,
    selecting: true,
    menuFor: null,
    selected: toggleRow(model.selected, pressing.id, true),
  };
};
