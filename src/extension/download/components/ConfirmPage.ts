/**
 * Confirming a link or page sent from Chrome: the server looks it up first,
 * and the window offers what can be taken from it, with the same form as the
 * dashboard's Add URL. A link that cannot be looked up may still be
 * downloaded as a file. A stream Hoard found on a page is named after that
 * page, and the subtitle files the page loaded may be saved beside it. A magnet
 * link, or a link to a torrent file, offers the torrent's files to choose from.
 */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";

import { type Category, extensionOf } from "../../../domain/Category.ts";
import { AddressEngine, isFinished, Media } from "../../../domain/Job.ts";
import type { Resolved } from "../../../domain/Resolve.ts";
import { isMagnet, type TorrentOffer } from "../../../domain/Torrent.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { choice, group, takeForm, WEB_PAGE } from "../../../ui/TakeForm.ts";
import {
  categoryOf,
  downloadLabel,
  mediaOf,
  NO_CHOICES,
  sentCategory,
  suggestedNameOf,
  TAKE_FIELDS,
  toggleSubtitle,
} from "../../../ui/takeModel.ts";
import { FOCUS, HINT } from "../../../ui/tokens.ts";
import { silentNotice, torrentForm } from "../../../ui/TorrentForm.ts";
import {
  applyPick,
  NO_PICKS,
  Pick,
  Picks,
  sentFiles,
  sentTorrentCategory,
  takenFiles,
  torrentCategory,
  torrentLabel,
} from "../../../ui/torrentModel.ts";
import {
  type CookieJar,
  ExtensionPage,
  type HostAccess,
  PendingDownloads,
  type SettingsStore,
} from "../../shared/Browser.ts";
import { OpenDashboard, OpenSettings } from "../../shared/commands.ts";
import { formatBytes, formatDay } from "../../shared/format.ts";
import { loading } from "../../shared/parts.ts";
import { type PendingDownload, PendingKind, SubtitleFile } from "../../shared/Settings.ts";
import { pairedName, subtitleLabel, videoEnding } from "../../shared/streams.ts";
import { siteName, suggestFileName } from "../../shared/url.ts";
import { FindSame, type Same } from "../queries/FindSame.ts";
import { GetDiskSpace } from "../queries/GetDiskSpace.ts";
import { ListCategories } from "../queries/ListCategories.ts";
import { Lookup, LookupPage, pageCookies } from "../queries/LookupPage.ts";
import { buildJob, buildSubtitleJob, subtitlePending } from "../services/buildJob.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Facts the page step reacts to. */
export const ConfirmPageMessage = UiSchema.TaggedEnum({
  ChoseKind: { kind: Media.fields.kind },
  ChoseHeight: { height: Schema.NullOr(Schema.Finite) },
  /** The list of subtitles opened or closed. */
  ToggledPicking: { open: Schema.Boolean },
  ToggledSubtitle: { lang: Schema.String, auto: Schema.Boolean },
  UpdatedFileName: { value: Schema.String },
  ChoseCategory: { category: Schema.String },
  LeftField: {},
  ToggledSubtitleFile: { url: Schema.String },
  /** The lookup failed, and the link is to be downloaded as it is. */
  ClickedAsFile: {},
  ClickedRetry: {},
  SubmittedForm: {
    engine: AddressEngine,
    fileName: Schema.String,
    category: Schema.NullOr(Schema.String),
    media: Schema.NullOr(Media),
    subtitleFiles: Schema.Array(SubtitleFile),
  },
  /** Something was done to the list of the torrent's files. */
  PickedFiles: { pick: Pick },
  SubmittedTorrent: {},
  /** The magnet link is sent without waiting for its list of files. */
  ClickedTakeAll: {},
  ClickedOpenSettings: {},
  /** The same link is being downloaded already. */
  FoundRunning: { jobId: Schema.String },
  /** Show the download of the same link that ended before. */
  ClickedShowSame: { jobId: Schema.String },
  ClickedGiveBack: {},
  /** Chrome has it, and the window is closing. */
  SucceededGiveBack: {},
  FailedGiveBack: { reason: Schema.String },
  SucceededAddPage: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
  FailedAddPage: { reason: Schema.String },
});

/** Decoded form of {@link ConfirmPageMessage}. */
type Message = typeof ConfirmPageMessage.Type;

/** What the page step tells its parent. */
export const ConfirmPageEvents = UiSchema.TaggedEnum({
  /** `notice` says which subtitle files could not be added beside it. */
  Added: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
  /** The same link is being downloaded already: the window is to follow that one. */
  FoundRunning: { jobId: Schema.String },
});

/** A subtitle file as listed, such as `en.vtt`. */
const fileLabel = ({ url, format }: SubtitleFile): string => `${subtitleLabel(url)}.${format}`;

/** What a window says that was reloaded between sending the video and its subtitle files. */
const INTERRUPTED =
  "This window was reloaded while its subtitle files were being added. Check the dashboard for them.";

/** Looks the address up again: after a failure, such as a busy server or settings just saved. */
export class RetryLookup extends Command.Service<RetryLookup>()("extension/RetryLookup", {
  invalidates: () => [LookupPage],
}) {
  /** Nothing to run: the invalidation is the work. */
  static readonly layer = this.toLayer(() => Effect.void);
}

/**
 * Sends a confirmed download. Cookies are read here, at the last moment: they never enter a Model, message or storage.
 */
export class AddPage extends Command.Service<AddPage>()("extension/AddPage", {
  args: {
    pendingId: Schema.String,
    fileName: Schema.String,
    /** `null` leaves it to the server. */
    category: Schema.NullOr(Schema.String),
    engine: AddressEngine,
    media: Schema.NullOr(Media),
    /** Addresses of separate subtitle files to save beside the video. */
    subtitleFiles: Schema.Array(SubtitleFile),
  },
  success: ConfirmPageMessage,
}) {
  /** Runs over the browser and the server. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      const page = yield* ExtensionPage;
      const api = yield* JobsApi;
      const context = yield* Effect.context<SettingsStore | HostAccess | CookieJar>();
      const cookiesFor = (pending: PendingDownload) =>
        pageCookies(pending).pipe(Effect.provideContext(context));
      return ({ pendingId, fileName, category, engine, media, subtitleFiles }) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(pendingId);
          if (Option.isNone(pending)) {
            return ConfirmPageMessage.FailedAddPage({ reason: "This download was already sent" });
          }
          const cookies = yield* cookiesFor(pending.value);
          const job = yield* api.create(
            buildJob(
              pending.value,
              { fileName, category },
              { engine, media },
              cookies,
              page.userAgent,
            ),
          );
          yield* page.showsJob(job.id, subtitleFiles.length === 0 ? null : INTERRUPTED);
          // The server has the job now, so a leftover entry only wastes space.
          yield* Effect.ignore(downloads.remove(pendingId));
          // After the video, for the category the server gave it. The video is
          // on its way whatever happens to them, so one refused is only told.
          const refused: Array<string> = [];
          for (const file of subtitleFiles) {
            yield* cookiesFor(subtitlePending(pending.value, file)).pipe(
              Effect.flatMap((own) =>
                api.create(
                  buildSubtitleJob(
                    pending.value,
                    file,
                    { fileName, category: job.category },
                    own,
                    page.userAgent,
                  ),
                ),
              ),
              Effect.catch(({ reason }) =>
                Effect.sync(() => void refused.push(`${fileLabel(file)} (${reason})`)),
              ),
            );
          }
          const notice =
            refused.length === 0 ? null : `Subtitle files not added: ${refused.join(", ")}`;
          if (subtitleFiles.length > 0) yield* page.showsJob(job.id, notice);
          return ConfirmPageMessage.SucceededAddPage({ jobId: job.id, notice });
        }).pipe(
          Effect.catch(({ reason }) =>
            Effect.succeed(ConfirmPageMessage.FailedAddPage({ reason })),
          ),
        );
    }),
  );
}

/** Sends a torrent: its file with the files to take, or a magnet link for all it holds. */
export class AddTorrent extends Command.Service<AddTorrent>()("extension/AddTorrent", {
  args: {
    pendingId: Schema.String,
    source: Schema.Union([
      Schema.Struct({ magnet: Schema.String }),
      Schema.Struct({ metainfo: Schema.String }),
    ]),
    /** `null` for all. */
    files: Schema.NullOr(Schema.Array(Schema.Int)),
    /** `null` leaves it to the server. */
    category: Schema.NullOr(Schema.String),
  },
  success: ConfirmPageMessage,
}) {
  /** Runs over the browser and the server. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      const page = yield* ExtensionPage;
      const api = yield* JobsApi;
      return ({ pendingId, ...torrent }) =>
        Effect.gen(function* () {
          const job = yield* api.addTorrent(torrent);
          yield* page.showsJob(job.id, null);
          yield* Effect.ignore(downloads.remove(pendingId));
          return ConfirmPageMessage.SucceededAddPage({ jobId: job.id, notice: null });
        }).pipe(
          Effect.catch(({ reason }) =>
            Effect.succeed(ConfirmPageMessage.FailedAddPage({ reason })),
          ),
        );
    }),
  );
}

/** Lets Chrome download what was taken over from it, and closes the window. */
export class GiveBack extends Command.Service<GiveBack>()("extension/GiveBack", {
  args: { pendingId: Schema.String, url: Schema.String },
  success: ConfirmPageMessage,
}) {
  /** Runs over the browser. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      const page = yield* ExtensionPage;
      return ({ pendingId, url }) =>
        Effect.gen(function* () {
          yield* page.saveInBrowser(url);
          yield* Effect.ignore(downloads.remove(pendingId));
          yield* page.close;
          return ConfirmPageMessage.SucceededGiveBack();
        }).pipe(
          Effect.catch(({ reason }) =>
            Effect.succeed(
              ConfirmPageMessage.FailedGiveBack({ reason: `Chrome did not take it: ${reason}` }),
            ),
          ),
        );
    }),
  );
}

/** The step's Model: only what the user chose; the lookup's answer stays in its query. */
const ConfirmPageModel = Schema.Struct({
  ...TAKE_FIELDS,
  picks: Picks,
  /** The magnet link was sent as it is, which ends the wait for its list of files. */
  tookAll: Schema.Boolean,
  /** `null` until the user types, so the suggestion shows. */
  fileName: Schema.NullOr(Schema.String),
  /** The link is downloaded as a file, though it could not be looked up. */
  asFile: Schema.Boolean,
  /** Subtitle files whose tick was changed; see {@link isTicked}. */
  toggledFiles: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
  /** The form was sent, or refused, and says why: the window follows no other download. */
  sent: Schema.Boolean,
});

type Model = typeof ConfirmPageModel.Type;

/** Whether anything in the form was changed, which must not be lost. */
const isEdited = (model: Model): boolean =>
  model.asFile ||
  model.kind !== null ||
  model.height !== null ||
  model.category !== null ||
  model.fileName !== null ||
  model.subtitles.length > 0 ||
  model.picks.skipped.length > 0 ||
  model.toggledFiles.length > 0;

/** A link as a file nothing is known about, named after its address. */
const unknownFile = (suggestedName: string): Resolved => ({
  engine: "aria2",
  title: "",
  uploader: null,
  durationSeconds: null,
  thumbnail: null,
  heights: [],
  qualities: [],
  hasAudio: false,
  audio: null,
  subtitles: [],
  suggestedName,
  file: null,
});

/** What the step is told by its parent. */
const Props = Schema.Struct({
  pendingId: Schema.String,
  url: Schema.String,
  kind: PendingKind,
  /** A link or a video file may be downloaded as it is when it cannot be looked up; nothing else may. */
  canBeFile: Schema.Boolean,
  /** A torrent file the server has downloaded is opened. */
  opens: Schema.Boolean,
  /** A subtitle file by itself, saved as it is: nothing is looked up. */
  isSubtitle: Schema.Boolean,
  /** What a video file's name ends in, when nothing else says. */
  ending: Schema.String,
  /** The name in the address, for a link that cannot be looked up; a stream's page's title. */
  suggestedName: Schema.String,
  /** What is being looked up, for the wait: the page's title, or the link's name. */
  title: Schema.String,
  /** To be added whatever is in the list already. */
  again: Schema.Boolean,
  /** The separate subtitle files the page loaded with a stream. */
  subtitleFiles: Schema.Array(SubtitleFile),
  /** Taken over from Chrome, which can have it back. */
  caught: Schema.Boolean,
  configured: Schema.Boolean,
  cookieAccess: Schema.Boolean,
});

/**
 * A stream has no name of its own, or a meaningless one such as `master`: its
 * page's title is better. A file keeps its ending, or gets its type's.
 */
const namedAfterPage = (found: Resolved, title: string, ending: string): Resolved => {
  if (title === "") return found;
  if (found.engine === "ytdlp") return { ...found, title, suggestedName: title };
  const extension =
    extensionOf(found.suggestedName) ?? videoEnding(found.file?.contentType, ending);
  return extension === null ? found : { ...found, title, suggestedName: `${title}.${extension}` };
};

/** Whether a file is to be saved: from the start, unless another frame than the video's loaded it. */
const isTicked = ({ url, elsewhere = false }: SubtitleFile, toggled: ReadonlyArray<string>) =>
  toggled.includes(url) === elsewhere;

/** The separate subtitle files to save beside the video. */
const subtitleFilesChoice = (
  h: Html.H<Message>,
  files: ReadonlyArray<SubtitleFile>,
  chosen: ReadonlyArray<SubtitleFile>,
  sending: boolean,
) => {
  const hint = h.id("files-hint");
  return group(h, "subtitle-files", "Subtitle files", hint).children(
    h.p
      .class(`text-xs ${HINT}`)
      .attr("id", hint)
      .children("The page loaded these. Saved beside the video, where players find them."),
    h.div.class("grid gap-y-2").children(
      files.map((file) =>
        choice(h, {
          type: "checkbox",
          group: "subtitle-files",
          value: file.url,
          label: h.span.class("break-all").attr("title", file.url).children(fileLabel(file)),
          checked: chosen.includes(file),
          disabled: sending,
          onChange: ConfirmPageMessage.ToggledSubtitleFile({ url: file.url }),
        }),
      ),
    ),
  );
};

/** The line above the choices when the same link was downloaded before. */
const sameNotice = (h: Html.H<Message>, { job, at }: Same) => {
  const when = job.finishedAt === null ? "" : ` ${formatDay(job.finishedAt, at)}`;
  const facts = !isFinished(job.state)
    ? "It is not finished yet."
    : job.state === "failed"
      ? `It failed${when}.`
      : `Finished${when}${job.sizeBytes === null ? "" : `, ${formatBytes(job.sizeBytes)}`}.`;
  return Notice(h, "warning", { className: "mt-4" }).children(
    h.div
      .class("flex flex-wrap items-center justify-between gap-x-4 gap-y-2")
      .attr("data-same", "")
      .children(
        h.p.children(h.strong.class("font-semibold").children("Already in your list."), " ", facts),
        h.button
          .class(
            `min-h-8 cursor-pointer rounded-md border border-current px-3 font-medium hover:bg-amber-500/15 pointer-coarse:min-h-11 ${FOCUS}`,
          )
          .attr("type", "button")
          .on("click", ConfirmPageMessage.ClickedShowSame({ jobId: job.id }))
          .children("Show it"),
      ),
  );
};

/** Chrome's way out, for a download that was taken over from it. */
const giveBack = (h: Html.H<Message>, caught: boolean, disabled: boolean) =>
  caught
    ? button(h, {
        kind: "text",
        label: "Let Chrome download it",
        softDisabled: disabled,
        onClick: ConfirmPageMessage.ClickedGiveBack(),
      })
    : null;

/** The form for what was looked up. */
const form = (
  h: Html.H<Message>,
  model: Model,
  props: typeof Props.Type,
  found: Resolved,
  /** `null` when they could not be read: the server picks one then. */
  categories: ReadonlyArray<Category> | null,
  freeBytes: number | null,
  sending: boolean,
  /** Chrome is taking it back, so it must not be sent as well. */
  givingBack: boolean,
  /** The same link was downloaded before. */
  before: boolean,
) => {
  const resolved =
    props.kind === "stream" && !props.isSubtitle
      ? namedAfterPage(found, props.suggestedName, props.ending)
      : found;
  const media = mediaOf(model, resolved, props.url);
  // Only sound taken out of a video has no use for them.
  const files = resolved.engine === "aria2" || media.kind === "video" ? props.subtitleFiles : [];
  const chosenFiles = files.filter((file) => isTicked(file, model.toggledFiles));
  const fileName = model.fileName ?? suggestedNameOf(resolved);
  // A subtitle goes where its video would, so a player finds it there.
  const clues = { resolved, media, fileName: props.isSubtitle ? "video.mp4" : fileName };
  return h.form
    .class("mt-4 flex flex-1 flex-col gap-4")
    .on(
      "submit",
      ConfirmPageMessage.SubmittedForm({
        engine: resolved.engine,
        // Left empty, the video would be named later, and its subtitle files could not follow.
        fileName:
          chosenFiles.length > 0
            ? pairedName(fileName.trim() === "" ? suggestedNameOf(resolved) : fileName)
            : fileName,
        // Without the list nothing could be chosen, and the server would not know a subtitle's.
        category:
          categories === null && props.isSubtitle
            ? "video"
            : sentCategory(model, categories, clues),
        media: resolved.engine === "ytdlp" ? media : null,
        subtitleFiles: chosenFiles,
      }),
    )
    .children(
      // A page's own title and site say it better.
      resolved.engine === "ytdlp"
        ? null
        : h.p
            .class("truncate font-mono text-xs text-slate-600 dark:text-slate-400")
            .attr("title", props.url)
            .children(props.url),
      h.div.class("@container").children(
        takeForm(h, {
          resolved,
          url: props.url,
          media,
          fileName: {
            value: fileName,
            onInput: (value) => ConfirmPageMessage.UpdatedFileName({ value }),
            onBlur: ConfirmPageMessage.LeftField(),
          },
          category:
            categories === null
              ? null
              : {
                  categories,
                  chosen: categoryOf(model, categories, clues),
                  onChoose: (category) => ConfirmPageMessage.ChoseCategory({ category }),
                },
          freeBytes,
          disabled: sending,
          onKind: (kind) => ConfirmPageMessage.ChoseKind({ kind }),
          onHeight: (height) => ConfirmPageMessage.ChoseHeight({ height }),
          onSubtitle: (subtitle) => ConfirmPageMessage.ToggledSubtitle(subtitle),
          picking: model.picking,
          onPicking: (open) => ConfirmPageMessage.ToggledPicking({ open }),
        }),
      ),
      props.kind === "page" && WEB_PAGE.test(resolved.file?.contentType ?? "")
        ? h.p
            .class(HINT)
            .children(
              "If it plays a video, turn on Find streams in the settings, play the video, and pick it in Hoard's popup.",
            )
        : null,
      files.length === 0 ? null : subtitleFilesChoice(h, files, chosenFiles, sending),
      props.cookieAccess
        ? null
        : Notice(h, "warning").children(
            "Hoard may not read this site's cookies, so a download behind a login may fail. Allow it in the settings.",
          ),
      model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
      // In sight while the choices scroll.
      h.div.class(FORM_FOOT).children(
        button(h, {
          kind: "icon-text",
          tone: "primary",
          type: "submit",
          label: before ? "Download again" : downloadLabel(media, resolved),
          busyLabel: "Sending…",
          icon: "download",
          busy: sending,
          disabled: givingBack,
          className: "flex-1",
        }),
        giveBack(h, props.caught, sending || givingBack),
        button(h, {
          kind: "icon",
          label: "Settings",
          icon: "settings",
          onClick: ConfirmPageMessage.ClickedOpenSettings(),
        }),
      ),
    );
};

/** The torrent the lookup found, or `null`. */
const offerOf = (lookup: AsyncResult.AsyncResult<Lookup, unknown>): TorrentOffer | null =>
  Option.getOrNull(
    Option.flatMap(AsyncResult.value(lookup), (found) =>
      found._tag === "FoundTorrent" ? Option.some(found.offer) : Option.none(),
    ),
  );

/** The buttons of a form, in sight while the choices scroll. */
const FORM_FOOT =
  "sticky bottom-0 z-10 -mx-5 mt-auto -mb-5 flex flex-wrap gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 dark:border-slate-800 dark:bg-slate-950";

/** The form for a torrent: its files to choose from, and the category. */
const torrentStep = (
  h: Html.H<Message>,
  model: Model,
  props: typeof Props.Type,
  { info }: TorrentOffer,
  /** `null` when they could not be read: the server picks one then. */
  categories: ReadonlyArray<Category> | null,
  freeBytes: number | null,
  sending: boolean,
  givingBack: boolean,
) =>
  h.form
    .class("mt-4 flex flex-1 flex-col gap-4")
    .on("submit", ConfirmPageMessage.SubmittedTorrent())
    .children(
      h.div.class("@container").children(
        torrentForm(h, {
          info,
          picks: model.picks,
          category:
            categories === null
              ? null
              : {
                  categories,
                  chosen: torrentCategory(model.category, categories, info, model.picks),
                  onChoose: (category) => ConfirmPageMessage.ChoseCategory({ category }),
                },
          freeBytes,
          // Only the dashboard may read the server's settings.
          sortsIntoFolders: null,
          disabled: sending,
          onPick: (pick) => ConfirmPageMessage.PickedFiles({ pick }),
        }),
      ),
      model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
      h.div.class(FORM_FOOT).children(
        button(h, {
          kind: "icon-text",
          tone: "primary",
          type: "submit",
          label: torrentLabel(info, model.picks),
          busyLabel: "Sending…",
          icon: "download",
          busy: sending,
          disabled: givingBack || takenFiles(info, model.picks).length === 0,
          className: "flex-1",
        }),
        giveBack(h, props.caught, sending || givingBack),
        button(h, {
          kind: "icon",
          label: "Settings",
          icon: "settings",
          onClick: ConfirmPageMessage.ClickedOpenSettings(),
        }),
      ),
    );

/** The page step, without its Layers, for tests. */
export const ConfirmPageNoDeps = Html.component({
  name: "ConfirmPage",
  props: Props,
  model: ConfirmPageModel,
  message: ConfirmPageMessage,
  events: ConfirmPageEvents,
  queries: {
    lookup: {
      query: LookupPage,
      // A link taken as a file needs no answer: one waiting in line stops asking.
      args: ({ props, model }) =>
        props.isSubtitle || model.asFile || model.tookAll ? undefined : { id: props.pendingId },
      // Only what a link to a torrent file holds tells that it is under way.
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value._tag === "Running"
          ? ConfirmPageMessage.FoundRunning({ jobId: result.value.jobId })
          : undefined,
    },
    same: {
      query: FindSame,
      args: ({ props }) => ({ id: props.pendingId }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) &&
        result.value !== null &&
        !isFinished(result.value.job.state)
          ? ConfirmPageMessage.FoundRunning({ jobId: result.value.job.id })
          : undefined,
    },
    categories: { query: ListCategories, args: () => ({}) },
    disk: { query: GetDiskSpace, args: () => ({}) },
  },
}).make({
  init: () => ({
    ...NO_CHOICES,
    picks: NO_PICKS,
    tookAll: false,
    fileName: null,
    asFile: false,
    toggledFiles: [],
    error: null,
    sent: false,
  }),
  update: {
    ChoseKind: ($, { kind }) => $.evolve({ kind: () => kind }),
    ChoseHeight: ($, { height }) => $.evolve({ height: () => height }),
    ToggledPicking: ($, { open }) => $.evolve({ picking: open }),
    ToggledSubtitle: ($, { lang, auto }) =>
      $.evolve({ subtitles: (chosen) => toggleSubtitle(chosen, { lang, auto }) }),
    UpdatedFileName: ($, { value }) => $.evolve({ fileName: () => value }),
    ChoseCategory: ($, { category }) => $.evolve({ category: () => category }),
    LeftField: ($) => $.model,
    ToggledSubtitleFile: ($, { url }) =>
      $.evolve({
        toggledFiles: (toggled) =>
          toggled.includes(url) ? toggled.filter((one) => one !== url) : [...toggled, url],
      }),
    ClickedAsFile: ($) => $.evolve({ asFile: true }),
    ClickedRetry: ($) => $.evolve({ tookAll: false, error: () => null }).run(RetryLookup.make()),
    SubmittedForm: ($, { engine, fileName, category, media, subtitleFiles }) =>
      $.evolve({ error: () => null, sent: true }).run(
        AddPage.make({
          pendingId: $.props.pendingId,
          fileName,
          category,
          engine,
          media,
          subtitleFiles,
        }),
      ),
    PickedFiles: ($, { pick }) => {
      const offer = offerOf($.queries.lookup);
      return offer === null
        ? $.model
        : $.evolve({ picks: (picks) => applyPick(picks, offer.info, pick) });
    },
    SubmittedTorrent: ($) => {
      const offer = offerOf($.queries.lookup);
      const { picks, category } = $.model;
      if (offer === null || takenFiles(offer.info, picks).length === 0) return $.model;
      return $.evolve({ error: () => null, sent: true }).run(
        AddTorrent.make({
          pendingId: $.props.pendingId,
          source: { metainfo: offer.metainfo },
          files: sentFiles(offer.info, picks),
          category: sentTorrentCategory(
            category,
            Option.getOrNull(AsyncResult.value($.queries.categories)),
            offer.info,
            picks,
          ),
        }),
      );
    },
    ClickedTakeAll: ($) =>
      $.evolve({ error: () => null, sent: true, tookAll: true }).run(
        AddTorrent.make({
          pendingId: $.props.pendingId,
          source: { magnet: $.props.url },
          files: null,
          category: null,
        }),
      ),
    ClickedGiveBack: ($) =>
      $.evolve({ error: () => null }).run(
        GiveBack.make({ pendingId: $.props.pendingId, url: $.props.url }),
      ),
    SucceededGiveBack: ($) => $.model,
    FailedGiveBack: ($, { reason }) => $.evolve({ error: () => reason }),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    // One taken over from Chrome is not left for another: it may still go back.
    // Nor is a form with choices made in it: a notice says so there.
    FoundRunning: ($, { jobId }) =>
      $.props.again || $.props.caught || $.model.sent || isEdited($.model)
        ? $.model
        : $.emit(ConfirmPageEvents.FoundRunning({ jobId })),
    ClickedShowSame: ($, { jobId }) => $.run(OpenDashboard.make({ download: jobId })),
    SucceededAddPage: ($, { jobId, notice }) => $.emit(ConfirmPageEvents.Added({ jobId, notice })),
    FailedAddPage: ($, { reason }) => $.evolve({ error: () => reason }),
  },
  view: (h, model) => {
    const { props } = h;
    const sending = h.isRunning(AddPage) || h.isRunning(AddTorrent);
    const givingBack = h.isRunning(GiveBack);
    const categories = Option.getOrNull(AsyncResult.value(h.queries.categories));
    const freeBytes = Option.getOrNull(AsyncResult.value(h.queries.disk))?.freeBytes ?? null;
    const same = Option.getOrNull(AsyncResult.value(h.queries.same));
    // One still under way is told of for as long as the form is open: the
    // window did not leave for it. Only "Download again" asked for this form.
    const before =
      same !== null && (isFinished(same.job.state) || props.caught || !props.again) ? same : null;
    /** For a link that needs no lookup to be saved. */
    const asFile = props.canBeFile
      ? button(h, {
          kind: "text",
          key: "as-file",
          label: "Download as a file",
          onClick: ConfirmPageMessage.ClickedAsFile(),
        })
      : null;
    const magnet = isMagnet(props.url);
    /** For a magnet link, whose list of files need not be waited for. */
    const takeAll = (label: string) =>
      button(h, {
        kind: "icon-text",
        key: "take-all",
        label,
        busyLabel: "Sending…",
        icon: "download",
        busy: sending,
        onClick: ConfirmPageMessage.ClickedTakeAll(),
      });
    const wait = (inLine: boolean) =>
      h.div
        .key(inLine ? "in-line" : "asking")
        .class("flex flex-1 flex-col")
        .children(
          loading(
            h,
            inLine
              ? {
                  title: "Waiting for its turn",
                  about: props.title,
                  note: "Other pages are being looked up first",
                  inLine,
                }
              : magnet
                ? {
                    title: "Getting the list of files",
                    about: props.title,
                    note: "Hoard asks the people who share this torrent, which can take up to a minute",
                  }
                : props.opens
                  ? { title: "Opening the torrent", about: props.title, note: "Only a moment" }
                  : {
                      title: `Looking up ${siteName(props.url)}`,
                      about: props.title,
                      note: "This can take up to a minute",
                    },
          ),
          magnet
            ? h.div.class("mb-3 flex justify-center").children(takeAll("Take every file now"))
            : null,
          // A server too busy to look it up can still take it.
          inLine && asFile !== null
            ? h.div.class("mb-3 flex justify-center").children(asFile)
            : null,
          // Chrome can have it back without waiting for the answer.
          props.caught
            ? h.div
                .class("flex flex-col items-center gap-3")
                .children(
                  model.error === null
                    ? null
                    : Notice(h, "danger", { announce: true }).children(model.error),
                  giveBack(h, true, givingBack),
                )
            : null,
        );
    const failed = (reason: string, jobId?: string) =>
      h.div.class("mt-5 space-y-3").children(
        Notice(h, "danger", { announce: true }).children(reason),
        model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
        h.div.class("flex flex-wrap gap-2").children(
          button(h, {
            kind: "icon-text",
            label: "Try again",
            busyLabel: "Trying…",
            icon: "retry",
            busy: h.isRunning(RetryLookup),
            onClick: ConfirmPageMessage.ClickedRetry(),
          }),
          jobId === undefined
            ? asFile
            : button(h, {
                kind: "text",
                label: "Show it",
                onClick: ConfirmPageMessage.ClickedShowSame({ jobId }),
              }),
          giveBack(h, props.caught, givingBack),
          button(h, {
            kind: "text",
            label: "Settings",
            onClick: ConfirmPageMessage.ClickedOpenSettings(),
          }),
        ),
      );
    /** Nobody sent the list of files, or the link was sent without it and refused. */
    const unlisted = (notice: View.Input<Message, never>) =>
      h.div.class("mt-5 space-y-3").children(
        notice,
        model.error === null ? null : Notice(h, "danger", { announce: true }).children(model.error),
        h.div.class("flex flex-wrap gap-2").children(
          takeAll("Take every file"),
          button(h, {
            kind: "icon-text",
            label: "Ask again",
            busyLabel: "Asking…",
            icon: "retry",
            busy: h.isRunning(RetryLookup),
            disabled: sending,
            onClick: ConfirmPageMessage.ClickedRetry(),
          }),
        ),
      );
    return h.div.class("flex flex-1 flex-col").children(
      props.configured
        ? null
        : Notice(h, "warning", { className: "mt-5" }).children(
            "Set the server address and API key in the settings first.",
          ),
      before === null ? null : sameNotice(h, before),
      props.isSubtitle || model.asFile
        ? form(
            h,
            model,
            props,
            // A video needs a name with an ending: its page's title follows, and its subtitles.
            unknownFile(
              props.kind === "stream" && !props.isSubtitle
                ? suggestFileName(props.url) || `video.${props.ending}`
                : props.suggestedName,
            ),
            categories,
            freeBytes,
            sending,
            givingBack,
            before !== null,
          )
        : model.tookAll
          ? unlisted(null)
          : AsyncResult.match(h.queries.lookup, {
              onInitial: () => wait(false),
              onFailure: () =>
                failed(props.opens ? "Can't open the torrent." : "Can't look the address up."),
              onSuccess: ({ value }) =>
                Lookup.match(value, {
                  Asking: () => wait(false),
                  InLine: () => wait(true),
                  Failed: ({ reason }) => failed(reason),
                  Running: ({ jobId, reason }) => failed(reason, jobId),
                  Silent: () => unlisted(liveRegion(h, "status").children(silentNotice(h))),
                  FoundTorrent: ({ offer }) =>
                    torrentStep(h, model, props, offer, categories, freeBytes, sending, givingBack),
                  Found: ({ resolved }) =>
                    form(
                      h,
                      model,
                      props,
                      resolved,
                      categories,
                      freeBytes,
                      sending,
                      givingBack,
                      before !== null,
                    ),
                }),
            }),
    );
  },
});

/** The page step. Entry modules provide the platform. */
export const ConfirmPage = ConfirmPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      LookupPage.layer,
      FindSame.layer,
      OpenDashboard.layer,
      ListCategories.layer,
      GetDiskSpace.layer,
      RetryLookup.layer,
      AddPage.layer,
      AddTorrent.layer,
      GiveBack.layer,
      OpenSettings.layer,
    ).pipe(Layer.provide(JobsApi.layer)),
  ),
);
