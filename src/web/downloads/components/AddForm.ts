/**
 * The add dialog, in two steps. Step 1 asks only for the address; Continue
 * looks it up on the server. Step 2 shows what it is: a page with media
 * (Download video) with what to take from it, or a file (Download file) with
 * its size and whether it resumes, then the name and the category. Back returns to
 * step 1 with the address as typed. A magnet link, or a `.torrent` file that is
 * chosen, dropped or named by the address, leads to the torrent's files
 * instead (Download torrent). A child of the downloads page that owns
 * its form: what was typed, the requests in flight and the refusals. The page
 * opens it and hears when it closes or adds.
 */
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Base64 } from "effect/encoding";
import { Command, Component, Subscription, type Validation } from "effect/ui";
import { Html, HtmlFiles } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { Category } from "../../../domain/Category.ts";
import { AddressEngine, Media } from "../../../domain/Job.ts";
import {
  isMagnet,
  isTorrentFile,
  TORRENT_LIMITS,
  SILENT_STATUS,
  TorrentOffer,
} from "../../../domain/Torrent.ts";
import { dialogActions, dialogTitle, modalDialog } from "../../../ui/Dialog.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { takeForm } from "../../../ui/TakeForm.ts";
import {
  categoryOf,
  downloadLabel,
  mediaOf,
  NO_CHOICES,
  sentCategory,
  suggestedNameOf,
  toggleSubtitle,
} from "../../../ui/takeModel.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { magnetWait, silentNotice, torrentForm } from "../../../ui/TorrentForm.ts";
import {
  applyPick,
  NO_PICKS,
  sentFiles,
  sentTorrentCategory,
  takenFiles,
  torrentCategory,
  torrentLabel,
} from "../../../ui/torrentModel.ts";
import { GetDiskSpace } from "../queries/GetDiskSpace.ts";
import { ListJobs } from "../queries/ListJobs.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { AddFormEvents, AddFormMessage, AddModel, AddNotice, AddValidation } from "./addModel.ts";

export { AddFormEvents, AddFormMessage, AddModel, AddNotice, AddValidation } from "./addModel.ts";

/** Adds a download. The list refetches after it. */
export class AddJob extends Command.Service<AddJob>()("downloads/AddJob", {
  args: {
    url: Schema.String,
    fileName: Schema.String,
    /** `null` leaves it to the server. */
    category: Schema.NullOr(Schema.String),
    engine: AddressEngine,
    media: Schema.NullOr(Media),
  },
  success: AddFormMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return (input) =>
        api.create(input).pipe(
          Effect.match({
            onSuccess: (job) => AddFormMessage.SucceededAddJob({ job }),
            onFailure: ({ status, reason }) => AddFormMessage.FailedAddJob({ status, reason }),
          }),
        );
    }),
  );
}

/** Adds a torrent: its file with the files to take, or a magnet link for all it holds. */
export class AddTorrent extends Command.Service<AddTorrent>()("downloads/AddTorrent", {
  args: {
    source: Schema.Union([
      Schema.Struct({ magnet: Schema.String }),
      Schema.Struct({ metainfo: Schema.String }),
    ]),
    /** `null` for all. */
    files: Schema.NullOr(Schema.Array(Schema.Int)),
    /** `null` leaves it to the server. */
    category: Schema.NullOr(Schema.String),
  },
  success: AddFormMessage,
  invalidates: () => [ListJobs],
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return (torrent) =>
        api.addTorrent(torrent).pipe(
          Effect.match({
            onSuccess: (job) => AddFormMessage.SucceededAddJob({ job }),
            onFailure: ({ status, reason }) => AddFormMessage.FailedAddJob({ status, reason }),
          }),
        );
    }),
  );
}

/** Reads a `.torrent` file from this computer, and asks the server what it holds. */
export class ReadTorrentFile extends Command.Service<ReadTorrentFile>()(
  "downloads/ReadTorrentFile",
  { args: { file: Schema.instanceOf(File) }, success: AddFormMessage },
) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ file }) =>
        file.size > TORRENT_LIMITS.metainfoBytes
          ? Effect.succeed(
              AddFormMessage.FailedLookup({
                status: 0,
                reason: `${file.name} is too large for a torrent file.`,
              }),
            )
          : HtmlFiles.readAsBytes(file).pipe(
              Effect.mapError(() => ({ status: 0, reason: `Can't read ${file.name}.` })),
              Effect.flatMap((bytes) => api.inspectTorrent({ metainfo: Base64.encode(bytes) })),
              Effect.match({
                onSuccess: (offer) => AddFormMessage.FoundTorrent({ source: file.name, offer }),
                onFailure: ({ status, reason }) => AddFormMessage.FailedLookup({ status, reason }),
              }),
            );
    }),
  );
}

/** Failures that end a lookup, where any other leaves the torrent file a plain one. */
const ENDS_LOOKUP: ReadonlySet<number> = new Set([0, 401, 409]);

/**
 * Looks the address up on the server: what it is, and what can be taken from
 * it. For a magnet link that is asking other people for its list of files.
 */
export class LookUpAddress extends Command.Service<LookUpAddress>()("downloads/LookUpAddress", {
  args: { url: Schema.String },
  success: AddFormMessage,
}) {
  /** Runs through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      const inspect = (source: string, torrent: Parameters<typeof api.inspectTorrent>[0]) =>
        Effect.map(api.inspectTorrent(torrent), (offer) =>
          AddFormMessage.FoundTorrent({ source, offer }),
        );
      const look = (url: string) =>
        Effect.gen(function* () {
          if (isMagnet(url)) return yield* inspect(url, { magnet: url });
          const resolved = yield* api.resolve(url);
          const { engine, suggestedName, file } = resolved;
          if (engine !== "aria2" || !isTorrentFile(suggestedName, file?.contentType)) {
            return AddFormMessage.SucceededLookup({ url, resolved });
          }
          return yield* inspect(url, { link: { url, cookies: [] } }).pipe(
            Effect.catchIf(
              ({ status }) => !ENDS_LOOKUP.has(status),
              ({ reason }) =>
                Effect.succeed(
                  AddFormMessage.SucceededLookup({
                    url,
                    resolved,
                    note: `Hoard can't use this torrent: ${reason} You can still save the file itself.`,
                  }),
                ),
            ),
          );
        });
      return ({ url }) =>
        look(url).pipe(
          Effect.match({
            onSuccess: (found) => found,
            onFailure: ({ status, reason }) => AddFormMessage.FailedLookup({ status, reason }),
          }),
        );
    }),
  );
}

/** Root of the add form, to focus its first invalid field. */
export const AddFormRef = Html.ref("AddForm", "form");

const blank = AddValidation.init({ url: "", fileName: "" });

/** The dialog's Model before anything is typed. */
const fresh: AddModel = {
  form: blank,
  step: "address",
  looking: false,
  resolved: null,
  torrent: null,
  picks: NO_PICKS,
  asking: false,
  over: false,
  ...NO_CHOICES,
  adding: false,
  notice: AddNotice.Idle(),
};

/**
 * The address field of step 1. Checked on Continue only: a check on leaving it
 * would fault an empty field as Cancel is pressed.
 */
const addressField = (h: Html.H<AddFormMessage>, model: AddModel) => {
  const { fields } = AddValidation.validate(model.form);
  return field(h, {
    name: "url",
    label: "Address or magnet link",
    hint: "A page of a video site, a file, or a torrent's magnet link. Hoard looks it up first, then shows what it found.",
    hintClass: `text-xs ${HINT}`,
    error: firstError(fields.url),
    className: "min-w-0 space-y-1.5",
    control: (wiring) =>
      h.input
        .class(INPUT)
        .attrs({
          ...wiring,
          name: "url",
          // Not `url`: some keyboards and browsers know no `magnet:`.
          type: "text",
          required: "",
          inputmode: "url",
          autocomplete: "off",
          spellcheck: "false",
          autocapitalize: "none",
          autocorrect: "off",
          enterkeyhint: "go",
          autofocus: "",
          placeholder: "https://…  or  magnet:?…",
          "aria-busy": model.looking ? "true" : undefined,
        })
        .value(fields.url.value)
        .on("input", ({ value }) => AddFormMessage.ChangedField({ name: "url", value })),
  });
};

/** Where a `.torrent` file is chosen or dropped. */
const fileDrop = (h: Html.H<AddFormMessage>, model: AddModel) =>
  h.label
    .class("torrent-drop")
    .attrs({ "data-over": model.over ? "" : undefined })
    .children(
      h.span
        .class(
          "grid size-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
        )
        .children(icon(h, "upload")),
      h.span
        .class("min-w-0")
        .children(
          h.span.class("block text-sm font-medium").children("Choose a .torrent file"),
          h.span
            .class("block text-xs text-slate-600 dark:text-slate-400")
            .children("or drop it anywhere on this window"),
        ),
      h.input
        .class("sr-only")
        .attrs({
          type: "file",
          accept: ".torrent,application/x-bittorrent",
          disabled: model.looking || model.adding ? "" : undefined,
        })
        // Emptied after each choice, so the same file can be chosen again.
        .value("")
        .on("change", ({ files }) => AddFormMessage.ChoseFiles({ files })),
    );

/** The file name, for the shared form. */
const nameField = <A extends string>(state: Validation.Field<A>) => ({
  value: state.value,
  error: firstError(state),
  onInput: (value: string) => AddFormMessage.ChangedField({ name: "fileName", value }),
  onBlur: AddFormMessage.LeftField({ name: "fileName" }),
});

/** What to say of a refusal. */
const refusal = (status: number, reason: string) =>
  status === SILENT_STATUS
    ? AddNotice.Silent()
    : status === 409
      ? AddNotice.Already({ reason })
      : AddNotice.Refused({ reason });

/** The dialog's title on each step. */
const titleOf = (model: AddModel): string =>
  model.torrent !== null
    ? "Download torrent"
    : model.resolved === null
      ? "Add a download"
      : model.resolved.engine === "aria2"
        ? "Download file"
        : "Download video";

/** The dialog, without its Layers, for tests. */
export const AddFormNoDeps = Html.component({
  name: "AddForm",
  props: Schema.Struct({
    open: Schema.Boolean,
    /** What a download can be put in; `null` while not known, which leaves it to the server. */
    categories: Schema.NullOr(Schema.Array(Category)),
    /** Files go to their category's folder; `null` while not known. */
    sortsIntoFolders: Schema.NullOr(Schema.Boolean),
    /** A downloaded torrent file to open with, by its job's id: straight to its list of files. */
    offered: Schema.NullOr(
      Schema.Struct({ id: Schema.String, source: Schema.String, offer: TorrentOffer }),
    ),
  }),
  model: AddModel,
  message: AddFormMessage,
  events: AddFormEvents,
  queries: {
    // Without it the form only does not warn, so its failure is not told.
    disk: { query: GetDiskSpace, args: ({ props }) => (props.open ? {} : undefined) },
  },
  // A saved request in flight would wait for one that is not running after Back.
  restore: (model) => ({
    ...model,
    looking: false,
    asking: false,
    over: false,
    adding: false,
    notice: AddNotice.Idle(),
  }),
}).make({
  init: () => fresh,
  update: {
    // While a lookup or an add runs, what is typed is put back: the request is for the old values.
    ChangedField: ($, { name, value }) =>
      $.model.looking || $.model.adding
        ? $.model
        : $.evolve({ form: AddValidation.change(name, value), notice: () => AddNotice.Idle() }),
    LeftField: ($, { name }) => $.evolve({ form: AddValidation.blur(name) }),
    // While other people are asked, closing only stops that: the link may be added as it is.
    // Closing keeps what was typed, unless it is being sent, but not its errors.
    // The answer goes too: the page may have changed by the next opening, which starts on step 1.
    ClosedDialog: ($) =>
      $.model.asking
        ? $.evolve({ looking: false, asking: false }).run(Command.interrupt(LookUpAddress))
        : $.model.adding || $.model.looking
          ? $.model
          : $.evolve({
              form: ({ values }) => AddValidation.init(values),
              step: "address",
              resolved: () => null,
              torrent: () => null,
              over: false,
              notice: () => AddNotice.Idle(),
            }).emit(AddFormEvents.Closed()),
    SubmittedAddress: ($) => {
      if ($.model.looking || $.model.adding) return $.model;
      const form = AddValidation.submit($.model.form);
      const { url } = AddValidation.validate(form).fields;
      // Only what this step shows counts: a kept name that breaks a rule is for step 2 to say.
      return url._tag === "Invalid"
        ? $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: AddFormRef }))
        : $.evolve({
            form: () => form,
            looking: true,
            asking: isMagnet(url.value.trim()),
            notice: () => AddNotice.Idle(),
          }).run(LookUpAddress.make({ url: url.value.trim() }));
    },
    // The answer fills the name with what the server suggests; what was chosen before goes,
    // as the address may be another one now.
    SucceededLookup: ($, { url, resolved, note }) =>
      $.evolve({
        looking: false,
        notice: () => (note === undefined ? AddNotice.Idle() : AddNotice.Refused({ reason: note })),
        step: "details",
        resolved: () => resolved,
        kind: () => null,
        height: () => null,
        subtitles: () => [],
        category: () => null,
        form: () => AddValidation.init({ url, fileName: suggestedNameOf(resolved) }),
      }),
    FoundTorrent: ($, torrent) =>
      $.evolve({
        looking: false,
        asking: false,
        step: "details",
        torrent: () => torrent,
        picks: () => NO_PICKS,
        category: () => null,
      }),
    OpenedOffer: ($) => {
      const { offered } = $.props;
      return offered === null || $.model.adding
        ? $.model
        : $.evolve({
            looking: false,
            asking: false,
            step: "details",
            resolved: () => null,
            torrent: () => ({ source: offered.source, offer: offered.offer }),
            picks: () => NO_PICKS,
            category: () => null,
            notice: () => AddNotice.Idle(),
          })
            // An answer to what was asked before would take this torrent's place.
            .run(Command.interrupt(LookUpAddress))
            .run(Command.interrupt(ReadTorrentFile));
    },
    // Dropped at another moment, a file is only kept from replacing the page.
    ChoseFiles: ($, { files: [file] }) =>
      file === undefined || $.model.looking || $.model.adding || $.model.step !== "address"
        ? $.evolve({ over: false })
        : $.evolve({ looking: true, over: false, notice: () => AddNotice.Idle() }).run(
            ReadTorrentFile.make({ file }),
          ),
    DraggedIn: ($) => $.evolve({ over: true }),
    DraggedOut: ($) => $.evolve({ over: false }),
    PickedFiles: ($, { pick }) => {
      const { torrent } = $.model;
      return torrent === null
        ? $.model
        : $.evolve({ picks: (picks) => applyPick(picks, torrent.offer.info, pick) });
    },
    ClickedTakeAll: ($) => {
      const url = AddValidation.validate($.model.form).fields.url.value.trim();
      if ($.model.adding || !isMagnet(url)) return $.model;
      return $.evolve({
        looking: false,
        asking: false,
        adding: true,
        notice: () => AddNotice.Idle(),
      })
        .run(Command.interrupt(LookUpAddress))
        .run(AddTorrent.make({ source: { magnet: url }, files: null, category: null }));
    },
    FailedLookup: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ looking: false, asking: false }).emit(AddFormEvents.LostSession())
        : $.evolve({
            looking: false,
            asking: false,
            notice: () => refusal(status, reason),
          }),
    ClickedBack: ($) =>
      $.model.adding
        ? $.model
        : $.evolve({
            step: "address",
            resolved: () => null,
            torrent: () => null,
            notice: () => AddNotice.Idle(),
          }),
    ChoseKind: ($, { kind }) => $.evolve({ kind: () => kind }),
    ChoseHeight: ($, { height }) => $.evolve({ height: () => height }),
    ToggledPicking: ($, { open }) => $.evolve({ picking: open }),
    ToggledSubtitle: ($, { lang, auto }) =>
      $.evolve({
        subtitles: (chosen) => toggleSubtitle(chosen, { lang, auto }),
      }),
    ChoseCategory: ($, { category }) => $.evolve({ category: () => category }),
    SubmittedForm: ($) => {
      const { torrent, picks, category } = $.model;
      if (torrent !== null) {
        const { info, metainfo } = torrent.offer;
        return $.model.adding || takenFiles(info, picks).length === 0
          ? $.model
          : $.evolve({ adding: true, notice: () => AddNotice.Idle() }).run(
              AddTorrent.make({
                source: { metainfo },
                files: sentFiles(info, picks),
                category: sentTorrentCategory(category, $.props.categories, info, picks),
              }),
            );
      }
      const resolved = $.model.resolved;
      if (resolved === null || $.model.adding) return $.model;
      const form = AddValidation.submit($.model.form);
      return Option.match(AddValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: AddFormRef })),
        onSome: ({ url, fileName = "" }) => {
          const media = mediaOf($.model, resolved, url);
          return $.evolve({ form: () => form, adding: true, notice: () => AddNotice.Idle() }).run(
            AddJob.make({
              url,
              fileName,
              category: sentCategory($.model, $.props.categories, { resolved, media, fileName }),
              engine: resolved.engine,
              media: resolved.engine === "ytdlp" ? media : null,
            }),
          );
        },
      });
    },
    SucceededAddJob: ($, { job }) =>
      $.evolve({
        form: () => blank,
        step: "address",
        looking: false,
        resolved: () => null,
        torrent: () => null,
        kind: () => null,
        height: () => null,
        subtitles: () => [],
        category: () => null,
        adding: false,
        notice: () => AddNotice.Idle(),
      }).emit(AddFormEvents.Added({ job })),
    FailedAddJob: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ adding: false }).emit(AddFormEvents.LostSession())
        : $.evolve({ adding: false, notice: () => refusal(status, reason) }),
  },
  subscriptions: ({ props }) =>
    props.open && props.offered !== null
      ? [
          // By its id: the file itself is far too long for a key.
          Subscription.make("offer", props.offered.id, () =>
            Stream.succeed(AddFormMessage.OpenedOffer()),
          ),
        ]
      : [],
  view: (h, model) => {
    const titleId = h.id("add-title");
    const details = model.step === "details";
    const resolved = details ? model.resolved : null;
    const torrent = details ? model.torrent : null;
    const first = resolved === null && torrent === null;
    const { fields } = AddValidation.validate(model.form);
    const url = fields.url.value.trim();
    const { categories } = h.props;
    const freeBytes = Option.getOrNull(AsyncResult.value(h.queries.disk))?.freeBytes ?? null;
    const heading = torrent?.source ?? url;
    const silent = model.notice._tag === "Silent" && isMagnet(url);
    const onCategory = (category: string) => AddFormMessage.ChoseCategory({ category });
    return (
      modalDialog(h, {
        titleId,
        // Drawn in the header below, so it stays in sight while the body scrolls.
        title: null,
        open: h.props.open,
        onClose: AddFormMessage.ClosedDialog(),
        className: first ? "add-dialog" : "add-dialog add-dialog-wide",
      })
        // On every step: dropped where nothing takes it, a file would replace the page.
        .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
        .on("drop", ({ files }) => AddFormMessage.ChoseFiles({ files }))
        .on("dragenter", AddFormMessage.DraggedIn())
        .on("dragleave", AddFormMessage.DraggedOut())
        .children(
          h.div
            .class("add-head")
            .children(
              dialogTitle(
                h,
                titleId,
                titleOf({ ...model, resolved, torrent }),
                AddFormMessage.ClosedDialog(),
              ),
              first
                ? null
                : h.p
                    .class("mt-1 truncate font-mono text-xs text-slate-600 dark:text-slate-400")
                    .attrs({ title: heading, "data-address": "" })
                    .children(heading),
            ),
          h.form
            .ref(AddFormRef)
            .class("add-form")
            .attrs({ novalidate: "", "aria-labelledby": titleId })
            .on(
              "submit",
              first ? AddFormMessage.SubmittedAddress() : AddFormMessage.SubmittedForm(),
            )
            .children(
              h.div.class("add-body @container space-y-4").children(
                first ? addressField(h, model) : null,
                first && !model.asking && !silent ? fileDrop(h, model) : null,
                torrent === null
                  ? null
                  : torrentForm(h, {
                      info: torrent.offer.info,
                      picks: model.picks,
                      category:
                        categories === null
                          ? null
                          : {
                              categories,
                              chosen: torrentCategory(
                                model.category,
                                categories,
                                torrent.offer.info,
                                model.picks,
                              ),
                              onChoose: onCategory,
                            },
                      freeBytes,
                      sortsIntoFolders: h.props.sortsIntoFolders,
                      disabled: model.adding,
                      onPick: (pick) => AddFormMessage.PickedFiles({ pick }),
                    }),
                resolved === null
                  ? null
                  : takeForm(h, {
                      resolved,
                      url,
                      media: mediaOf(model, resolved, url),
                      fileName: nameField(fields.fileName),
                      category:
                        categories === null
                          ? null
                          : {
                              categories,
                              chosen: categoryOf(model, categories, {
                                resolved,
                                media: mediaOf(model, resolved, url),
                                fileName: fields.fileName.value,
                              }),
                              onChoose: onCategory,
                            },
                      freeBytes,
                      disabled: model.adding,
                      onKind: (kind) => AddFormMessage.ChoseKind({ kind }),
                      onHeight: (height) => AddFormMessage.ChoseHeight({ height }),
                      onSubtitle: (subtitle) => AddFormMessage.ToggledSubtitle(subtitle),
                      picking: model.picking,
                      onPicking: (open) => AddFormMessage.ToggledPicking({ open }),
                    }),
                // Always in the dialog, so screen readers hear what appears in it.
                liveRegion(h, "status").children(
                  model.asking ? magnetWait(h) : null,
                  AddNotice.match(model.notice, {
                    Idle: () => null,
                    Refused: ({ reason }) => Notice(h, "danger").children(reason),
                    Already: ({ reason }) => Notice(h, "warning").children(reason),
                    Silent: () => silentNotice(h),
                  }),
                ),
              ),
              // Each button keeps its own element: one reused as another (Cancel as the next step's
              // submit) would take the click's default action, and submit the form as it closes.
              dialogActions(h, "add-foot").children(
                first
                  ? null
                  : button(h, {
                      kind: "text",
                      key: "back",
                      label: "Back",
                      disabled: model.adding,
                      onClick: AddFormMessage.ClickedBack(),
                      className: "mr-auto",
                    }),
                button(h, {
                  kind: "text",
                  key: "cancel",
                  label: "Cancel",
                  onClick: AddFormMessage.ClosedDialog(),
                }),
                first && (model.asking || silent)
                  ? button(h, {
                      kind: "icon-text",
                      key: "take-all",
                      label: silent ? "Take every file" : "Take every file now",
                      busyLabel: "Adding…",
                      icon: "download",
                      busy: model.adding,
                      onClick: AddFormMessage.ClickedTakeAll(),
                    })
                  : null,
                first
                  ? button(h, {
                      kind: "icon-text",
                      tone: "primary",
                      type: "submit",
                      key: "continue",
                      label: silent ? "Ask again" : "Continue",
                      busyLabel: model.asking
                        ? "Getting files…"
                        : model.adding
                          ? "Adding…"
                          : "Looking it up…",
                      icon: "next",
                      busy: model.looking || (model.adding && !silent),
                      disabled: model.adding,
                    })
                  : button(h, {
                      kind: "icon-text",
                      tone: "primary",
                      type: "submit",
                      key: "download",
                      label:
                        torrent !== null
                          ? torrentLabel(torrent.offer.info, model.picks)
                          : resolved === null
                            ? "Download"
                            : downloadLabel(mediaOf(model, resolved, url), resolved),
                      disabled:
                        torrent !== null &&
                        takenFiles(torrent.offer.info, model.picks).length === 0,
                      busyLabel: "Adding…",
                      icon: "download",
                      busy: model.adding,
                    }),
              ),
            ),
        )
    );
  },
});

/** The add dialog with its Layers. The root provides the Eden client. */
export const AddForm = AddFormNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      AddJob.layer,
      AddTorrent.layer,
      LookUpAddress.layer,
      ReadTorrentFile.layer,
      GetDiskSpace.layer,
    ).pipe(Layer.provide(JobsApi.layer)),
  ),
);
