/**
 * The question before a removal: one row's, the ticked rows' (Remove
 * selected…) or the whole view's (Clear list…). It counts what goes and what
 * stays, and offers to delete the finished files too. Clear list takes only
 * what is finished or failed, and offers to take the rest. Both boxes are
 * unticked, so nothing is stopped or deleted by accident.
 */
import { confirmDialog } from "../../../ui/Dialog.ts";
import { goingIds } from "../batch.ts";
import { DownloadsMessage, type H, type Removal } from "../components/model.ts";
import { plural } from "../list.ts";

/** What the dialog says, by what it removes. */
export interface RemovalWords {
  readonly title: string;
  /** The numbers, or the one name. */
  readonly text: string;
  readonly confirm: string;
  /** The words of the box that deletes files; `null` when nothing removed has a finished one. */
  readonly deleteFiles: string | null;
  /** Clear list's box that takes the unfinished ones too; `null` when it leaves none. */
  readonly includeUnfinished: string | null;
  /** Several: their names are listed. */
  readonly many: boolean;
}

/** `8 finished, 1 failed and 3 unfinished`: the kinds there are, counted. */
const kinds = (finished: number, failed: number, unfinished: number): string =>
  new Intl.ListFormat("en", { type: "conjunction", style: "long" }).format(
    [
      [finished, "finished"],
      [failed, "failed"],
      [unfinished, "unfinished"],
    ].flatMap(([count, kind]) => (count === 0 ? [] : [`${count} ${kind}`])),
  );

/** What the dialog asks, by how many it removes and from where. */
export const removalWords = (removal: Removal): RemovalWords => {
  const going = goingIds(removal);
  const total = going.length;
  const finished = removal.finishedIds.length;
  const unfinished = going.filter((id) => removal.unfinishedIds.includes(id)).length;
  const failed = total - finished - unfinished;
  const view = removal.scope === "view";
  if (removal.scope === "row") {
    const name = removal.names[0] ?? "";
    const partial = "Its partly downloaded file is deleted.";
    return {
      title: "Remove this download?",
      text:
        finished > 0
          ? `${name} leaves the list.`
          : unfinished > 0
            ? `${name} is stopped and leaves the list. ${partial}`
            : `${name} leaves the list. ${partial}`,
      confirm: "Remove download",
      deleteFiles: finished > 0 ? "Also delete the file from the server" : null,
      includeUnfinished: null,
      many: false,
    };
  }
  const staying = removal.ids.length - total;
  const stay = `${staying} unfinished ${staying === 1 ? "one stays" : "ones stay"}.`;
  const text =
    total === 0
      ? `Nothing here is finished or failed. ${stay}`
      : [
          `${plural(total, "download")} ${total === 1 ? "leaves" : "leave"} the list: ${kinds(finished, failed, unfinished)}.`,
          unfinished === 0
            ? null
            : unfinished === 1
              ? "The unfinished one is stopped."
              : "The unfinished ones are stopped.",
          staying === 0 ? null : stay,
          finished === 0 || removal.deleteFiles ? null : "Finished files stay on the server.",
          failed + unfinished === 0 ? null : "Partly downloaded files are deleted.",
        ]
          .filter((sentence) => sentence !== null)
          .join(" ");
  const asked = removal.unfinishedIds.length;
  return {
    title: view ? "Clear the list?" : `Remove ${plural(total, "selected download")}?`,
    text,
    confirm: view ? "Clear list" : `Remove ${plural(total, "download")}`,
    deleteFiles:
      finished === 0
        ? null
        : finished === 1
          ? "Also delete the finished file from the server"
          : "Also delete the finished files from the server",
    includeUnfinished:
      view && asked > 0
        ? asked === 1
          ? "Include the unfinished download (it is stopped and its partly downloaded file deleted)"
          : `Include unfinished downloads (${asked} are stopped and their partly downloaded files deleted)`
        : null,
    many: total > 1,
  };
};

/** One of the dialog's boxes: unticked until ticked, its label after it. */
const box = (
  h: H,
  key: string,
  label: string,
  checked: boolean,
  onChange: (checked: boolean) => DownloadsMessage,
) => {
  const id = h.id(key);
  return h.div
    .key(key)
    .class("mt-4 flex items-start gap-2.5")
    .children(
      h.input
        .class("mt-0.5 size-4 shrink-0")
        .attrs({ id, type: "checkbox" })
        .checked(checked)
        .on("change", ({ checked }) => onChange(checked)),
      h.label.class("text-sm font-medium").attr("for", id).children(label),
    );
};

/** The dialog; it stays in the page, closed, while nothing waits for a yes. */
export const removeDialog = (h: H, removal: Removal | null) => {
  const words = removal === null ? null : removalWords(removal);
  return confirmDialog(h, {
    titleId: h.id("remove-title"),
    title: words?.title ?? "Remove this download?",
    open: removal !== null,
    confirm: {
      label: words?.confirm ?? "Remove download",
      icon: "remove",
      softDisabled: removal !== null && goingIds(removal).length === 0,
      onClick: DownloadsMessage.ConfirmedRemove(),
    },
    keep: "Cancel",
    onClose: DownloadsMessage.ClosedRemoveDialog(),
    body: [
      h.p
        .key("text")
        .class("mt-2 text-sm break-words")
        .attr("data-removal", "")
        .children(words?.text ?? null),
      words?.many === true && removal !== null
        ? h.ul
            .key("names")
            .class(
              "mt-3 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm text-slate-600 dark:text-slate-300",
            )
            .attr("aria-label", "Downloads to remove")
            .children(
              goingIds(removal).map((id) =>
                h.li
                  .key(id)
                  .class("break-all")
                  .children(removal.names[removal.ids.indexOf(id)] ?? id),
              ),
            )
        : null,
      words === null || words.includeUnfinished === null || removal === null
        ? null
        : box(
            h,
            "include-unfinished",
            words.includeUnfinished,
            removal.includeUnfinished,
            (checked) => DownloadsMessage.ToggledIncludeUnfinished({ checked }),
          ),
      words === null || words.deleteFiles === null || removal === null
        ? null
        : box(h, "delete-files", words.deleteFiles, removal.deleteFiles, (checked) =>
            DownloadsMessage.ToggledDeleteFiles({ checked }),
          ),
    ],
  });
};
