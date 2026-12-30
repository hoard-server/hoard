import { Clock, Effect, Layer, Option, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, Subscription } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import type { ApiError } from "../../../domain/ApiError.ts";
import type { Job } from "../../../domain/Job.ts";
import { beforeForDrop, beforeForStep } from "../../../domain/queue.ts";
import { categoriesOf, ListCategories } from "../../categories/queries/ListCategories.ts";
import { CategoriesApi } from "../../categories/services/CategoriesApi.ts";
import { ListKeys } from "../../keys/queries/ListKeys.ts";
import { KeysApi } from "../../keys/services/KeysApi.ts";
import { AppRoute, DownloadsRoute } from "../../routes.ts";
import { jobName } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { GetSettings } from "../../settings/queries/GetSettings.ts";
import { SettingsApi } from "../../settings/services/SettingsApi.ts";
import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { button } from "../../../ui/IconButton.ts";
import { panel, PHONE, topBar, viewHeader } from "../../shell/Panel.ts";
import { DEFAULT_DETAILS, DetailsLayout } from "../../shell/Preferences.ts";
import {
  askRemoval,
  confirmedBatch,
  expireNow,
  planRun,
  withRemoved,
  withResult,
} from "../batch.ts";
import {
  batchRequests,
  ControlJob,
  CopyLink,
  HoldTimer,
  MoveJob,
  OpenTorrentFile,
  RefreshJobs,
  RemoveJob,
  SetCategory,
} from "../commands.ts";
import {
  allows,
  isShown,
  matchesSearch,
  shownInfo,
  sourceLabel,
  summarize,
  torrentFiles,
  torrentToAsk,
  totalSpeed,
} from "../list.ts";
import { DEFAULT_LIST, ListLayout } from "../listLayout.ts";
import { LIST_SHORTCUTS, listKey } from "../listKeys.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import {
  anchorIn,
  drifted,
  held,
  jobsOf,
  movedCursor,
  rangeTo,
  shownNow,
  tickedOf,
  toggleAll,
  toggleRow,
} from "../selection.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { nextSort, sortAnnouncement, sortKeysOf, sortOf, sortSearch } from "../sort.ts";
import { banners } from "../views/Banners.ts";
import { type BulkFacts, clearListButton, selectionBar } from "../views/BulkActions.ts";
import { categoryDialog } from "../views/CategoryDialog.ts";
import { compactSort } from "../views/CompactSort.ts";
import { removeDialog } from "../views/RemoveDialog.ts";
import { listContent, listFacts, listStatus } from "../views/ListBody.ts";
import { listMenu, menuShown } from "../views/PointerMenu.ts";
import { RowRef } from "../views/Row.ts";
import { AddButtonRef, addFab, SearchRef, topBarItems } from "../views/TopBar.ts";
import { AddForm } from "./AddForm.ts";
import { Details } from "./Details.ts";
import {
  BatchDeadline,
  DownloadsEvents,
  DownloadsMessage,
  failedOutcome,
  INITIAL,
  Model,
  panelLayout,
  withList,
  pointerMenuId,
  restoreDownloads,
} from "./model.ts";
import { ViewOptions } from "./ViewOptions.ts";

export { DownloadsEvents, DownloadsMessage, restoreDownloads } from "./model.ts";
export { TRACKING_ENDED } from "../views/Banners.ts";
export { expireNow, withResult } from "../batch.ts";

/** Focuses the Add control, once the dialog that hid it has closed. */
const focusAdd = HtmlCommand.focus(AddButtonRef, () => DownloadsMessage.FocusedAdd());

/** Focuses the search field. */
const focusSearch = HtmlCommand.focus(SearchRef, () => DownloadsMessage.FocusedSearch());

/** The header's button for the details panel. */
const DetailsToggleRef = Html.ref("DetailsToggle", "button");

/** Focuses that button, once the panel that had the focus is gone. */
const focusDetailsToggle = HtmlCommand.focus(DetailsToggleRef, () =>
  DownloadsMessage.FocusedDetailsToggle(),
);

/** Brings a row the keyboard moved to into sight. */
const scrollToRow = (id: string) =>
  HtmlCommand.scrollIntoView(RowRef.at(id), () => DownloadsMessage.ScrolledToRow(), {
    block: "nearest",
  });

/** Finds where to open the menu of a row the keyboard asked for: under its start. */
const menuAtRow = (id: string) =>
  HtmlCommand.measure(RowRef.at(id), (box) =>
    Option.match(box, {
      onNone: () => DownloadsMessage.ScrolledToRow(),
      onSome: ({ left, bottom }) =>
        DownloadsMessage.OpenedPointerMenu({ id, x: left + 48, y: bottom }),
    }),
  );

/** Replaces the address's search part, reporting nothing back. */
const patch = (
  route: DownloadsRoute,
  search: Partial<{
    -readonly [K in keyof DownloadsRoute["search"]]: DownloadsRoute["search"][K] | undefined;
  }>,
) => Router.patchSearch(AppRoute, route, search).pipe(Command.asNoop);

/** Moves a waiting job, or `null` when there is nowhere to go (`before` is `undefined`). */
const moveJob = (jobs: ReadonlyArray<Job>, id: string, before: string | null | undefined) => {
  const job = jobs.find((each) => each.id === id);
  if (job === undefined || before === undefined) return null;
  return MoveJob.make({ id, before, name: jobName(job) });
};

/** The rows as they are shown, top to bottom. */
const displayed = ($: {
  readonly model: Model;
  readonly props: { readonly list?: ListLayout | undefined; readonly route: DownloadsRoute };
  readonly queries: {
    readonly jobs: Parameters<typeof listFacts>[0];
    readonly categories: Parameters<typeof categoriesOf>[0];
  };
}): ReadonlyArray<Job> =>
  listFacts($.queries.jobs, $.props.route, withList($), categoriesOf($.queries.categories)).shown;

/** Says the sign-in is gone when a query finds it so. */
const lostSession = (result: AsyncResult.AsyncResult<unknown, ApiError>) =>
  Option.exists(AsyncResult.error(result), isSignedOut)
    ? DownloadsMessage.LostSession()
    : undefined;

const DownloadsDef = Html.component({
  name: "Downloads",
  props: Schema.Struct({
    route: DownloadsRoute,
    /** The speed card is hidden: the status bar shows the total speed instead. */
    speedInStatus: Schema.optional(Schema.Boolean),
    /** The details panel as this browser keeps it; without it the page keeps its own. */
    details: Schema.optional(DetailsLayout),
    /** The columns, rows and groups as this browser keeps them; without it the page keeps its own. */
    list: Schema.optional(ListLayout),
  }),
  model: Model,
  message: DownloadsMessage,
  events: DownloadsEvents,
  queries: {
    jobs: { query: ListJobs, args: () => ({}), onChange: lostSession },
    keys: { query: ListKeys, args: () => ({}), onChange: lostSession },
    categories: { query: ListCategories, args: () => ({}), onChange: lostSession },
    // The status bar shows the speed limit.
    settings: { query: GetSettings, args: () => ({}) },
  },
  restore: restoreDownloads,
});

/** Lays the details panel out, and tells the page's parent, which keeps it for the next visit. */
const layOutDetails = (layout: DetailsLayout) =>
  DownloadsDef.update(($) =>
    $.evolve({ details: () => layout }).emit(DownloadsEvents.ChangedDetails({ layout })),
  );

/** Lays the list out, and tells the page's parent, which keeps it for the next visit. */
const layOutList = (list: ListLayout, announcement: string) =>
  DownloadsDef.update(($) =>
    $.evolve({ list: () => list, announcement }).emit(
      DownloadsEvents.ChangedList({ layout: list }),
    ),
  );

/** Shows a download's details: a phone's dialog, or the panel, with its row selected and in sight. */
const showDetails = (id: string) =>
  DownloadsDef.update(($) => {
    if ($.model.compact) return $.evolve({ detailsOf: id, menuFor: null });
    const next = $.evolve({
      menuFor: null,
      cursor: id,
      anchor: id,
      selected: (selected) => (selected.includes(id) ? selected : [id]),
    }).run(scrollToRow(id));
    return panelLayout($).open
      ? next
      : $.combine(() => next, layOutDetails({ ...panelLayout($), open: true }));
  });

/** The downloads page, without its Layers, for tests. */
export const DownloadsNoDeps = DownloadsDef.make({
  init: ($) => ({
    ...INITIAL,
    details: $.props.details ?? DEFAULT_DETAILS,
    list: $.props.list ?? DEFAULT_LIST,
  }),
  update: {
    ClickedAdd: ($) => $.evolve({ addOpen: true }),
    PressedAdd: ($) => $.evolve({ addOpen: true }),
    ClosedAddDialog: ($) =>
      $.model.addOpen ? $.evolve({ addOpen: false, offered: null }).run(focusAdd) : $.model,
    FocusedAdd: ($) => $.model,
    // The dialog closes and the new row lights up, in a view that shows it.
    AddedJob: ($, { job }) => {
      const next = $.evolve({
        addOpen: false,
        offered: null,
        highlight: job.id,
        query: (query) => (matchesSearch(job, query) ? query : ""),
        announcement: `Added ${jobName(job)}.`,
      }).run(focusAdd);
      return isShown($.props.route.search, job)
        ? next
        : next.run(patch($.props.route, { view: undefined, category: undefined }));
    },
    // A single row's action: its reply goes to the row and the single banner, never a batch.
    ClickedControl: ($, { id, action }) =>
      $.evolve({ actionError: null, menuFor: null, trackingEnded: false }).run(
        ControlJob.make({ id, action, batch: null }),
      ),
    ClickedMove: ($, { id, step }) => {
      const jobs = jobsOf($.queries.jobs);
      const move = moveJob(jobs, id, beforeForStep(jobs, id, step));
      const next = $.evolve({ actionError: null, menuFor: null, announcement: "" });
      return move === null ? next : next.run(move);
    },
    StartedDrag: ($, { id }) => $.evolve({ dragging: () => ({ id, over: null }), menuFor: null }),
    DraggedOver: ($, { id }) =>
      $.model.dragging === null
        ? $.model
        : $.evolve({ dragging: { id: $.model.dragging.id, over: id } }),
    DraggedOut: ($, { id }) =>
      $.model.dragging?.over === id
        ? $.evolve({ dragging: { id: $.model.dragging.id, over: null } })
        : $.model,
    DroppedOn: ($, { id, over }) => {
      const jobs = jobsOf($.queries.jobs);
      const move = moveJob(jobs, id, beforeForDrop(jobs, id, over));
      const next = $.evolve({ dragging: null, actionError: null, announcement: "" });
      return move === null ? next : next.run(move);
    },
    EndedDrag: ($) => ($.model.dragging === null ? $.model : $.evolve({ dragging: null })),
    SucceededMoveJob: ($, { announcement }) => $.evolve({ announcement }),
    // Every job the view shows (as searched) whose state allows it, as one batch.
    ClickedAll: ($, { action }) => {
      const next = planRun($.model, shownNow($.queries.jobs, $.props.route, $.model.query), action);
      return next === null ? $.model : $.set(next).run(...batchRequests(next.batch));
    },
    ClickedSelected: ($, { action }) => {
      const next = planRun(
        $.model,
        tickedOf(shownNow($.queries.jobs, $.props.route, $.model.query), $.model.selected),
        action,
      );
      return next === null ? $.model : $.set(next).run(...batchRequests(next.batch));
    },
    ClickedRemove: ($, { id }) =>
      $.set(
        askRemoval(
          $.model,
          jobsOf($.queries.jobs).filter((job) => job.id === id),
          "row",
        ),
      ),
    ClickedRemoveSelected: ($) => {
      const shown = shownNow($.queries.jobs, $.props.route, $.model.query);
      return $.set(askRemoval($.model, tickedOf(shown, $.model.selected), "selected"));
    },
    ClickedClearList: ($) =>
      $.set(askRemoval($.model, shownNow($.queries.jobs, $.props.route, $.model.query), "view")),
    ToggledDeleteFiles: ($, { checked }) =>
      $.model.confirming === null
        ? $.model
        : $.evolve({ confirming: { ...$.model.confirming, deleteFiles: checked } }),
    ToggledIncludeUnfinished: ($, { checked }) =>
      $.model.confirming === null
        ? $.model
        : $.evolve({ confirming: { ...$.model.confirming, includeUnfinished: checked } }),
    ClosedRemoveDialog: ($) =>
      $.model.confirming === null ? $.model : $.evolve({ confirming: null }),
    ConfirmedRemove: ($) => {
      const confirming = $.model.confirming;
      if (confirming === null) return $.model;
      // A single row's removal reports on its own and leaves a bulk action in flight alone.
      if (confirming.scope === "row") {
        return $.evolve({ confirming: null, actionError: null, trackingEnded: false }).run(
          ...confirming.ids.map((id, index) =>
            RemoveJob.make({
              id,
              name: confirming.names[index] ?? id,
              // Only a job finished when asked has a file the box may delete.
              deleteFile: confirming.deleteFiles && confirming.finishedIds.includes(id),
              batch: null,
            }),
          ),
        );
      }
      const next = confirmedBatch($.model, confirming);
      return next === null
        ? $.evolve({ confirming: null })
        : $.set(next).run(...batchRequests(next.batch));
    },
    SucceededControlJob: ($, { id, batch }) =>
      batch === null
        ? $.model
        : $.set(withResult($.model, batch, { id, outcome: "done", reason: "", file: null })),
    // A removed job leaves the selection; the report says what happened to its file.
    SucceededRemoveJob: ($, { id, name, batch, file }) => {
      const next =
        batch === null
          ? withRemoved($.model, name, file)
          : withResult($.model, batch, { id, outcome: "done", reason: "", file });
      const selected = next.selected.filter((one) => one !== id);
      return $.set({ ...next, selected, selecting: next.selecting && selected.length > 0 });
    },
    // A bulk reply fills its batch's slot, classed by status; a single row's sets its own banner.
    // A late reply from a batch already reported is no one's answer any more.
    FailedControlJob: ($, { id, batch, status, reason }) =>
      status === 401
        ? $.emit(DownloadsEvents.LostSession())
        : batch === null
          ? $.evolve({ actionError: reason, actionErrorId: id })
          : $.set(
              withResult($.model, batch, {
                id,
                outcome: failedOutcome(status),
                reason,
                file: null,
              }),
            ),
    ClickedRefresh: ($) => $.run(RefreshJobs.make()),
    // The silent targets count as no answer, the report comes, and the next bulk action may
    // start. A reply that arrives later carries a batch id no longer active, and is ignored.
    ExpiredBatch: ($, { batch }) =>
      $.model.batch?.id === batch ? $.set(expireNow($.model)) : $.model,
    ClickedStopWaiting: ($) => $.set(expireNow($.model)),
    ToggledReport: ($) => $.evolve({ reportOpen: (open) => !open }),
    // On a phone, unticking the last card leaves selection mode.
    ToggledRow: ($, { id, checked }) => {
      const selected = toggleRow($.model.selected, id, checked);
      return $.evolve({
        selected: () => selected,
        cursor: id,
        anchor: id,
        menuFor: null,
        selecting: (on) => on && selected.length > 0,
      });
    },
    // As in a file manager: alone, one more or one less, or everything up to here.
    ClickedRow: ($, { id, add, range }) => {
      const { selected, anchor } = $.model;
      if (range) {
        const ids = displayed($).map((job) => job.id);
        const from = anchorIn(ids, anchor, id);
        return $.evolve({
          selected: () => rangeTo(ids, from, id),
          cursor: id,
          anchor: from,
          menuFor: null,
        });
      }
      return $.evolve({
        selected: () => (add ? toggleRow(selected, id, !selected.includes(id)) : [id]),
        cursor: id,
        anchor: id,
        menuFor: null,
      });
    },
    MovedCursor: ($, { to, extend }) => {
      const jobs = displayed($);
      const ids = jobs.map((job) => job.id);
      const id = movedCursor(ids, $.model.cursor, to);
      const job = jobs.find((one) => one.id === id);
      if (id === null || job === undefined) return $.model;
      const from = extend ? anchorIn(ids, $.model.anchor, id) : id;
      const selected = rangeTo(ids, from, id);
      return $.evolve({
        selected: () => selected,
        cursor: id,
        anchor: from,
        // One whose job left the list must not come back with this selection.
        menuFor: null,
        announcement: extend
          ? `${selected.length} selected, up to ${jobName(job)}.`
          : `${jobName(job)}, selected.`,
      }).run(scrollToRow(id));
    },
    ScrolledToRow: ($) => $.model,
    PressedSelectAll: ($) => {
      const selected = displayed($).map((job) => job.id);
      return $.evolve({
        selected: () => selected,
        menuFor: null,
        announcement: `${selected.length} selected.`,
      });
    },
    PressedDetails: ($) => {
      const ticked = tickedOf(displayed($), $.model.selected);
      const job = ticked.find(({ id }) => id === $.model.cursor) ?? ticked[0];
      return job === undefined ? $.model : $.combine(showDetails(job.id));
    },
    // Pauses what runs or waits; with nothing to pause, resumes.
    PressedRun: ($) => {
      const ticked = tickedOf(displayed($), $.model.selected);
      const action = ticked.some(({ state }) => allows("pause", state)) ? "pause" : "resume";
      const [first] = ticked;
      if (first !== undefined && ticked.length === 1) {
        return allows(action, first.state)
          ? $.evolve({ actionError: null, trackingEnded: false }).run(
              ControlJob.make({ id: first.id, action, batch: null }),
            )
          : $.model;
      }
      const next = planRun($.model, ticked, action);
      return next === null ? $.model : $.set(next).run(...batchRequests(next.batch));
    },
    PressedRemove: ($) => {
      const ticked = tickedOf(displayed($), $.model.selected);
      return $.set(askRemoval($.model, ticked, ticked.length === 1 ? "row" : "selected"));
    },
    // A right click outside the selection selects that row alone, as a click does.
    OpenedPointerMenu: ($, { id, x, y }) => {
      const kept = $.model.selected.includes(id);
      const count = $.model.pointerMenu.count + 1;
      return $.evolve({
        selected: (selected) => (kept ? selected : [id]),
        cursor: id,
        anchor: (anchor) => (kept ? anchor : id),
        pointerMenu: { x, y, count },
        menuFor: pointerMenuId(count),
      });
    },
    PressedMenuKey: ($, { id: on }) => {
      if (on !== null) return $.run(menuAtRow(on));
      const ticked = tickedOf(displayed($), $.model.selected);
      const job = ticked.find(({ id }) => id === $.model.cursor) ?? ticked[0];
      return job === undefined ? $.model : $.run(menuAtRow(job.id));
    },
    ToggledAll: ($, { ids, checked }) =>
      $.evolve({ selected: (selected) => toggleAll(selected, ids, checked), menuFor: null }),
    ClickedSort: ($, { key }) => {
      const { search } = $.props.route;
      const now = sortOf(search);
      const next = nextSort(now.sort, now.dir, key);
      return $.evolve({ announcement: sortAnnouncement(next.sort, next.dir) }).run(
        patch($.props.route, sortSearch(search.view, next.sort, next.dir)),
      );
    },
    ChoseSort: ($, { key, dir }) =>
      $.evolve({ menuFor: null, announcement: sortAnnouncement(key, dir) }).run(
        patch($.props.route, sortSearch($.props.route.search.view, key, dir)),
      ),
    ChangedQuery: ($, { value }) => $.evolve({ query: value }),
    ClearedQuery: ($) => $.evolve({ query: "" }).run(focusSearch),
    // Selection mode is a phone's: a wide window always shows the tick boxes.
    // A hold started on a phone layout ends with it: its late timer then finds no press.
    ChangedLayout: ($, { compact }) =>
      $.evolve({
        compact,
        detailsOf: null,
        searchOpen: false,
        selecting: (on) => on && compact,
        pressing: null,
        // A phone's empty search field is gone, and a field taken away may not say it lost the focus.
        searching: (on) => on && !(compact && $.model.query === ""),
      }),
    ClickedSelect: ($) =>
      $.model.selecting
        ? $.evolve({ selecting: false, selected: [] })
        : $.evolve({ selecting: true, menuFor: null }),
    PressedCard: ($, { id, x, y }) => {
      if (!$.model.compact) return $.model;
      const token = $.model.pressCount + 1;
      return $.evolve({ pressCount: token, pressing: { id, token, x, y } }).run(
        HoldTimer.make({ token }),
      );
    },
    MovedPointer: ($, { x, y }) =>
      $.model.pressing !== null && drifted($.model.pressing, x, y)
        ? $.evolve({ pressing: null })
        : $.model,
    ReleasedCard: ($) => ($.model.pressing === null ? $.model : $.evolve({ pressing: null })),
    HeldCard: ($, { token }) => $.set(held($.model, token)),
    OpenedContextMenu: ($) => $.model,
    ClickedSearch: ($) => $.evolve({ searchOpen: true }).run(focusSearch),
    ClosedSearch: ($) => $.evolve({ searchOpen: false, query: "" }),
    ClearedSelection: ($) => $.evolve({ selected: [], selecting: false }),
    PressedSearch: ($) => $.evolve({ searchOpen: $.model.compact }).run(focusSearch),
    FocusedSearch: ($) => $.model,
    FocusedField: ($, { focused }) => $.evolve({ searching: focused }),
    ToggledMenu: ($, { id, open }) =>
      open
        ? $.evolve({ menuFor: id })
        : $.model.menuFor === id
          ? $.evolve({ menuFor: null })
          : $.model,
    ClickedDetails: ($, { id }) => $.combine(showDetails(id)),
    ClosedDetails: ($) =>
      $.combine(layOutDetails({ ...panelLayout($), open: false })).run(focusDetailsToggle),
    // The dialog gives the focus back by itself.
    ClosedDetailsDialog: ($) =>
      $.model.detailsOf === null ? $.model : $.evolve({ detailsOf: null }),
    ClickedDetailsPanel: ($) =>
      $.combine(layOutDetails({ ...panelLayout($), open: !panelLayout($).open })),
    ChangedDetailsLayout: ($, { layout }) => $.combine(layOutDetails(layout)),
    FocusedDetailsToggle: ($) => $.model,
    ChangedListLayout: ($, { layout, announcement }) => $.combine(layOutList(layout, announcement)),
    ChangedColumns: ($, { columns, announcement }) =>
      $.combine(layOutList({ ...withList($).list, columns }, announcement)),
    ClickedCategory: ($, { id }) => {
      const job = jobsOf($.queries.jobs).find((one) => one.id === id);
      return job === undefined
        ? $.model
        : $.evolve({ categorizing: () => ({ id, category: job.category }), menuFor: null });
    },
    ChoseCategory: ($, { category }) =>
      $.evolve({ categorizing: (open) => (open === null ? null : { ...open, category }) }),
    ClosedCategoryDialog: ($) =>
      $.model.categorizing === null ? $.model : $.evolve({ categorizing: null }),
    SubmittedCategory: ($) => {
      const { categorizing } = $.model;
      const job = jobsOf($.queries.jobs).find(({ id }) => id === categorizing?.id);
      const category = categoriesOf($.queries.categories)?.find(
        ({ id }) => id === categorizing?.category,
      );
      // The dialog says why it can't be saved: no list yet, or the category is gone.
      if (job !== undefined && category === undefined) return $.model;
      const next = $.evolve({ categorizing: null, actionError: null, announcement: "" });
      return job === undefined || category === undefined
        ? next
        : next.run(
            SetCategory.make({
              id: job.id,
              name: jobName(job),
              folder: job.folder,
              category: category.id,
              categoryName: category.name,
            }),
          );
    },
    SucceededSetCategory: ($, { announcement }) => $.evolve({ announcement }),
    ClickedCopyLink: ($, { url, name }) =>
      $.evolve({ menuFor: null, announcement: "" }).run(CopyLink.make({ url, name })),
    CopiedLink: ($, { name }) => $.evolve({ announcement: `Copied the link of ${name}.` }),
    FailedCopyLink: ($) =>
      $.evolve({ announcement: "The browser refused the copy. Open the menu and try again." }),
    ClickedOpenNavigation: ($) => $.emit(DownloadsEvents.OpenedNavigation()),
    // Out of the address again, so a reload shows the list as it is by then.
    FollowedLink: ($, { id }) =>
      $.combine(showDetails(id), ($) => $.run(patch($.props.route, { download: undefined }))),
    ListedTorrentFiles: ($) =>
      $.evolve({
        settledTorrents: () => torrentFiles(jobsOf($.queries.jobs)).map(({ id }) => id),
      }),
    ClickedOpenTorrent: ($, { id }) => {
      const job = jobsOf($.queries.jobs).find((one) => one.id === id);
      const next = $.evolve({ menuFor: null, actionError: null });
      return job === undefined ? next : next.run(OpenTorrentFile.make({ id, name: jobName(job) }));
    },
    // The question had the focus, and is gone.
    DeclinedTorrent: ($, { id }) =>
      $.evolve({ settledTorrents: (settled) => [...(settled ?? []), id] }).run(focusAdd),
    FoundTorrentFile: ($, offered) =>
      $.evolve({
        addOpen: true,
        offered: () => offered,
        settledTorrents: (settled) => [...(settled ?? []), offered.id],
      }),
    FailedOpenTorrent: ($, { status, reason }) =>
      status === 401
        ? $.emit(DownloadsEvents.LostSession())
        : $.evolve({ actionError: reason, actionErrorId: null }),
    LostSession: ($) => $.emit(DownloadsEvents.LostSession()),
    Ticked: ($, { now }) => $.evolve({ now }),
  },
  subscriptions: ({ model, props, queries }) => [
    // A link to one download waits for the list, which has its row.
    ...(props.route.search.download === undefined || !AsyncResult.isSuccess(queries.jobs)
      ? []
      : [
          Subscription.make("link", props.route.search.download, (id) =>
            Stream.succeed(DownloadsMessage.FollowedLink({ id })),
          ),
        ]),
    ...(model.settledTorrents === null && AsyncResult.isSuccess(queries.jobs)
      ? [Subscription.make("torrent-files", Stream.succeed(DownloadsMessage.ListedTorrentFiles()))]
      : []),
    // The relative times move on twice a minute.
    Subscription.make(
      "clock",
      Stream.fromEffectSchedule(Clock.currentTimeMillis, Schedule.spaced("30 seconds")).pipe(
        Stream.map((now) => DownloadsMessage.Ticked({ now })),
      ),
    ),
    // `n` adds, and Ctrl+F (Cmd+F on a Mac) searches the list. Pressed again in the search
    // field it is the browser's own find. Typing in a field types.
    HtmlSubscription.keySequences([
      ...(model.addOpen ? [] : [{ key: "n", message: DownloadsMessage.PressedAdd() }]),
      ...(model.searching
        ? []
        : [{ key: "f", mod: true, whileTyping: true, message: DownloadsMessage.PressedSearch() }]),
    ]),
    HtmlSubscription.onMediaQuery(PHONE, (compact) => DownloadsMessage.ChangedLayout({ compact })),
    // A bulk action's deadline, keyed on its id: a new batch starts a new one, and a
    // batch that has its report ends the wait.
    ...(model.batch === null
      ? []
      : [
          Subscription.make("batch-deadline", model.batch.id, (batch) =>
            Stream.fromEffect(Effect.flatMap(BatchDeadline, (ms) => Effect.sleep(ms))).pipe(
              Stream.map(() => DownloadsMessage.ExpiredBatch({ batch })),
            ),
          ),
        ]),
  ],
  head: ($) => [
    Head.title(shownInfo($.props.route.search, categoriesOf($.queries.categories)).title),
  ],
  view: (h, kept) => {
    const model = withList({ model: kept, props: h.props });
    const route = h.props.route;
    const panelShown = panelLayout({ model, props: h.props });
    // None until the keys have loaded, so no job is marked as from a deleted key meanwhile.
    const keys = AsyncResult.value(h.queries.keys);
    const limit = Option.getOrNull(
      Option.map(AsyncResult.value(h.queries.settings), (settings) => settings.downloadSpeedLimit),
    );
    const categories = categoriesOf(h.queries.categories);
    const sorting = Option.getOrNull(
      Option.map(AsyncResult.value(h.queries.settings), (settings) => settings.sortIntoFolders),
    );
    const sortsIntoFolders = sorting === true;
    const facts = listFacts(h.queries.jobs, route, model, categories);
    const { jobs, info, shown } = facts;
    const ticked = tickedOf(shown, model.selected);
    const bulk: BulkFacts = { shown, ticked, pending: model.batch !== null };
    // A phone has no keys to press, an empty list nothing for them, and an open menu its own.
    const keyed = !model.compact && shown.length > 0 && !menuShown(model, bulk);
    const query = model.query.trim();
    const fab = model.compact && !model.selecting && !model.addOpen && model.confirming === null;

    /** The details of a download, in the panel laid out by `layout` or in a phone's dialog. */
    const details = (id: string | null, layout: DetailsLayout | null) => {
      const job = facts.all.find((one) => one.id === id);
      return Details(h, {
        key: "details",
        props: {
          job: job ?? null,
          gone: id !== null && job === undefined,
          category: categories?.find((one) => one.id === job?.category)?.name ?? null,
          categories,
          source: job === undefined ? null : sourceLabel(job, keys),
          actionError: layout === null && model.actionErrorId === id ? model.actionError : null,
          layout,
        },
        onEmit: {
          Closed: () => DownloadsMessage.ClosedDetails(),
          ChangedLayout: ({ layout }) => DownloadsMessage.ChangedDetailsLayout({ layout }),
          CopiedLink: ({ url, name }) => DownloadsMessage.ClickedCopyLink({ url, name }),
          StoppedUpload: ({ id }) => DownloadsMessage.ClickedControl({ id, action: "stop-upload" }),
          LostSession: () => DownloadsMessage.LostSession(),
        },
      });
    };

    return panel(
      h,
      topBar(
        h,
        DownloadsMessage.ClickedOpenNavigation(),
        ...topBarItems(h, model, bulk, h.isRunning(RefreshJobs)),
      ),
      viewHeader(
        h,
        info.title,
        Option.isNone(jobs)
          ? "Loading…"
          : query === ""
            ? summarize(facts.inThisView)
            : `${summarize(shown)} matching “${query}”`,
        ticked.length === 0 || model.compact
          ? null
          : h.p
              .class("text-sm font-medium text-slate-600 tabular-nums dark:text-slate-300")
              .children(`${ticked.length} selected`),
        compactSort(h, model, route),
        model.compact
          ? null
          : ViewOptions(h, {
              key: "view",
              props: {
                layout: model.list,
                ...sortOf(route.search),
                sorts: sortKeysOf(route.search.view),
              },
              onEmit: {
                ChoseSort: ({ key, dir }) => DownloadsMessage.ChoseSort({ key, dir }),
                ChangedLayout: ({ layout, announcement }) =>
                  DownloadsMessage.ChangedListLayout({ layout, announcement }),
              },
            }),
        model.compact
          ? null
          : button(h, {
              kind: "icon",
              ghost: true,
              key: "details-panel",
              ref: DetailsToggleRef,
              label: "Details panel",
              icon: "panelBottom",
              pressed: panelShown.open,
              onClick: DownloadsMessage.ClickedDetailsPanel(),
            }),
        // A phone keeps it in the top bar's More menu.
        model.compact || Option.isNone(jobs) ? null : clearListButton(h, bulk),
      ),
      h.div.class("split").children(
        h.div
          .key("list")
          .class("list-scroller", fab && "has-fab")
          .attrs({
            role: "region",
            "aria-label": info.title,
            tabindex: "0",
            "aria-busy": Option.isNone(jobs) ? "true" : undefined,
            "aria-keyshortcuts": keyed ? LIST_SHORTCUTS : undefined,
          })
          .on("keydown", (pressed) => (keyed ? listKey(ticked.length)(pressed) : undefined), {
            preventDefault: true,
          })
          // The menu key; a right click beside the rows keeps the browser's menu.
          .on(
            "contextmenu",
            ({ button }) =>
              keyed && button !== 2 && ticked.length > 0
                ? DownloadsMessage.PressedMenuKey({ id: null })
                : undefined,
            { preventDefault: true },
          )
          .children(
            // A hairline that shows under the header once the list has scrolled.
            h.div.class("scroll-edge").attr("aria-hidden", "true"),
            // Its buttons keep their own keys.
            h.div
              .class("contents")
              .on("keydown", () => undefined)
              .children(
                banners(
                  h,
                  model,
                  facts.unreachable,
                  torrentToAsk(facts.all, model.settledTorrents),
                ),
              ),
            listContent(
              h,
              facts,
              model,
              route,
              keys,
              (id) =>
                h.isRunning(ControlJob, { id }) ||
                h.isRunning(RemoveJob, { id }) ||
                h.isRunning(SetCategory, { id }),
            ),
          ),
        !model.compact && panelShown.open ? details(model.cursor, panelShown) : null,
      ),
      model.compact && (model.selecting || ticked.length > 0)
        ? selectionBar(h, model, bulk)
        : listStatus(h, facts.all, facts.updatedAt, {
            limit,
            speed: h.props.speedInStatus === true ? totalSpeed(facts.all) : null,
          }),
      // One live region for the page: a copy, a sort, a new download. Loading has its own words.
      h.p
        .class("sr-only live-region")
        .attr("role", "status")
        .children(
          Option.isNone(jobs) && facts.failure === null ? "Loading downloads…" : model.announcement,
        ),
      fab ? addFab(h) : null,
      AddForm(h, {
        key: "add",
        props: {
          open: model.addOpen,
          categories,
          sortsIntoFolders: sorting,
          offered: model.offered,
        },
        onEmit: {
          Closed: () => DownloadsMessage.ClosedAddDialog(),
          Added: ({ job }) => DownloadsMessage.AddedJob({ job }),
          LostSession: () => DownloadsMessage.LostSession(),
        },
      }),
      model.compact ? null : listMenu(h, model, facts.all, route, bulk),
      removeDialog(h, model.confirming),
      modalDialog(h, {
        titleId: h.id("details-title"),
        title: "Download details",
        open: model.detailsOf !== null,
        onClose: DownloadsMessage.ClosedDetailsDialog(),
        className: "details-dialog",
      }).children(
        model.detailsOf === null ? null : details(model.detailsOf, null),
        dialogActions(h).children(
          button(h, {
            kind: "text",
            tone: "primary",
            label: "Done",
            onClick: DownloadsMessage.ClosedDetailsDialog(),
          }),
        ),
      ),
      categoryDialog(
        h,
        model.categorizing,
        facts.all,
        categories,
        Option.getOrNull(
          Option.map(AsyncResult.error(h.queries.categories), ({ reason }) => reason),
        ),
        sortsIntoFolders,
      ),
    );
  },
});

/** The downloads page with its Layers. The root provides the Eden client, Router and clipboard. */
export const Downloads = DownloadsNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      ListJobs.layer,
      ControlJob.layer,
      MoveJob.layer,
      OpenTorrentFile.layer,
      RemoveJob.layer,
      SetCategory.layer,
      RefreshJobs.layer,
    ).pipe(
      Layer.provide(JobsApi.layer),
      Layer.merge(ListKeys.layer.pipe(Layer.provide(KeysApi.layer))),
      Layer.merge(ListCategories.layer.pipe(Layer.provide(CategoriesApi.layer))),
      Layer.merge(GetSettings.layer.pipe(Layer.provide(SettingsApi.layer))),
      Layer.merge(CopyLink.layer),
      Layer.merge(HoldTimer.layer),
    ),
  ),
);
