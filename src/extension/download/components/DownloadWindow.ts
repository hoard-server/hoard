import { Effect, Layer, Schema } from "effect";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { HINT } from "../../../ui/tokens.ts";
import { ExtensionPage, PendingDownloads } from "../../shared/Browser.ts";
import { OpenDashboard } from "../../shared/commands.ts";
import { windowHeader } from "../../shared/parts.ts";
import { CONFIRM_TITLE } from "../titles.ts";
import { ConfirmDownload } from "./ConfirmDownload.ts";
import { JobProgress } from "./JobProgress.ts";

/** Facts the window reacts to. */
export const WindowMessage = UiSchema.TaggedEnum({
  AddedDownload: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
  /** The link this window is for is being downloaded already. */
  FoundRunning: { jobId: Schema.String },
  /** It is to be downloaded once more all the same. */
  AskedAgain: {},
  /** The torrent file that was downloaded is to be opened. */
  AskedOpen: { jobId: Schema.String, url: Schema.String, name: Schema.String },
  /** It waits under `pendingId`, for its files to be chosen. */
  PreparedOpen: { pendingId: Schema.String },
  FailedOpen: { reason: Schema.String },
  CompletedFocusStep: {},
  CompletedFitWindow: {},
  ClickedOpenDashboard: {},
});

/** The part of the window that changes between steps. */
const Step = Html.ref("Step", "main");

/** Moves the focus to the step that replaced the one it was in. */
const focusStep = HtmlCommand.focus(Step, () => WindowMessage.CompletedFocusStep());

/** Makes the window lower to follow a download, and higher again to choose. */
export class FitWindow extends Command.Service<FitWindow>()("extension/FitWindow", {
  args: { step: Schema.Literals(["choose", "follow"]) },
  success: WindowMessage,
}) {
  /** Runs over {@link ExtensionPage}. A window Chrome will not resize works as it is. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const page = yield* ExtensionPage;
      return ({ step }) =>
        page.fitStep(step).pipe(Effect.ignore, Effect.as(WindowMessage.CompletedFitWindow()));
    }),
  );
}

/** Puts a downloaded torrent file where the choosing step looks for what it is about. */
export class PrepareOpen extends Command.Service<PrepareOpen>()("extension/PrepareOpen", {
  args: { jobId: Schema.String, url: Schema.String, name: Schema.String },
  success: WindowMessage,
}) {
  /** Runs over {@link PendingDownloads}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const downloads = yield* PendingDownloads;
      return ({ jobId, url, name }) => {
        const pendingId = crypto.randomUUID();
        return downloads
          .set(pendingId, {
            url,
            pageUrl: url,
            frameUrl: null,
            storeId: null,
            partitionKey: null,
            title: name,
            opens: jobId,
          })
          .pipe(
            Effect.as(WindowMessage.PreparedOpen({ pendingId })),
            Effect.catch(({ reason }) => Effect.succeed(WindowMessage.FailedOpen({ reason }))),
          );
      };
    }),
  );
}

/** Which step a window shows is read from its address. */
export const windowProps = (search: string) => {
  const params = new URLSearchParams(search);
  return {
    pendingId: params.get("pending"),
    jobId: params.get("job"),
    notice: params.get("notice"),
  };
};

/**
 * The one window of one download: confirm it, then follow it. Each step sets
 * the window's title; a window opened with neither has nothing to show.
 */
export const DownloadWindow = Html.component({
  name: "DownloadWindow",
  props: Schema.Struct({
    pendingId: Schema.NullOr(Schema.String),
    jobId: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    pendingId: Schema.NullOr(Schema.String),
    jobId: Schema.NullOr(Schema.String),
    /** What went wrong beside the download itself. */
    notice: Schema.NullOr(Schema.String),
    /** The job was there before this window, which was opened to add its link again. */
    already: Schema.Boolean,
    /** Its link is to be added whatever is in the list. */
    again: Schema.Boolean,
  }),
  message: WindowMessage,
})
  .make({
    init: ($) => ({
      pendingId: $.props.pendingId,
      jobId: $.props.jobId,
      notice: $.props.notice,
      already: false,
      again: false,
    }),
    update: {
      AddedDownload: ($, { jobId, notice }) =>
        $.evolve({ jobId, notice, already: false })
          .run(focusStep)
          .run(FitWindow.make({ step: "follow" })),
      FoundRunning: ($, { jobId }) =>
        $.evolve({ jobId, already: true })
          .run(focusStep)
          .run(FitWindow.make({ step: "follow" })),
      AskedAgain: ($) =>
        $.evolve({ jobId: null, notice: null, already: false, again: true })
          .run(focusStep)
          .run(FitWindow.make({ step: "choose" })),
      AskedOpen: ($, asked) => $.evolve({ notice: null }).run(PrepareOpen.make(asked)),
      PreparedOpen: ($, { pendingId }) =>
        $.evolve({ pendingId, jobId: null, notice: null, already: false, again: true })
          .run(focusStep)
          .run(FitWindow.make({ step: "choose" })),
      FailedOpen: ($, { reason }) => $.evolve({ notice: reason }),
      CompletedFocusStep: ($) => $.model,
      CompletedFitWindow: ($) => $.model,
      ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    },
    head: () => [Head.title(CONFIRM_TITLE)],
    view: (h, model) => {
      const { pendingId } = model;
      return h.main
        .ref(Step)
        .attr("tabindex", "-1")
        .class("flex min-h-screen w-full flex-col p-5 outline-none *:flex-1")
        .children(
          model.jobId !== null
            ? JobProgress(h, {
                key: model.jobId,
                props: { id: model.jobId, notice: model.notice, already: model.already },
                onEmit: {
                  AskedAgain: () => WindowMessage.AskedAgain(),
                  AskedOpen: (asked) => WindowMessage.AskedOpen(asked),
                },
              })
            : pendingId !== null
              ? ConfirmDownload(h, {
                  props: { pendingId, again: model.again },
                  onEmit: {
                    Added: ({ jobId, notice }) => WindowMessage.AddedDownload({ jobId, notice }),
                    FoundRunning: ({ jobId }) => WindowMessage.FoundRunning({ jobId }),
                  },
                })
              : h.section.children(
                  windowHeader(h, CONFIRM_TITLE, WindowMessage.ClickedOpenDashboard()),
                  h.p
                    .class(`mt-5 ${HINT}`)
                    .children(
                      "Nothing is waiting here. Right-click a link and choose Download with Hoard.",
                    ),
                ),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(OpenDashboard.layer, FitWindow.layer, PrepareOpen.layer)));
