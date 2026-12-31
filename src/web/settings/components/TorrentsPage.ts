import { Effect, Layer, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";

import { Notice } from "../../../ui/Notice.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { pageHeader, panel } from "../../shell/Panel.ts";
import { GetTorrentPort } from "../queries/GetTorrentPort.ts";
import { TorrentPortApi } from "../services/TorrentPortApi.ts";
import { otherPortCard, portCard } from "../views/PortCards.ts";
import { SettingsEvents } from "./model.ts";
import { UploadForm } from "./UploadForm.ts";
import { PortResult, TorrentsMessage, TorrentsModel } from "./torrentsModel.ts";

/** Has a site on the internet connect to the port. */
export class CheckPort extends Command.Service<CheckPort>()("settings/CheckPort", {
  success: TorrentsMessage,
  // It may have been taken meanwhile.
  invalidates: () => [GetTorrentPort],
}) {
  /** Runs through {@link TorrentPortApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* TorrentPortApi;
      return () =>
        api.check.pipe(
          Effect.match({
            onSuccess: (check) => TorrentsMessage.SucceededCheck({ check }),
            onFailure: ({ status, reason }) => TorrentsMessage.FailedCheck({ status, reason }),
          }),
        );
    }),
  );
}

/** The Torrents page, without its Layers, for tests. */
export const TorrentsPageNoDeps = Html.component({
  name: "Torrents",
  model: TorrentsModel,
  message: TorrentsMessage,
  events: SettingsEvents,
  queries: {
    port: {
      query: GetTorrentPort,
      args: () => ({}),
      onChange: (result) =>
        Option.exists(AsyncResult.error(result), isSignedOut)
          ? TorrentsMessage.LostSession()
          : undefined,
    },
  },
}).make({
  init: () => ({ result: PortResult.None() }),
  update: {
    ClickedCheck: ($) => $.evolve({ result: () => PortResult.None() }).run(CheckPort.make()),
    SucceededCheck: ($, { check }) =>
      $.evolve({
        result: () => (check.reachable ? PortResult.Reachable() : PortResult.Unreachable()),
      }),
    FailedCheck: ($, { status, reason }) =>
      status === 401
        ? $.emit(SettingsEvents.LostSession())
        : $.evolve({ result: () => PortResult.Failed({ reason }) }),
    LostSession: ($) => $.emit(SettingsEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(SettingsEvents.OpenedNavigation()),
  },
  head: () => [Head.title("Torrents")],
  view: (h, model) => {
    const { port } = h.queries;
    const known = Option.getOrNull(AsyncResult.value(port));
    const problem = Option.getOrNull(AsyncResult.error(port));
    return panel(
      h,
      pageHeader(h, {
        openNavigation: TorrentsMessage.ClickedOpenNavigation(),
        back: "settings",
        title: "Torrents",
        summary: "What is sent to others, and how their torrent programs reach Hoard.",
      }),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Torrents", tabindex: "0" })
        .children(
          h.div.class("settings-grid settings-columns").children(
            UploadForm(h, {
              key: "upload",
              onEmit: { LostSession: () => TorrentsMessage.LostSession() },
            }),
            h.div
              .key("ports")
              .class("space-y-4")
              .children(
                problem === null
                  ? null
                  : Notice(h, "danger", { announce: true }).key("problem").children(problem.reason),
                known === null
                  ? problem === null
                    ? waiting(h, "Trying the port…")
                    : null
                  : [
                      portCard(h, known, {
                        checking: h.isRunning(CheckPort),
                        result: model.result,
                        onCheck: TorrentsMessage.ClickedCheck(),
                      }),
                      otherPortCard(h, known.port),
                    ],
              ),
          ),
        ),
    );
  },
});

/** The Torrents page with its Layers. The root provides the Eden client and the clipboard. */
export const TorrentsPage = TorrentsPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetTorrentPort.layer, CheckPort.layer).pipe(Layer.provide(TorrentPortApi.layer)),
  ),
);
