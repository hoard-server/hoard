/** Beside the form: what the provider must be told, one's own link, and passwords off. */
import { Redacted } from "effect";

import { OIDC_CALLBACK, type OidcSettings } from "../../../domain/Oidc.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, FOCUS, HINT, LABEL } from "../../../ui/tokens.ts";
import { plural } from "../../downloads/list.ts";
import { AppRoute } from "../../routes.ts";
import { SettingsNotice } from "../../settings/components/model.ts";
import { copyable } from "../../shared/Copyable.ts";
import { AuthMessage, type AuthModel, type H } from "../components/model.ts";

/** The address to allow at the provider. */
export const redirectCard = (h: H, address: string) => {
  const redirect = `${address}${OIDC_CALLBACK}`;
  return h.section
    .key("redirect")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", h.id("redirect"))
    .children(
      h.h2
        .class("text-base font-semibold")
        .attr("id", h.id("redirect"))
        .children("At your provider"),
      h.p
        .class(`mt-1 ${HINT}`)
        .children(
          "Make a client (a web application) for Hoard there, and allow this redirect address. If you open Hoard at more than one address, allow it for each.",
        ),
      h.p.class(`${LABEL} mt-4`).attr("id", h.id("redirect-label")).children("Redirect address"),
      copyable(h, {
        id: h.id("redirect-address"),
        labelledBy: h.id("redirect-label"),
        text: Redacted.make(redirect),
        shown: redirect,
        what: "redirect address",
        className: "mt-1.5",
      }),
    );
};

/** Whether the admin's own account is linked, while OIDC is on. */
export const linkCard = (h: H, settings: OidcSettings) =>
  h.section
    .key("link")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", h.id("link"))
    .children(
      h.h2.class("text-base font-semibold").attr("id", h.id("link")).children("Your account"),
      h.p.class(`mt-1 ${HINT}`).children(
        settings.linked
          ? settings.worked
            ? "Linked: you can sign in with OIDC. "
            : "Linked, but nobody has signed in since these settings changed. Link it again to try them. "
          : "Not linked yet. Link it to sign in with OIDC, and to be able to turn passwords off. ",
        h.a
          .class(`font-medium text-emerald-700 underline dark:text-emerald-400 ${FOCUS}`)
          .attr("href", AppRoute.Profile.href({ search: {} }))
          .children("Go to your profile"),
      ),
    );

/** Passwords off: shown only once this admin could still sign in without one. */
export const onlyCard = (h: H, settings: OidcSettings, model: AuthModel) =>
  h.section
    .key("only")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", h.id("only"))
    .children(
      h.h2
        .class("text-base font-semibold")
        .attr("id", h.id("only"))
        .children("Login with OIDC only"),
      h.p
        .class(`mt-1 ${HINT}`)
        .children(
          settings.only
            ? "On: nobody can sign in to this dashboard with a username and password."
            : "Turns off signing in with a username and password. API keys, and so the browser extension, keep working as they are.",
        ),
      !settings.only && settings.othersUnlinked > 0
        ? Notice(h, "warning", { className: "mt-3" })
            .key("others")
            .children(
              `${plural(settings.othersUnlinked, "other admin")} ${
                settings.othersUnlinked === 1 ? "has" : "have"
              } not linked an account, and could not sign in any more.`,
            )
        : null,
      h.p
        .class(`mt-3 ${HINT}`)
        .children(
          "If the provider ever fails, this command on the server lets passwords in again: ",
          h.code.class("font-mono text-[0.8125rem]").children("hoard admin allow-passwords"),
        ),
      liveRegion(h, "status")
        .class("mt-3 empty:hidden")
        .children(
          SettingsNotice.match(model.onlyNotice, {
            Idle: () => null,
            Done: ({ text }) => Notice(h, "success").children(text),
            Refused: ({ reason }) => Notice(h, "danger").children(reason),
          }),
        ),
      h.div.class("mt-4").children(
        settings.only
          ? button(h, {
              key: "allow",
              kind: "icon-text",
              label: "Allow passwords again",
              icon: "key",
              attrs: { "aria-haspopup": "dialog" },
              onClick: AuthMessage.ClickedAllowPasswords(),
            })
          : button(h, {
              key: "only",
              kind: "icon-text",
              tone: "danger",
              label: "Turn passwords off",
              icon: "verified",
              attrs: { "aria-haspopup": "dialog" },
              onClick: AuthMessage.ClickedOnly(),
            }),
      ),
    );
