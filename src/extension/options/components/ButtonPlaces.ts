/** The sites where the button on videos was moved: how many, and a dialog to put it back. */
import { Effect, Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { PlaceStore } from "../../shared/Browser.ts";
import { GetPlaces } from "../../shared/features.ts";
import { permissionTurn } from "../turn.ts";
import { settingRow } from "../views/rows.ts";

/** Facts the row reacts to. */
export const PlacesMessage = UiSchema.TaggedEnum({
  ReturnedToPage: {},
  ClickedManage: {},
  ClosedDialog: {},
  ChangedSearch: { value: Schema.String },
  Toggled: { site: Schema.String, on: Schema.Boolean },
  ClickedRemove: { site: Schema.String },
  ClickedRemoveAll: {},
  SucceededPlaces: {},
  FailedPlaces: { reason: Schema.String },
});

/** Reads the sites again: the button is moved in other tabs. */
export class RefreshPlaces extends Command.Service<RefreshPlaces>()("extension/RefreshPlaces", {
  success: PlacesMessage,
  invalidates: () => [GetPlaces],
}) {
  /** Does nothing itself. */
  static readonly layer = this.toLayer(() => Effect.succeed(PlacesMessage.SucceededPlaces()));
}

/** Uses a site's place, or only remembers it. */
export class TurnPlace extends Command.Service<TurnPlace>()("extension/TurnPlace", {
  args: { site: Schema.String, on: Schema.Boolean },
  success: PlacesMessage,
  invalidates: () => [GetPlaces],
}) {
  /** Runs over {@link PlaceStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* PlaceStore;
      return ({ site, on }) =>
        store.turn(site, on).pipe(
          permissionTurn.withPermit,
          Effect.match({
            onSuccess: () => PlacesMessage.SucceededPlaces(),
            onFailure: ({ reason }) =>
              PlacesMessage.FailedPlaces({ reason: `Not changed: ${reason}` }),
          }),
        );
    }),
  );
}

/** Puts the button back on one site, or with `null` on all. */
export class RemovePlaces extends Command.Service<RemovePlaces>()("extension/RemovePlaces", {
  args: { site: Schema.NullOr(Schema.String) },
  success: PlacesMessage,
  invalidates: () => [GetPlaces],
}) {
  /** Runs over {@link PlaceStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* PlaceStore;
      return ({ site }) =>
        (site === null ? store.clear : store.remove(site)).pipe(
          permissionTurn.withPermit,
          Effect.match({
            onSuccess: () => PlacesMessage.SucceededPlaces(),
            onFailure: ({ reason }) =>
              PlacesMessage.FailedPlaces({ reason: `Not removed: ${reason}` }),
          }),
        );
    }),
  );
}

/** The row, without its Layers, for tests. */
export const ButtonPlacesNoDeps = Html.component({
  name: "ButtonPlaces",
  props: Schema.Struct({
    /** The button can be moved; off, no site's place is used. */
    movable: Schema.Boolean,
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    search: Schema.String,
    error: Schema.NullOr(Schema.String),
  }),
  message: PlacesMessage,
  queries: { places: { query: GetPlaces, args: () => ({}) } },
}).make({
  init: () => ({ open: false, search: "", error: null }),
  update: {
    ReturnedToPage: ($) => $.run(RefreshPlaces.make()),
    ClickedManage: ($) => $.evolve({ open: true, search: "", error: () => null }),
    ClosedDialog: ($) => $.evolve({ open: false }),
    ChangedSearch: ($, { value }) => $.evolve({ search: () => value }),
    Toggled: ($, { site, on }) => $.evolve({ error: () => null }).run(TurnPlace.make({ site, on })),
    ClickedRemove: ($, { site }) =>
      $.evolve({ error: () => null }).run(RemovePlaces.make({ site })),
    ClickedRemoveAll: ($) => $.evolve({ error: () => null }).run(RemovePlaces.make({ site: null })),
    SucceededPlaces: ($) => $.model,
    FailedPlaces: ($, { reason }) => $.evolve({ error: () => reason }),
  },
  subscriptions: () => [HtmlSubscription.onWindow("focus", () => PlacesMessage.ReturnedToPage())],
  view: (h, { open, search, error }) => {
    const sites = Option.getOrElse(AsyncResult.value(h.queries.places), () => []);
    const wanted = search.trim().toLowerCase();
    const shown = sites.filter(({ site }) => site.includes(wanted));
    const busy = h.isRunning(RemovePlaces) || h.isRunning(TurnPlace);
    const count = sites.length === 1 ? "1 site" : `${sites.length} sites`;
    return h.div.class("border-t border-slate-200 dark:border-slate-800").children(
      settingRow(h, {
        key: "places",
        layout: "inline",
        title: "Saved places",
        descriptionId: h.id("places-hint"),
        description: AsyncResult.isFailure(h.queries.places)
          ? "Chrome could not read the sites. Reload this page to try again."
          : sites.length === 0
            ? "Sites where you moved the button are listed here."
            : `You moved the button on ${count}.${h.props.movable ? "" : " It is at the usual place while moving is turned off."}`,
        control: button(h, {
          kind: "text",
          label: "Manage",
          disabled: sites.length === 0,
          onClick: PlacesMessage.ClickedManage(),
        }),
      }),
      modalDialog(h, {
        titleId: h.id("places-title"),
        title: "Sites where the button was moved",
        open,
        onClose: PlacesMessage.ClosedDialog(),
      }).children(
        h.p
          .class(`mt-1 ${HINT}`)
          .children(
            "Turned off, a site keeps its place but shows the button at the usual one. Moving the button on that site turns it on again.",
          ),
        h.label.class("sr-only").attr("for", h.id("places-search")).children("Find a site"),
        h.input
          .class(`${INPUT} mt-4`)
          .attrs({
            id: h.id("places-search"),
            type: "search",
            placeholder: "Find a site",
            autocomplete: "off",
            spellcheck: "false",
          })
          .value(search)
          .on("input", ({ value }) => PlacesMessage.ChangedSearch({ value })),
        liveRegion(h, "status")
          .attr("aria-label", "Sites")
          .children(
            error !== null
              ? Notice(h, "danger", { className: "mt-3" }).children(error)
              : sites.length === 0
                ? h.p.class(`mt-3 ${HINT}`).children("The button is at the usual place everywhere.")
                : shown.length === 0
                  ? h.p.class(`mt-3 ${HINT}`).children("No such site.")
                  : null,
          ),
        shown.length === 0
          ? null
          : h.ul
              .class(
                "mt-3 max-h-72 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800",
              )
              .attr("aria-label", "Sites")
              .children(
                shown.map(({ site, on }, at) =>
                  h.li
                    .key(site)
                    .class("flex items-center justify-between gap-3 py-1 pr-1 pl-3")
                    .children(
                      h.label
                        .class("min-w-0 flex-1 truncate py-2 text-sm")
                        .attrs({ title: site, for: h.id("site", `${at}`) })
                        .children(site),
                      toggleSwitch(h, {
                        id: h.id("site", `${at}`),
                        checked: on,
                        disabled: busy,
                        onChange: PlacesMessage.Toggled({ site, on: !on }),
                      }),
                      button(h, {
                        kind: "icon",
                        key: `remove:${site}`,
                        label: `Remove ${site}`,
                        icon: "remove",
                        softDisabled: busy,
                        onClick: PlacesMessage.ClickedRemove({ site }),
                      }),
                    ),
                ),
              ),
        dialogActions(h).children(
          button(h, {
            kind: "icon-text",
            tone: "danger",
            label: "Remove all",
            icon: "remove",
            disabled: sites.length === 0,
            softDisabled: busy,
            onClick: PlacesMessage.ClickedRemoveAll(),
          }),
          button(h, { kind: "text", label: "Done", onClick: PlacesMessage.ClosedDialog() }),
        ),
      ),
    );
  },
});

/** The row. Entry modules provide the platform. */
export const ButtonPlaces = ButtonPlacesNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetPlaces.layer, RefreshPlaces.layer, TurnPlace.layer, RemovePlaces.layer),
  ),
);
