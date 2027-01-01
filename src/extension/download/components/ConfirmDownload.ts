import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Notice } from "../../../ui/Notice.ts";
import { HINT } from "../../../ui/tokens.ts";
import { OpenDashboard } from "../../shared/commands.ts";
import { loading, windowHeader } from "../../shared/parts.ts";
import { aloneName, shortName } from "../../shared/streams.ts";
import { isMagnet, magnetName } from "../../../domain/Torrent.ts";
import { isSendable, pageTitle } from "../../shared/url.ts";
import { GetHandoff } from "../queries/GetHandoff.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { CONFIRM_TITLE } from "../titles.ts";
import { ConfirmPage } from "./ConfirmPage.ts";

/** Facts the confirm step reacts to. */
export const ConfirmMessage = UiSchema.TaggedEnum({
  ClickedOpenDashboard: {},
  AddedPage: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
  FoundRunning: { jobId: Schema.String },
});

/** What the confirm step tells its parent. */
export const ConfirmEvents = UiSchema.TaggedEnum({
  Added: { jobId: Schema.String, notice: Schema.NullOr(Schema.String) },
  /** The same link is being downloaded already. */
  FoundRunning: { jobId: Schema.String },
});

/** Step 1, without its Layers, for tests. */
export const ConfirmDownloadNoDeps = Html.component({
  name: "ConfirmDownload",
  props: Schema.Struct({
    pendingId: Schema.String,
    /** To be added whatever is in the list already. */
    again: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: ConfirmMessage,
  events: ConfirmEvents,
  queries: {
    handoff: { query: GetHandoff, args: ({ props }) => ({ id: props.pendingId }) },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    AddedPage: ($, { jobId, notice }) => $.emit(ConfirmEvents.Added({ jobId, notice })),
    FoundRunning: ($, { jobId }) => $.emit(ConfirmEvents.FoundRunning({ jobId })),
  },
  head: () => [Head.title(CONFIRM_TITLE)],
  view: (h) =>
    h.section.class("flex flex-col").children(
      windowHeader(h, CONFIRM_TITLE, ConfirmMessage.ClickedOpenDashboard()),
      AsyncResult.match(h.queries.handoff, {
        onInitial: () => loading(h, { title: "Connecting to Hoard", note: "Only a moment" }),
        onFailure: () =>
          Notice(h, "danger", { announce: true, className: "mt-5" }).children(
            "Can't read the download.",
          ),
        onSuccess: ({ value: { pending, suggestedName, configured, cookieAccess } }) => {
          if (pending === null) {
            return h.p
              .class(`mt-5 ${HINT}`)
              .children("Nothing is waiting here. Right-click the link again.");
          }
          if (!isSendable(pending.url)) {
            return Notice(h, "danger", { announce: true, className: "mt-5" }).children(
              "Hoard can only download web addresses and magnet links. This media is built by the page itself.",
            );
          }
          // A link, a page or a stream: looked up first, then its choices.
          return ConfirmPage(h, {
            props: {
              pendingId: h.props.pendingId,
              url: pending.url,
              kind: pending.kind ?? "link",
              canBeFile:
                !isMagnet(pending.url) &&
                pending.opens === undefined &&
                ((pending.kind ?? "link") === "link" || pending.file === true),
              opens: pending.opens !== undefined,
              isSubtitle: pending.subtitle !== undefined,
              ending: pending.ending ?? "mp4",
              caught: pending.caught === true,
              subtitleFiles: pending.subtitles ?? [],
              suggestedName:
                pending.subtitle === undefined
                  ? suggestedName
                  : aloneName(suggestedName, { url: pending.url, format: pending.subtitle }),
              title: isMagnet(pending.url)
                ? (magnetName(pending.url) ?? "")
                : pending.title === undefined || pending.title === ""
                  ? shortName(pending.url)
                  : pageTitle(pending.title, pending.pageUrl),
              again: h.props.again,
              configured,
              cookieAccess,
            },
            onEmit: {
              Added: ({ jobId, notice }) => ConfirmMessage.AddedPage({ jobId, notice }),
              FoundRunning: ({ jobId }) => ConfirmMessage.FoundRunning({ jobId }),
            },
          });
        },
      }),
    ),
});

/** Step 1: look the address up and confirm. Entry modules provide the platform. */
export const ConfirmDownload = ConfirmDownloadNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetHandoff.layer.pipe(Layer.provide(JobsApi.layer)), OpenDashboard.layer),
  ),
);
