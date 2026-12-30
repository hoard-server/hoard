/**
 * What a torrent holds and which of its files to take, for the dashboard's
 * Add window and the extension's alike. Wide, the summary and the category
 * sit beside the list; narrow, above it: the caller makes a `@container` of
 * what holds it. {@link fileList} is the list alone.
 */
import type { Html } from "effect/ui/html";

import { type Category, detectCategory } from "../domain/Category.ts";
import { sizeOf, type TorrentInfo } from "../domain/Torrent.ts";
import { CATEGORY_LOOK } from "./categoryLook.ts";
import { button } from "./IconButton.ts";
import { icon, type IconName } from "./icons.ts";
import { shortSize } from "./media.ts";
import { fillTransform } from "./Meter.ts";
import { liveRegion, Notice } from "./Notice.ts";
import { categoryField, chip, spaceNote, type TakeCategory } from "./TakeForm.ts";
import { FOCUS, HINT, INPUT } from "./tokens.ts";
import {
  type FileProgress,
  type FilesProgress,
  type FolderRow,
  nameOf,
  Pick,
  type Picks,
  progressByRow,
  rowsOf,
  takenFiles,
  type Ticked,
} from "./torrentModel.ts";

/** What {@link fileList} draws, and what it says when something is done to it. */
export interface FileListOptions<M> {
  readonly info: TorrentInfo;
  readonly picks: Picks;
  /** For the pictures of the files; `null` while not known. */
  readonly categories: ReadonlyArray<Category> | null;
  readonly disabled: boolean;
  /** The boxes only show the choice; the list can still be searched and folded. */
  readonly locked?: boolean;
  /** Shows how far each file is: in columns, or under its name where it is narrow. */
  readonly progress?: FilesProgress | undefined;
  readonly onPick: (pick: Pick) => M;
}

/** What {@link torrentForm} draws. */
export interface TorrentFormOptions<M> extends Omit<FileListOptions<M>, "categories"> {
  /** `null` leaves the category out: the list of them could not be read. */
  readonly category: TakeCategory<M> | null;
  /** The room on the server's disk; `null` while not known. */
  readonly freeBytes: number | null;
  /** Files go to their category's folder; `null` when that is not known here. */
  readonly sortsIntoFolders: boolean | null;
}

/** `1 file`, `12 files`. */
const count = (files: number): string =>
  `${files.toLocaleString("en")} ${files === 1 ? "file" : "files"}`;

/** A box that may be mixed, which only a property can say. */
const box = <M>(
  h: Html.H<M>,
  options: {
    readonly id?: string;
    readonly name?: string;
    readonly ticked: Ticked;
    readonly locked: boolean | undefined;
    readonly onChange: M;
    readonly className?: string;
  },
) =>
  h.input
    .class(`size-4 shrink-0 accent-emerald-700 dark:accent-emerald-500 ${options.className ?? ""}`)
    .attrs({ type: "checkbox", id: options.id, "aria-label": options.name })
    .checked(options.ticked === "all")
    .prop("indeterminate", options.ticked === "some")
    .disabled(options.locked ?? false)
    .on("change", () => options.onChange);

const SIZE = "text-right text-xs tabular-nums text-slate-600 dark:text-slate-400";

/** A file's picture, by the category its name says. */
const pictureOf = (categories: ReadonlyArray<Category> | null, fileName: string): IconName => {
  if (categories === null) return "file";
  const id = detectCategory(categories, { fileName });
  const category = categories.find((one) => one.id === id);
  return category === undefined ? "file" : CATEGORY_LOOK[category.icon].icon;
};

const STATUS_TONE: Readonly<Record<FileProgress["status"], string>> = {
  Downloaded: "text-emerald-700 dark:text-emerald-400",
  Downloading: "text-slate-900 dark:text-slate-100",
  Waiting: "text-slate-600 dark:text-slate-400",
  Paused: "text-amber-800 dark:text-amber-300",
  Skipped: "text-slate-600 dark:text-slate-400",
  "Not downloaded": "text-red-700 dark:text-red-400",
};

/** How far one row is: its status, a bar with its percentage, and the bytes that have arrived. */
const progressCells = <M>(h: Html.H<M>, one: FileProgress | undefined) => {
  if (one === undefined) return null;
  const { status, percent, doneBytes } = one;
  const skipped = status === "Skipped";
  return h.span.class("file-progress text-xs tabular-nums").children(
    h.span.class(`file-status ${STATUS_TONE[status]}`).children(status),
    h.span
      .class("file-bar")
      // The percentage beside it says the same.
      .attr("aria-hidden", "true")
      .children(
        skipped
          ? null
          : h.span
              .class("meter meter-thin")
              .children(
                h.span.class("meter-fill meter-glide").style({ transform: fillTransform(percent) }),
              ),
      ),
    h.span.class("text-right").children(skipped ? null : `${percent}%`),
    h.span.class("file-arrived text-right").children(skipped ? null : shortSize(doneBytes)),
  );
};

/** A folder: its box, and a button over the rest of the row that folds it. */
const folderRow = <M>(
  h: Html.H<M>,
  { folder, ticked, sizeBytes, folded }: FolderRow,
  { onPick, locked }: FileListOptions<M>,
  progress: FileProgress | undefined,
) =>
  h.div.class("file-folder").children(
    box(h, {
      name: `Everything in ${folder}`,
      ticked,
      locked,
      onChange: onPick(Pick.ToggledFiles({ folder })),
      className: "file-folder-box",
    }),
    h.button
      .class(`file-row w-full cursor-pointer text-left -outline-offset-2! ${FOCUS}`)
      .attrs({
        type: "button",
        "aria-expanded": folded ? "false" : "true",
        "aria-label": [
          folder,
          shortSize(sizeBytes),
          ...(progress === undefined ? [] : [progress.status, `${progress.percent}%`]),
        ].join(", "),
      })
      .on("click", onPick(Pick.FoldedFolder({ folder })))
      .children(
        icon(h, "details", { size: "size-4 file-chevron" }),
        h.span
          .class("text-slate-600 dark:text-slate-400")
          .children(icon(h, "folder", { size: "size-4" })),
        h.span.class("truncate text-sm font-medium").attr("title", folder).children(folder),
        progressCells(h, progress),
        h.span.class(SIZE).children(shortSize(sizeBytes)),
      ),
  );

const fileRow = <M>(
  h: Html.H<M>,
  { file, taken }: FolderRow["files"][number],
  { categories, locked, onPick }: FileListOptions<M>,
  progress: FileProgress | undefined,
) => {
  const id = h.id("file", String(file.index));
  const name = nameOf(file);
  return h.li
    .key(String(file.index))
    .class("file-row")
    .children(
      box(h, {
        id,
        ticked: taken ? "all" : "none",
        locked,
        onChange: onPick(Pick.ToggledFile({ index: file.index })),
      }),
      h.span
        .class("text-slate-600 dark:text-slate-400")
        .children(icon(h, pictureOf(categories, name), { size: "size-4" })),
      h.label
        .class("min-w-0 cursor-pointer truncate text-sm")
        .attrs({ for: id, title: file.path })
        .children(name),
      progressCells(h, progress),
      h.span.class(SIZE).children(shortSize(file.sizeBytes)),
    );
};

/** The files of a torrent, each with a box, in their folders, with a search over them. */
export const fileList = <M>(h: Html.H<M>, options: FileListOptions<M>) => {
  const { info, picks, disabled, locked, onPick } = options;
  const { folders, ticked, hidden } = rowsOf(info, picks);
  const taken = takenFiles(info, picks);
  const progress = options.progress && progressByRow(info, options.progress, picks.find);
  const every = h.id("every-file");
  const searching = picks.find.trim() !== "";
  return h.fieldset
    .class("file-choice min-w-0 disabled:opacity-60")
    .attr("disabled", disabled ? "" : undefined)
    .children(
      h.legend.class("sr-only").children("Files to download"),
      h.div
        .class("overflow-hidden rounded-xl border border-slate-300 dark:border-slate-700")
        .children(
          h.div
            .class(
              "flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/60",
            )
            .children(
              box(h, {
                id: every,
                name: searching ? "All files found" : "All files",
                ticked,
                locked,
                onChange: onPick(Pick.ToggledFiles({ folder: null })),
              }),
              h.label
                .class("text-sm font-medium tabular-nums")
                .attrs({ for: every, "aria-live": "polite", "data-chosen": "" })
                .children(
                  `${taken.length.toLocaleString("en")} of ${count(info.files.length)} · ${shortSize(sizeOf(taken))}`,
                ),
              h.input
                .class(`${INPUT} ml-auto min-h-9! w-44! py-1! text-sm!`)
                .attrs({
                  type: "search",
                  placeholder: "Find a file",
                  "aria-label": "Find a file",
                  autocomplete: "off",
                  spellcheck: "false",
                })
                .value(picks.find)
                .on("input", ({ value }) => onPick(Pick.Searched({ find: value })))
                // Enter would send the form.
                .on(
                  "keydown",
                  ({ key }) =>
                    key === "Enter" ? onPick(Pick.Searched({ find: picks.find })) : undefined,
                  { preventDefault: true },
                ),
            ),
          h.div
            .class("file-list")
            .attr("data-progress", progress === undefined ? undefined : "")
            .children(
              // Each cell says enough by itself, so the heads are for the eyes alone.
              progress === undefined || folders.length === 0
                ? null
                : h.div
                    .key("heads")
                    .class("file-heads text-xs text-slate-600 dark:text-slate-400")
                    .attr("aria-hidden", "true")
                    .children(
                      h.span.children("Name"),
                      h.span.children("Status"),
                      h.span.children("Progress"),
                      h.span.class("text-right").children("Downloaded"),
                      h.span.class("text-right").children("Size"),
                    ),
              folders.length === 0
                ? h.p.class(`p-6 text-center ${HINT}`).children("No file is named like that.")
                : folders.map((row) =>
                    h.div.key(row.folder).children(
                      row.folder === ""
                        ? null
                        : folderRow(h, row, options, progress?.folders.get(row.folder)),
                      row.files.length === 0
                        ? null
                        : h.ul
                            .class(row.folder === "" ? "" : "file-inside")
                            .attr("aria-label", row.folder === "" ? undefined : row.folder)
                            .children(
                              row.files.map((one) =>
                                fileRow(h, one, options, progress?.files.get(one.file.index)),
                              ),
                            ),
                    ),
                  ),
              hidden === 0
                ? null
                : h.p
                    .class(`px-3 py-2 ${HINT}`)
                    .children(`${count(hidden)} more. Find them by name, or fold a folder.`),
            ),
        ),
    );
};

/** Where it is saved; nothing while this page can't know whether that is in a category's folder. */
const savedAs = <M>(h: Html.H<M>, { info, category, sortsIntoFolders }: TorrentFormOptions<M>) => {
  if (sortsIntoFolders === null) return null;
  const chosen = category?.categories.find(({ id }) => id === category.chosen)?.folder;
  if (sortsIntoFolders && chosen === undefined) return null;
  const path = sortsIntoFolders && chosen !== "" ? `${chosen}/${info.name}` : info.name;
  return h.p
    .class("text-xs break-words text-slate-600 dark:text-slate-400")
    .attr("data-saved-as", "")
    .children(
      info.folder ? "Saved as the folder " : "Saved as ",
      h.span.class("font-mono").children(path),
    );
};

/** What the torrent is, its category, and its files to choose from. */
export const torrentForm = <M>(h: Html.H<M>, options: TorrentFormOptions<M>) => {
  const { info, picks, category, disabled } = options;
  const { line, warning } = spaceNote(h, sizeOf(takenFiles(info, picks)), options.freeBytes);
  return h.div
    .class("grid gap-5 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @2xl:gap-6")
    .attr("data-torrent", "")
    .children(
      h.div.class("min-w-0 space-y-5").children(
        h.div
          .class("space-y-2")
          .children(
            h.h2.class("text-base font-semibold break-words").children(info.name),
            h.div
              .class("flex flex-wrap gap-1.5")
              .children(
                chip(h, "Torrent"),
                chip(h, count(info.files.length)),
                chip(h, `${shortSize(sizeOf(info.files))} in all`),
              ),
            line,
          ),
        h.fieldset
          .class("min-w-0 space-y-1.5 disabled:opacity-60")
          .attr("disabled", disabled ? "" : undefined)
          .children(categoryField(h, category), savedAs(h, options)),
        info.files.length > 1
          ? h.p
              .class(HINT)
              .children(
                "You can change later which files are downloaded or skipped: in the dashboard, under Files in the download's details.",
              )
          : null,
        // Always there, so screen readers hear it when the choice no longer fits.
        liveRegion(h, "status").children(warning),
      ),
      fileList(h, { ...options, categories: category?.categories ?? null }),
    );
};

/** The wait for the list of files a magnet link stands for. */
export const magnetWait = <M>(h: Html.H<M>) =>
  h.div
    .class(
      "rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60",
    )
    .attr("data-magnet-wait", "")
    .children(
      h.p.class("text-sm font-medium").children("Getting the list of files…"),
      h.p
        .class(`mt-1 ${HINT}`)
        .children(
          "A magnet link does not hold the list. Hoard asks the people who share this torrent, which can take up to a minute.",
        ),
      h.div.class("meter mt-3").attrs({ "data-indeterminate": "", "aria-hidden": "true" }),
    );

/** What is said when nobody sent the list in time. */
export const silentNotice = <M>(h: Html.H<M>) =>
  Notice(h, "warning").children(
    h.strong.class("block font-medium").children("Nobody has sent the list of files yet."),
    h.span
      .class("mt-1 block")
      .children(
        "You can take every file: Hoard goes on looking in the background, and other downloads go first meanwhile. Once the list arrives, you can choose files in the download's details, in the dashboard.",
      ),
  );

/** What {@link openQuestion} asks about, and what its buttons do. */
export interface OpenQuestion<M> {
  /** The torrent file's name. */
  readonly name: string;
  /** It is being read. */
  readonly busy: boolean;
  readonly onOpen: M;
  readonly onDecline: M;
}

/** Asks whether a downloaded torrent file is to be opened, or stays a file like any other. */
export const openQuestion = <M>(h: Html.H<M>, { name, busy, onOpen, onDecline }: OpenQuestion<M>) =>
  Notice(h, "info", { announce: "status" })
    .attr("data-open-torrent", "")
    .children(
      h.div.class("flex flex-wrap items-center justify-between gap-x-6 gap-y-3").children(
        h.div
          .class("min-w-0 flex-1 basis-60")
          .children(
            h.p.class("font-semibold").children("Open this torrent?"),
            h.p
              .class("break-words")
              .children(`${name} is saved. Open it to choose which of its files to download.`),
          ),
        h.div.class("flex flex-wrap gap-2").children(
          button(h, {
            kind: "icon-text",
            tone: "primary",
            key: "open",
            label: "Open",
            busyLabel: "Opening…",
            icon: "folder",
            busy,
            onClick: onOpen,
          }),
          button(h, {
            kind: "text",
            key: "decline",
            label: "Not now",
            disabled: busy,
            onClick: onDecline,
          }),
        ),
      ),
    );
