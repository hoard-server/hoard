/** The OIDC provider: whether it is used, where it is, and who Hoard is to it. */
import { Redacted } from "effect";

import { OIDC_BUTTON_TEXT, OIDC_LIMITS, type OidcSettings } from "../../../domain/Oidc.ts";
import { field } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { toggleSwitch } from "../../../ui/Switch.ts";
import { CARD, HINT, INPUT } from "../../../ui/tokens.ts";
import { SettingsNotice } from "../../settings/components/model.ts";
import { AuthMessage, type AuthModel, DraftFieldRef, type H } from "../components/model.ts";

/** What the secret's field says under it. */
const secretHint = ({ hasSecret, secretLost }: OidcSettings, dropped: boolean): string => {
  if (dropped) return "The stored secret is removed when you save.";
  if (secretLost) return "The stored secret can't be read any more. Enter it again.";
  return hasSecret
    ? "One is stored, and never shown again. Leave this empty to keep it."
    : "Leave it empty for a public client, which has none.";
};

/** The card. */
export const providerCard = (h: H, settings: OidcSettings, model: AuthModel) => {
  const { draft, errors } = model;
  const plain = {
    type: "text",
    autocomplete: "off",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
    enterkeyhint: "next",
  };
  return h.section
    .key("provider")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", h.id("provider"))
    .children(
      h.form
        .class("space-y-5")
        .attrs({ novalidate: "", "aria-labelledby": h.id("provider") })
        .on("submit", AuthMessage.Submitted())
        .children(
          h.div.class("flex items-start justify-between gap-6").children(
            h.div.class("min-w-0 space-y-1").children(
              h.h2
                .class("text-base font-semibold")
                .attr("id", h.id("provider"))
                .children(h.label.attr("for", h.id("enabled")).children("Login with OIDC")),
              h.p
                .class(HINT)
                .attr("id", h.id("enabled-hint"))
                .children(
                  "Sign in to this dashboard with your own identity provider, such as Authentik, Authelia, Keycloak or Pocket ID. Only admins who linked their account can use it.",
                ),
            ),
            toggleSwitch(h, {
              id: h.id("enabled"),
              checked: draft.enabled,
              describedBy: h.id("enabled-hint"),
              onChange: AuthMessage.Changed({ enabled: !draft.enabled }),
            }),
          ),
          field(h, {
            name: "issuer",
            label: "Issuer address",
            hint: "The provider's own address, or that of its /.well-known/openid-configuration.",
            error: errors.issuer,
            control: (wiring) =>
              h.input
                .ref(DraftFieldRef.at("issuer"))
                .class(INPUT)
                .attrs({
                  ...wiring,
                  ...plain,
                  type: "url",
                  name: "issuer",
                  maxlength: String(OIDC_LIMITS.issuer),
                  placeholder: "https://auth.example.org",
                })
                .value(draft.issuer)
                .on("input", ({ value }) => AuthMessage.Changed({ issuer: value }))
                .on("blur", AuthMessage.LeftField({ name: "issuer" })),
          }).children(
            draft.issuer.trim().startsWith("http://")
              ? Notice(h, "warning").children(
                  "Over plain HTTP, others on the network could read what the provider and Hoard tell each other.",
                )
              : null,
          ),
          field(h, {
            name: "clientId",
            label: "Client ID",
            error: errors.clientId,
            control: (wiring) =>
              h.input
                .ref(DraftFieldRef.at("clientId"))
                .class(`${INPUT} font-mono`)
                .attrs({
                  ...wiring,
                  ...plain,
                  name: "client-id",
                  maxlength: String(OIDC_LIMITS.clientId),
                })
                .value(draft.clientId)
                .on("input", ({ value }) => AuthMessage.Changed({ clientId: value }))
                .on("blur", AuthMessage.LeftField({ name: "clientId" })),
          }),
          field(h, {
            name: "clientSecret",
            label: "Client secret",
            hint: secretHint(settings, draft.dropSecret),
            control: (wiring) =>
              h.div.class("flex gap-2").children(
                h.input
                  .class(`${INPUT} font-mono`)
                  .attrs({
                    ...wiring,
                    ...plain,
                    name: "client-secret",
                    type: model.showSecret ? "text" : "password",
                    // Not `off`, which browsers ignore: they would fill in the admin's password.
                    autocomplete: "new-password",
                    maxlength: String(OIDC_LIMITS.clientSecret),
                    readonly: draft.dropSecret ? "" : undefined,
                  })
                  .value(Redacted.value(draft.clientSecret))
                  .on("input", ({ value }) =>
                    AuthMessage.Changed({ clientSecret: Redacted.make(value) }),
                  ),
                button(h, {
                  kind: "icon",
                  label: "Show client secret",
                  icon: model.showSecret ? "hide" : "show",
                  pressed: model.showSecret,
                  onClick: AuthMessage.ToggledShowSecret(),
                }),
                settings.hasSecret
                  ? button(h, {
                      kind: "icon",
                      tone: "danger",
                      label: "Remove the stored secret",
                      icon: "remove",
                      pressed: draft.dropSecret,
                      onClick: AuthMessage.Changed({
                        dropSecret: !draft.dropSecret,
                        clientSecret: Redacted.make(""),
                      }),
                    })
                  : null,
              ),
          }),
          field(h, {
            name: "buttonText",
            label: "Text of the sign-in button",
            control: (wiring) =>
              h.input
                .class(INPUT)
                .attrs({
                  ...wiring,
                  name: "button-text",
                  type: "text",
                  autocomplete: "off",
                  enterkeyhint: "done",
                  maxlength: String(OIDC_LIMITS.buttonText),
                  placeholder: OIDC_BUTTON_TEXT,
                })
                .value(draft.buttonText)
                .on("input", ({ value }) => AuthMessage.Changed({ buttonText: value })),
          }),
          liveRegion(h, "status")
            .class("empty:hidden")
            .children(
              SettingsNotice.match(model.notice, {
                Idle: () => null,
                Done: ({ text }) => Notice(h, "success").children(text),
                Refused: ({ reason }) => Notice(h, "danger").children(`Not saved. ${reason}`),
              }),
            ),
          button(h, {
            kind: "icon-text",
            tone: "primary",
            type: "submit",
            label: "Save",
            icon: "save",
            attrs: { "aria-haspopup": "dialog" },
          }),
        ),
    );
};
