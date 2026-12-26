/** The questions before a plugin is installed or updated, and before it is removed. */
import { Html } from "effect/ui/html";

import type { PluginPreview } from "../../../domain/Plugin.ts";
import { field } from "../../../ui/form.ts";
import { confirmDialog, dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { type H, PluginsMessage, type PluginsModel } from "../components/model.ts";
import { siteList, sourceLink } from "./parts.ts";
import { releaseNotes } from "./ReleaseNotes.ts";

/** The address form, to focus its field when it is refused. */
export const AddressFormRef = Html.ref("PluginAddressForm", "form");

/** The dialog that asks where to install from, for a plugin that is not in the market. */
export const addressDialog = (h: H, { asking, address, addressError, reading }: PluginsModel) =>
  modalDialog(h, {
    titleId: h.id("custom-title"),
    title: "Custom install",
    open: asking,
    onClose: PluginsMessage.ClosedCustomInstall(),
  }).children(
    h.form
      .ref(AddressFormRef)
      .class("mt-3")
      .attrs({ novalidate: "", "aria-labelledby": h.id("custom-title") })
      .on("submit", PluginsMessage.SubmittedAddress())
      .children(
        field(h, {
          name: "address",
          label: "GitHub address",
          hint: "A repository takes its newest release. For an older one, paste that release's own address.",
          error: addressError,
          errorRole: "alert",
          control: (wiring) =>
            h.input
              .class(INPUT)
              .attrs({
                ...wiring,
                name: "address",
                type: "text",
                inputmode: "url",
                required: "",
                maxlength: "500",
                autocomplete: "off",
                autocapitalize: "none",
                autocorrect: "off",
                autofocus: "",
                enterkeyhint: "go",
                spellcheck: "false",
                placeholder: "https://github.com/owner/plugin",
              })
              .value(address)
              .on("input", ({ value }) => PluginsMessage.ChangedAddress({ value })),
        }),
        dialogActions(h).children(
          button(h, {
            kind: "text",
            label: "Cancel",
            onClick: PluginsMessage.ClosedCustomInstall(),
          }),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Continue",
            busyLabel: "Reading…",
            icon: "next",
            busy: reading !== null,
          }),
        ),
      ),
  );

/** What the release says is new, with those between it and the version installed. */
const newsList = (h: H, news: PluginPreview["news"], update: boolean) => {
  const headingId = h.id("offer-news");
  return h.div.class("min-w-0").children(
    h.p
      .class("mb-1.5 text-sm font-medium")
      .attr("id", headingId)
      .children(update ? "What's new" : "About this release"),
    news === null || news.length === 0
      ? h.p.class(HINT).children("GitHub did not say. Its releases page may.")
      : h.div
          .class(
            "offer-news space-y-4 overflow-y-auto rounded-lg border border-slate-200 p-3 dark:border-slate-800",
          )
          // It scrolls, so the keyboard must reach it.
          .attrs({ role: "region", tabindex: "0", "aria-labelledby": headingId })
          .children(news.map((release) => releaseNotes(h, release))),
  );
};

/** The install dialog; it stays in the page, closed, while no release waits for a yes. */
export const installDialog = (
  h: H,
  { offer, installing, offerError }: Pick<PluginsModel, "offer" | "installing" | "offerError">,
) => {
  const update = offer !== null && offer.installed !== null;
  return modalDialog(h, {
    titleId: h.id("install-title"),
    title:
      offer === null
        ? "Install?"
        : update
          ? `Change ${offer.name} from ${offer.installed} to ${offer.version}?`
          : `Install ${offer.name} ${offer.version}?`,
    open: offer !== null,
    onClose: PluginsMessage.ClosedInstallDialog(),
    className: "install-dialog",
  }).children(
    offer === null
      ? null
      : h.div
          .key("offer")
          .class("offer-grid mt-3")
          .children(
            h.div
              .class("min-w-0 space-y-4")
              .children(
                offer.description === null
                  ? null
                  : h.p.class("text-sm").children(offer.description),
                h.p
                  .class(HINT)
                  .children(
                    offer.latest ? "The newest release of " : "The release you chose of ",
                    sourceLink(h, offer.source),
                    ".",
                  ),
                h.div.children(
                  h.p.class("mb-1.5 text-sm font-medium").children("Used for downloads from"),
                  siteList(h, offer.match, update ? offer.added : []),
                ),
                Notice(h, "warning").children(
                  "A plugin is a program that runs on your server with Hoard's own rights, and it gets the cookies you send for these sites. Install only what you trust.",
                ),
              ),
            newsList(h, offer.news, update && offer.latest),
          ),
    // Always in the dialog, so screen readers hear a refusal as it appears.
    liveRegion(h, "status").children(
      offerError === null ? null : Notice(h, "danger", { className: "mt-4" }).children(offerError),
    ),
    dialogActions(h).children(
      button(h, {
        kind: "text",
        label: "Cancel",
        autofocus: true,
        onClick: PluginsMessage.ClosedInstallDialog(),
      }),
      button(h, {
        kind: "icon-text",
        tone: "primary",
        key: "confirm-install",
        label: !update ? "Install plugin" : offer.latest ? "Update" : "Change version",
        busyLabel: !update ? "Installing…" : offer.latest ? "Updating…" : "Changing…",
        icon: "download",
        busy: installing,
        onClick: PluginsMessage.ConfirmedInstall(),
      }),
    ),
  );
};

/** The remove dialog; closed while no plugin waits for a yes. */
export const removeDialog = (h: H, removing: PluginsModel["removing"]) =>
  confirmDialog(h, {
    titleId: h.id("remove-title"),
    title: removing === null ? "Remove?" : `Remove ${removing.name}?`,
    open: removing !== null,
    confirm: { label: "Remove", icon: "remove", onClick: PluginsMessage.ConfirmedRemove() },
    keep: "Keep it",
    onClose: PluginsMessage.ClosedRemoveDialog(),
    body: [
      h.p
        .class("mt-2 text-sm")
        .children(
          "Its files are deleted from the server. Unfinished downloads from its sites fail when they next start. You can install it again later.",
        ),
    ],
  });
