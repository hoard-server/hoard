import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { button } from "../../../ui/IconButton.ts";
import { shortSize } from "../../../ui/media.ts";
import { Notice } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { FOCUS, HINT } from "../../../ui/tokens.ts";
import { ActiveTab } from "../../shared/Browser.ts";
import { GetPaused, SetPaused } from "../../shared/capture.ts";
import { OpenDashboard, OpenSettings } from "../../shared/commands.ts";
import { GetFeatures } from "../../shared/features.ts";
import {
  Connection,
  connectionPill,
  GetConnection,
  GetDashboard,
} from "../../shared/connection.ts";
import { brandMark, dashboardButton, type DashboardButton } from "../../shared/parts.ts";
import { type FoundStream, offer, shortName, subtitleLabel } from "../../shared/streams.ts";
import { GetStreams } from "../queries/GetStreams.ts";
import { GetVideoPage, type VideoPage } from "../queries/GetVideoPage.ts";

/** The stream of a row, see `StreamPick`. */
const PICKED = {
  url: Schema.String,
  frameId: Schema.Finite,
  documentId: Schema.optional(Schema.String),
};

/** Facts the popup reacts to. */
export const PopupMessage = UiSchema.TaggedEnum({
  ClickedOpenDashboard: {},
  ClickedOpenSettings: {},
  /** `shown` is the page a row named; `null` for whatever page the tab is on. */
  ClickedSendPage: { shown: Schema.NullOr(Schema.String) },
  SentPage: {},
  ClickedStream: PICKED,
  ClickedClear: {},
  CompletedClear: {},
  FailedSendPage: { reason: Schema.String },
  ToggledPaused: {},
});

/**
 * Hands the tab's page to the download window, which looks it up and asks
 * what to take. Sent by hand, so the pause switch does not apply.
 */
export class SendThisPage extends Command.Service<SendThisPage>()("extension/SendThisPage", {
  args: { shown: Schema.NullOr(Schema.String) },
  success: PopupMessage,
  invalidates: () => [GetVideoPage],
}) {
  /** Runs over {@link ActiveTab}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      return ({ shown }) =>
        tab.sendPage(shown).pipe(
          Effect.match({
            onSuccess: (sent) =>
              sent
                ? PopupMessage.SentPage()
                : PopupMessage.FailedSendPage({
                    reason:
                      shown === null
                        ? "This tab has no web page to send. Open the page, then try again."
                        : "This tab has moved on to another page. Pick from the list again.",
                  }),
            onFailure: ({ reason }) => PopupMessage.FailedSendPage({ reason }),
          }),
        );
    }),
  );
}

/** Hands a stream found on the tab's page to the download window. */
export class SendStream extends Command.Service<SendStream>()("extension/SendStream", {
  args: PICKED,
  success: PopupMessage,
}) {
  /** Runs over {@link ActiveTab}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      return (picked) =>
        tab.sendStream(picked).pipe(
          Effect.match({
            onSuccess: (sent) =>
              sent
                ? PopupMessage.SentPage()
                : PopupMessage.FailedSendPage({
                    reason: "That page is gone. Play the video again, then reopen this.",
                  }),
            onFailure: ({ reason }) => PopupMessage.FailedSendPage({ reason }),
          }),
        );
    }),
  );
}

/** Empties the list of streams found on the tab's page. */
export class ClearStreams extends Command.Service<ClearStreams>()("extension/ClearStreams", {
  success: PopupMessage,
  invalidates: () => [GetStreams],
}) {
  /** Runs over {@link ActiveTab}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      return () =>
        tab.clearFound.pipe(
          Effect.match({
            onSuccess: () => PopupMessage.CompletedClear(),
            onFailure: ({ reason }) => PopupMessage.FailedSendPage({ reason }),
          }),
        );
    }),
  );
}

type Message = typeof PopupMessage.Type;

type H = Html.H<Message>;

/** Text beside what matters. */
const SOFT = "text-slate-600 dark:text-slate-400";

/** The host of an address, which is what a person recognises. */
export const hostOf = (server: string): string => URL.parse(server)?.host ?? server;

/** What stands in the way, and what to do next; nothing while all is well. */
const trouble = (connection: Connection): string | null =>
  Connection.match(connection, {
    NoServer: () => "Set the server address and API key in the settings first.",
    Unreachable: ({ server, reason }) => (server === "" ? reason : `${hostOf(server)}: ${reason}`),
    WrongKey: () =>
      "The server refused the saved API key. Make a new one in the dashboard, under API keys, and save it in the settings.",
    Connected: () => null,
  });

/** What the button to the dashboard reads: the server's version, or what is wrong. */
const dashboardLook = (
  connection: Connection | null,
): Pick<DashboardButton<never>, "text" | "tone" | "name"> => {
  // Not known yet: grey, but it opens all the same.
  if (connection === null) return { text: "Dashboard", tone: "neutral" };
  return Connection.match(connection, {
    NoServer: () => ({ text: "Dashboard", tone: "neutral" as const }),
    Unreachable: () => ({
      text: "Can't connect",
      tone: "danger" as const,
      name: "Can't connect: open the dashboard",
    }),
    WrongKey: ({ version }) => ({ text: `Dashboard v${version}`, tone: "warning" as const }),
    Connected: ({ version }) => ({ text: `Dashboard v${version}`, tone: "success" as const }),
  });
};

/** One thing to download: what kind it is, its name, where it is from, and its button. */
const row = (
  h: H,
  options: {
    readonly key: string;
    readonly tag: string;
    readonly name: string;
    readonly from: string;
    /** Its whole address. */
    readonly title?: string;
    readonly off: boolean;
    readonly onClick: Message;
  },
) =>
  h.li
    .key(options.key)
    .class("flex items-center gap-2.5 py-1")
    .children(
      h.span
        .class(
          "w-11 shrink-0 rounded bg-emerald-100 py-0.5 text-center text-[0.6875rem] font-bold text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200",
        )
        .children(options.tag),
      h.div
        .class("min-w-0 flex-1")
        .attr("title", options.title ?? options.name)
        .children(
          h.p.class("truncate text-sm font-medium").children(options.name),
          h.p.class(`truncate text-xs ${HINT}`).children(options.from),
        ),
      button(h, {
        kind: "icon",
        ghost: true,
        label: `Download ${options.name}`,
        icon: "download",
        softDisabled: options.off,
        onClick: options.onClick,
      }),
    );

/** What an address found on the page is, in a few letters. */
const tagOf = ({ kind, ending = "video", format = "vtt" }: FoundStream): string =>
  (kind === "video" ? ending : kind === "subtitle" ? format : kind).toUpperCase();

/** One address found on the page. */
const streamRow = (h: H, stream: FoundStream, off: boolean) =>
  row(h, {
    key: stream.url,
    tag: tagOf(stream),
    // A subtitle's path may not say its language.
    name:
      stream.kind === "subtitle"
        ? `${subtitleLabel(stream.url)}.${stream.format ?? "vtt"}`
        : shortName(stream.url),
    from: [
      new URL(stream.url).host,
      // Tells a film from an advertisement.
      ...(stream.bytes === undefined ? [] : [shortSize(stream.bytes)]),
    ].join(" · "),
    title: stream.url,
    off,
    onClick: PopupMessage.ClickedStream({
      url: stream.url,
      frameId: stream.frameId,
      documentId: stream.documentId,
    }),
  });

/**
 * What the page has to download. A page that is a video of its own comes
 * first, and what its player loaded is folded away: that is the same video.
 * So are the qualities a stream's player loads after its main address. Each
 * subtitle is a download of its own, to take with or without its video.
 */
const foundCard = (
  h: H,
  titleId: string,
  page: VideoPage | null,
  found: ReadonlyArray<FoundStream>,
  off: boolean,
) => {
  const offered = offer(found);
  const streams = page === null ? offered.streams : [];
  const others = page === null ? offered.others : [...offered.streams, ...offered.others];
  const { subtitles } = offered;
  const list = (rows: ReadonlyArray<ReturnType<typeof row>>) =>
    h.ul.class("divide-y divide-slate-200 dark:divide-slate-800").children(rows);
  const folded = (title: string, some: ReadonlyArray<FoundStream>) =>
    some.length === 0
      ? null
      : h.details
          .class("my-1 text-[0.8125rem]")
          .children(
            h.summary.class(`cursor-pointer ${SOFT}`).children(`${title} (${some.length})`),
            list(some.map((stream) => streamRow(h, stream, off))),
          );
  const none = page === null && streams.length === 0 && subtitles.length === 0;
  return h.section
    .class(
      "border-t border-slate-300 bg-white py-1.5 pr-1.5 pl-3 dark:border-slate-700 dark:bg-slate-900",
    )
    .attr("aria-labelledby", titleId)
    .children(
      h.div
        .class("flex min-h-8 items-center justify-between gap-2")
        .children(
          h.h2
            .class(`text-[0.8125rem] font-semibold ${SOFT}`)
            .attr("id", titleId)
            .children("On this page"),
          found.length === 0
            ? null
            : h.button
                .class(
                  `min-h-8 cursor-pointer rounded-md px-2 text-[0.8125rem] font-medium hover:bg-slate-900/6 pointer-coarse:min-h-11 dark:hover:bg-white/8 ${SOFT} ${FOCUS}`,
                )
                .attrs({ type: "button", "aria-describedby": titleId })
                .on("click", PopupMessage.ClickedClear())
                .children("Clear"),
        ),
      none
        ? h.p
            .class(`pr-1.5 pb-1.5 text-[0.8125rem] ${SOFT}`)
            .children("No videos yet. Play one, then open this again.")
        : h.div.class("max-h-72 overflow-y-auto").children(
            list([
              ...(page === null
                ? []
                : [
                    row(h, {
                      key: "page",
                      tag: "PAGE",
                      name: page.title,
                      from: page.site,
                      off,
                      onClick: PopupMessage.ClickedSendPage({ shown: page.url }),
                    }),
                  ]),
              ...[...streams, ...(page === null ? subtitles : [])].map((stream) =>
                streamRow(h, stream, off),
              ),
            ]),
            page === null ? null : folded("Subtitles", subtitles),
            folded("Other addresses", others),
          ),
    );
};

/** The toolbar popup, without its Layers, for tests. */
export const PopupNoDeps = Html.component({
  name: "Popup",
  props: Schema.Struct({ extensionVersion: Schema.String }),
  model: Schema.Struct({
    /** Why the page could not be sent; `null` until it fails. */
    sendError: Schema.NullOr(Schema.String),
  }),
  message: PopupMessage,
  queries: {
    connection: { query: GetConnection, args: () => ({}) },
    dashboard: { query: GetDashboard, args: () => ({}) },
    paused: { query: GetPaused, args: () => ({}) },
    features: { query: GetFeatures, args: () => ({}) },
    streams: { query: GetStreams, args: () => ({}) },
    page: { query: GetVideoPage, args: () => ({}) },
  },
}).make({
  init: () => ({ sendError: null }),
  update: {
    ClickedSendPage: ($, { shown }) =>
      $.evolve({ sendError: () => null }).run(SendThisPage.make({ shown })),
    ClickedClear: ($) => $.evolve({ sendError: null }).run(ClearStreams.make()),
    CompletedClear: ($) => $.model,
    ClickedStream: ($, { url, frameId, documentId }) =>
      $.evolve({ sendError: () => null }).run(SendStream.make({ url, frameId, documentId })),
    // The window opens, and Chrome closes the popup.
    SentPage: ($) => $.model,
    FailedSendPage: ($, { reason }) => $.evolve({ sendError: () => reason }),
    ClickedOpenDashboard: ($) => $.run(OpenDashboard.make()),
    ClickedOpenSettings: ($) => $.run(OpenSettings.make()),
    // The switch shows the stored state, so the new one is its opposite.
    ToggledPaused: ($) =>
      Option.match(AsyncResult.value($.queries.paused), {
        onNone: () => $.model,
        onSome: (paused) =>
          // Unreadable: the switch is disabled, and a write would guess the state.
          paused === null ? $.model : $.run(SetPaused.make({ paused: !paused })),
      }),
  },
  view: (h, model) => {
    const connection = AsyncResult.isSuccess(h.queries.connection)
      ? h.queries.connection.value
      : null;
    // From the saved settings alone, `undefined` while they are read: a server
    // that is slow to answer, or does not, leaves its dashboard a click away.
    const dashboard = AsyncResult.isSuccess(h.queries.dashboard)
      ? h.queries.dashboard.value
      : undefined;
    const hintId = h.id("hint");
    // `undefined` while storage is read; the switch waits for the stored answer.
    const paused = AsyncResult.isSuccess(h.queries.paused) ? h.queries.paused.value : undefined;
    const switchId = h.id("active");
    const switchHint = h.id("active-hint");
    const features = Option.getOrNull(AsyncResult.value(h.queries.features));
    const found = Option.getOrElse(
      AsyncResult.value(h.queries.streams),
      (): ReadonlyArray<FoundStream> => [],
    );
    const page = Option.getOrNull(AsyncResult.value(h.queries.page));
    // Not before both are read: an empty list says that nothing was found.
    const looked =
      !AsyncResult.isInitial(h.queries.streams) && !AsyncResult.isInitial(h.queries.page);
    const wrong = connection === null ? null : trouble(connection);
    const off = typeof dashboard !== "string";
    return h.main.class("bg-slate-50 dark:bg-slate-950").children(
      h.header
        // Drawn afresh once the settings are read, so `autofocus` lands on the settings when they are the next step.
        .key(dashboard === undefined ? "waiting" : "ready")
        .class("flex items-center gap-2 py-2.5 pr-2 pl-3")
        .children(
          brandMark(h),
          h.h1.class("min-w-0 flex-1 text-base font-semibold tracking-tight").children("Hoard"),
          dashboardButton(h, {
            ...dashboardLook(connection),
            // Still focusable without a server, so the hint that says why is read with it.
            off,
            describedBy: dashboard === null ? hintId : undefined,
            onClick: PopupMessage.ClickedOpenDashboard(),
          }),
          button(h, {
            kind: "icon",
            ghost: true,
            label: "Settings",
            icon: "settings",
            autofocus: dashboard === null,
            onClick: PopupMessage.ClickedOpenSettings(),
          }),
        ),
      // The button shows it by its colour and words; this says it as it is known.
      h.p
        .class("sr-only")
        .attr("role", "status")
        .children(connection === null ? "Checking…" : connectionPill(connection).text),
      h.div.class("space-y-2.5 px-3 pb-3").children(
        h.section
          .class("flex min-h-8 items-center justify-between gap-3")
          .attr("aria-label", "Automatic capture")
          .children(
            h.div
              .class("min-w-0 flex-1")
              .children(
                h.label
                  .class("text-sm font-medium")
                  .attr("for", switchId)
                  .children("Catch downloads automatically"),
                paused === null
                  ? h.p
                      .class(`mt-0.5 text-[0.8125rem] ${SOFT}`)
                      .attr("id", switchHint)
                      .children(
                        "Chrome could not read this switch. Reopen this popup to try again.",
                      )
                  : null,
              ),
            toggleSwitch(h, {
              id: switchId,
              checked: paused === false,
              disabled: paused === undefined || paused === null || h.isRunning(SetPaused),
              ...(paused === null ? { describedBy: switchHint } : {}),
              onChange: PopupMessage.ToggledPaused(),
            }),
          ),
        button(h, {
          kind: "icon-text",
          label: "Send this page",
          busyLabel: "Sending…",
          icon: "link",
          className: "w-full",
          busy: h.isRunning(SendThisPage),
          softDisabled: off,
          attrs: { "aria-describedby": dashboard === null ? hintId : undefined },
          onClick: PopupMessage.ClickedSendPage({ shown: null }),
        }),
        wrong === null
          ? null
          : h.p
              .class(`text-[0.8125rem] break-words ${SOFT}`)
              .attrs({ id: hintId, "data-trouble": "" })
              .children(wrong),
        // Always in the popup, so the reason is announced when it appears.
        h.div
          .attr("role", "alert")
          .children(
            model.sendError === null ? null : Notice(h, "danger").children(model.sendError),
          ),
      ),
      // Streams are looked for only when asked to; the page itself is known without.
      looked && (features?.streams === true || page !== null)
        ? foundCard(
            h,
            h.id("found"),
            page,
            found,
            off || h.isRunning(SendStream) || h.isRunning(SendThisPage),
          )
        : null,
    );
  },
});

/** The toolbar popup. Entry modules provide the platform. */
export const Popup = PopupNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      GetConnection.layer,
      GetDashboard.layer,
      GetPaused.layer,
      GetFeatures.layer,
      GetStreams.layer,
      GetVideoPage.layer,
      SendStream.layer,
      ClearStreams.layer,
      SetPaused.layer,
      OpenDashboard.layer,
      OpenSettings.layer,
      SendThisPage.layer,
    ),
  ),
);
