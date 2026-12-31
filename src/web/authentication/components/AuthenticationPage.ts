/** The Authentication page: signing in with an OIDC provider, beside passwords or in their place. */
import { Effect, Layer, Option, Redacted, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Subscription } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { OIDC_BUTTON_TEXT } from "../../../domain/Oidc.ts";
import { Notice } from "../../../ui/Notice.ts";
import { GetProfile } from "../../profile/queries/GetProfile.ts";
import { aboutPassword, ProfileApi } from "../../profile/services/ProfileApi.ts";
import { SettingsNotice } from "../../settings/components/model.ts";
import { ServerAddress } from "../../setup/services/SetupApi.ts";
import { PasswordDialog } from "../../shared/PasswordDialog.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { pageHeader, panel } from "../../shell/Panel.ts";
import { SaveOidc, SetOidcOnly } from "../commands.ts";
import { GetOidcSettings } from "../queries/GetOidcSettings.ts";
import { OidcApi } from "../services/OidcApi.ts";
import { providerCard } from "../views/ProviderCard.ts";
import { linkCard, onlyCard, redirectCard } from "../views/SideCards.ts";
import {
  type Asking,
  AuthEvents,
  AuthMessage,
  AuthModel,
  DraftField,
  DraftFieldRef,
  draftErrors,
  draftOf,
  NO_ERRORS,
} from "./model.ts";

/** What each question says. */
const PROMPT: Readonly<
  Record<typeof Asking.Type, { title: string; text: string; confirm: string }>
> = {
  save: {
    title: "Confirm it is you",
    text: "This changes who can sign in, so enter your password to save it.",
    confirm: "Save",
  },
  only: {
    title: "Turn passwords off?",
    text: "From now on this dashboard takes sign-ins with OIDC only. Enter your password one more time.",
    confirm: "Turn passwords off",
  },
  passwords: {
    title: "Allow passwords again",
    text: "Usernames and passwords will sign in again, beside OIDC. Enter your password.",
    confirm: "Allow passwords",
  },
};

/** The page, without its Layers, for tests. */
export const AuthenticationPageNoDeps = Html.component({
  name: "Authentication",
  model: AuthModel,
  message: AuthMessage,
  events: AuthEvents,
  // A typed client secret is never kept in history.
  restore: false,
  queries: {
    settings: {
      query: GetOidcSettings,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? AuthMessage.Loaded({ settings: result.value })
          : Option.exists(AsyncResult.error(result), isSignedOut)
            ? AuthMessage.LostSession()
            : undefined,
    },
    // Whose password is asked for.
    profile: { query: GetProfile, args: () => ({}) },
  },
}).make({
  init: () => ({
    address: null,
    draft: {
      enabled: false,
      issuer: "",
      clientId: "",
      clientSecret: Redacted.make(""),
      dropSecret: false,
      buttonText: OIDC_BUTTON_TEXT,
    },
    edited: false,
    errors: NO_ERRORS,
    showSecret: false,
    asking: null,
    promptError: null,
    notice: SettingsNotice.Idle(),
    onlyNotice: SettingsNotice.Idle(),
  }),
  update: {
    ReadAddress: ($, { address }) => $.evolve({ address }),
    Loaded: ($, { settings }) =>
      $.model.edited ? $.model : $.evolve({ draft: () => draftOf(settings), errors: NO_ERRORS }),
    // Typing only takes an error away, once it is put right; leaving the field brings one.
    Changed: ($, { _tag, ...parts }) => {
      const draft = { ...$.model.draft, ...parts };
      const wrong = draftErrors(draft);
      const { errors } = $.model;
      return $.evolve({
        draft: () => draft,
        edited: true,
        errors: {
          issuer: errors.issuer && wrong.issuer,
          clientId: errors.clientId && wrong.clientId,
        },
        notice: () => SettingsNotice.Idle(),
      });
    },
    LeftField: ($, { name }) =>
      $.evolve({ errors: { ...$.model.errors, [name]: draftErrors($.model.draft)[name] } }),
    ToggledShowSecret: ($) => $.evolve({ showSecret: (show) => !show }),
    FocusedField: ($) => $.model,
    Submitted: ($) => {
      const errors = draftErrors($.model.draft);
      const first = DraftField.literals.find((name) => errors[name] !== null);
      return first === undefined
        ? $.evolve({
            errors,
            asking: "save",
            promptError: null,
            notice: () => SettingsNotice.Idle(),
          })
        : $.evolve({ errors }).run(
            HtmlCommand.focus(DraftFieldRef.at(first), () => AuthMessage.FocusedField()),
          );
    },
    ClickedOnly: ($) =>
      $.evolve({ asking: "only", promptError: null, onlyNotice: () => SettingsNotice.Idle() }),
    ClickedAllowPasswords: ($) =>
      $.evolve({ asking: "passwords", promptError: null, onlyNotice: () => SettingsNotice.Idle() }),
    ClosedPrompt: ($) => $.evolve({ asking: null, promptError: null }),
    Confirmed: ($, { password }) => {
      const { asking, draft } = $.model;
      if (asking === null) return $.model;
      const onFailure = ({
        status,
        reason,
      }: {
        readonly status: number;
        readonly reason: string;
      }) => AuthMessage.Refused({ status, reason });
      const typed = Redacted.value(draft.clientSecret) !== "";
      const asked = $.evolve({ promptError: null });
      return asking === "save"
        ? asked.run(
            SaveOidc.make({
              password,
              enabled: draft.enabled,
              issuer: draft.issuer,
              clientId: draft.clientId,
              clientSecret: draft.dropSecret ? null : typed ? draft.clientSecret : undefined,
              buttonText: draft.buttonText,
            }).pipe(
              Command.match({
                onSuccess: (settings) => AuthMessage.Saved({ settings }),
                onFailure,
              }),
            ),
          )
        : asked.run(
            SetOidcOnly.make({ password, only: asking === "only" }).pipe(
              Command.match({
                onSuccess: (settings) => AuthMessage.SetOnly({ settings }),
                onFailure,
              }),
            ),
          );
    },
    // The dialog covers the form while it is saved, so the draft is what was sent.
    Saved: ($, { settings }) =>
      $.evolve({
        draft: () => draftOf(settings),
        edited: false,
        asking: null,
        showSecret: false,
        notice: () =>
          SettingsNotice.Done({
            text: settings.enabled
              ? `Saved. The sign-in page shows "${settings.buttonText}".`
              : "Saved. Login with OIDC is off.",
          }),
      }),
    SetOnly: ($, { settings }) =>
      $.evolve({
        asking: null,
        onlyNotice: () =>
          SettingsNotice.Done({
            text: settings.only ? "Passwords are off." : "Passwords are allowed again.",
          }),
      }),
    Refused: ($, { status, reason }) => {
      if (status === 401) return $.evolve({ asking: null }).emit(AuthEvents.LostSession());
      if (aboutPassword(status)) return $.evolve({ promptError: reason });
      const refused = () => SettingsNotice.Refused({ reason });
      return $.model.asking === "save"
        ? $.evolve({ asking: null, notice: refused })
        : $.evolve({ asking: null, onlyNotice: refused });
    },
    LostSession: ($) => $.emit(AuthEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(AuthEvents.OpenedNavigation()),
  },
  subscriptions: () => [
    Subscription.make(
      "address",
      Stream.fromEffect(ServerAddress.use((address) => Effect.succeed(address))).pipe(
        Stream.map((address) => AuthMessage.ReadAddress({ address })),
      ),
    ),
  ],
  head: () => [Head.title("Authentication")],
  view: (h, model) => {
    const settings = Option.getOrNull(AsyncResult.value(h.queries.settings));
    const problem = Option.getOrNull(AsyncResult.error(h.queries.settings));
    const profile = Option.getOrNull(AsyncResult.value(h.queries.profile));
    return panel(
      h,
      pageHeader(h, {
        openNavigation: AuthMessage.ClickedOpenNavigation(),
        back: "settings",
        title: "Authentication",
        summary: "How admins sign in to this dashboard. API keys are not affected.",
      }),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Authentication", tabindex: "0" })
        .children(
          h.div.class("settings-grid settings-halves").children(
            problem === null
              ? null
              : Notice(h, "danger", { announce: true }).key("problem").children(problem.reason),
            settings === null
              ? problem === null
                ? waiting(h, "Loading the settings…")
                : null
              : [
                  providerCard(h, settings, model),
                  h.div
                    .key("side")
                    .class("space-y-4")
                    .children(
                      model.address === null ? null : redirectCard(h, model.address),
                      settings.enabled ? linkCard(h, settings) : null,
                      settings.only || (settings.enabled && settings.linked && settings.worked)
                        ? onlyCard(h, settings, model)
                        : null,
                    ),
                ],
          ),
        ),
      PasswordDialog(h, {
        key: "prompt",
        props: {
          ...PROMPT[model.asking ?? "save"],
          open: model.asking !== null,
          username: profile?.username ?? "",
          busy: h.isRunning(SaveOidc) || h.isRunning(SetOidcOnly),
          error: model.promptError,
        },
        onEmit: {
          Confirmed: ({ password }) => AuthMessage.Confirmed({ password }),
          Closed: () => AuthMessage.ClosedPrompt(),
        },
      }),
    );
  },
});

/** The page with its Layers. The root provides the Eden client, the address and the clipboard. */
export const AuthenticationPage = AuthenticationPageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(
      Layer.mergeAll(GetOidcSettings.layer, SaveOidc.layer, SetOidcOnly.layer).pipe(
        Layer.provide(OidcApi.layer),
      ),
      GetProfile.layer.pipe(Layer.provide(ProfileApi.layer)),
    ),
  ),
);
