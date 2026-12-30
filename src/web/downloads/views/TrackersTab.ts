/** A torrent's trackers, the servers that tell who else shares it, one on each line to change. */
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";

import type { ApiError } from "../../../domain/ApiError.ts";
import { isFinished, type Job } from "../../../domain/Job.ts";
import type { JobTrackers } from "../../../domain/Torrent.ts";
import { confirmDialog } from "../../../ui/Dialog.ts";
import { field } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { waiting } from "../../shared/parts.ts";
import { DetailsMessage, type DetailsH as H } from "../components/detailsModel.ts";

/** Trackers as they are typed. */
export const trackerText = (trackers: ReadonlyArray<string>): string => trackers.join("\n");

/** The lines typed, without empty ones. */
export const trackerLines = (text: string): ReadonlyArray<string> =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** Whether a torrent asks its trackers now or will again: a finished one only while it is uploaded. */
const asksThem = (job: Pick<Job, "state" | "uploading">): boolean =>
  !isFinished(job.state) || job.uploading === true;

/** The trackers, and the change of them. */
export const trackersTab = (
  h: H,
  options: {
    readonly job: Job;
    readonly trackers: AsyncResult.AsyncResult<JobTrackers, ApiError>;
    /** What is typed; `null` for what the server has. */
    readonly text: string | null;
    /** Why they could not be saved. */
    readonly error: string | null;
    readonly saved: boolean;
    readonly saving: boolean;
  },
) => {
  const { job, text, error, saving } = options;
  const known = Option.getOrNull(AsyncResult.value(options.trackers));
  if (known === null) {
    return Option.match(AsyncResult.error(options.trackers), {
      onNone: () => waiting(h, "Loading the trackers…"),
      onSome: ({ reason }) => Notice(h, "danger").key("problem").children(reason),
    });
  }
  const kept = trackerText(known.trackers);
  if (!asksThem(job)) {
    return [
      h.p
        .key("over")
        .class(HINT)
        .children("This torrent does not run any more, so it asks no tracker."),
      known.trackers.length === 0
        ? null
        : h.ul
            .key("list")
            .class("mt-3 space-y-1 font-mono text-xs wrap-anywhere")
            .attr("role", "list")
            .children(known.trackers.map((one) => h.li.key(one).children(one))),
    ];
  }
  const changed = text !== null && trackerText(trackerLines(text)) !== kept;
  return h.form
    .key("trackers")
    .class("trackers-form")
    .attr("novalidate", "")
    .on("submit", DetailsMessage.SubmittedTrackers())
    .children(
      field(h, {
        name: "trackers",
        label: "Trackers, one on each line",
        hint: `Servers that tell who else shares this torrent. ${
          known.changed
            ? "These were changed; the torrent names others."
            : "The torrent names these."
        } Hoard also finds people without them.`,
        error,
        control: (wiring) =>
          h.textarea
            .class(`${INPUT} font-mono text-sm`)
            .attrs({
              ...wiring,
              name: "trackers",
              rows: "6",
              wrap: "off",
              spellcheck: "false",
              autocapitalize: "off",
              autocomplete: "off",
              placeholder: "udp://tracker.example:1337/announce",
              readonly: saving ? "" : undefined,
            })
            .value(text ?? kept)
            .on("input", ({ value }) => DetailsMessage.ChangedTrackers({ text: value })),
      }),
      h.p
        .key("said")
        .class("text-sm font-medium empty:hidden")
        .attr("role", "status")
        .children(options.saved && !changed ? "Saved." : null),
      h.div
        .key("actions")
        .class("flex flex-wrap gap-2")
        .children(
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            key: "save",
            label: "Save",
            busyLabel: "Saving…",
            icon: "save",
            busy: saving,
            softDisabled: !changed,
          }),
          changed
            ? button(h, {
                kind: "text",
                key: "undo",
                label: "Undo",
                disabled: saving,
                onClick: DetailsMessage.ClickedUndoTrackers(),
              })
            : null,
          known.changed
            ? button(h, {
                kind: "text",
                key: "own",
                label: "Use the torrent's own",
                disabled: saving,
                onClick: DetailsMessage.ClickedOwnTrackers(),
              })
            : null,
        ),
    );
};

/** Asked once new trackers are saved for a torrent that runs: aria2 takes them only as it starts. */
export const restartDialog = (h: H, open: boolean, error: string | null) =>
  confirmDialog(h, {
    titleId: h.id("restart-title"),
    title: "Restart this torrent now?",
    open,
    confirm: {
      label: "Restart now",
      icon: "refresh",
      tone: "primary",
      onClick: DetailsMessage.ClickedRestart(),
    },
    keep: "Later",
    onClose: DetailsMessage.ClosedRestart(),
    body: [
      h.p
        .class(`mt-3 ${HINT}`)
        .children(
          "The new trackers are saved, but they are asked only once the torrent starts again. A restart goes on from what it has. With Later, they are asked after the next pause and resume, or when Hoard restarts.",
        ),
      error === null
        ? null
        : Notice(h, "danger", { announce: true, className: "mt-3" }).children(error),
    ],
  });
