/** The profile page: who the signed-in admin is, and how they sign in. */
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import type { Profile } from "../../../domain/Profile.ts";
import { Notice } from "../../../ui/Notice.ts";
import { oidcProblemText } from "../../session/oidcProblem.ts";
import { SettingsNotice } from "../../settings/components/model.ts";
import { PasswordDialog } from "../../shared/PasswordDialog.ts";
import { waiting } from "../../shared/parts.ts";
import { isSignedOut } from "../../shared/request.ts";
import { pageHeader, panel } from "../../shell/Panel.ts";
import {
  profileCommands,
  RemoveAvatar,
  SaveProfile,
  SetAvatar,
  StartLink,
  Unlink,
} from "../commands.ts";
import { GetProfile } from "../queries/GetProfile.ts";
import { aboutPassword, ProfileApi } from "../services/ProfileApi.ts";
import { identityCard } from "../views/IdentityCard.ts";
import { signInCard } from "../views/SignInCard.ts";
import {
  Asking,
  ProfileEvents,
  ProfileFormRef,
  ProfileMessage,
  ProfileModel,
  ProfileValidation,
} from "./model.ts";

/** What each question says. */
const PROMPT: Readonly<
  Record<typeof Asking.Type, { title: string; text: string; confirm: string }>
> = {
  link: {
    title: "Link your account",
    text: "Enter your Hoard password. Then you sign in at the provider, and come back here.",
    confirm: "Go to the provider",
  },
  unlink: {
    title: "Unlink your account?",
    text: "You will sign in with your username and password only. You can link it again at any time.",
    confirm: "Unlink",
  },
};

const formOf = ({ displayName, email }: Profile) =>
  ProfileValidation.init({ displayName: displayName ?? "", email: email ?? "" });

/** The page, without its Layers, for tests. */
export const ProfilePageNoDeps = Html.component({
  name: "Profile",
  props: Schema.Struct({
    /** Who is signed in. */
    username: Schema.String,
    /** What a link that was begun came to: `linked`, or a problem; `null` otherwise. */
    outcome: Schema.NullOr(Schema.String),
  }),
  model: ProfileModel,
  message: ProfileMessage,
  events: ProfileEvents,
  restore: false,
  queries: {
    profile: {
      query: GetProfile,
      args: ({ props }) => ({ username: props.username }),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? ProfileMessage.Loaded({ profile: result.value })
          : Option.exists(AsyncResult.error(result), isSignedOut)
            ? ProfileMessage.LostSession()
            : undefined,
    },
  },
}).make({
  init: ($) => ({
    form: ProfileValidation.init({ displayName: "", email: "" }),
    edited: false,
    saving: false,
    notice: SettingsNotice.Idle(),
    asking: null,
    promptError: null,
    linkNotice:
      $.props.outcome === null
        ? SettingsNotice.Idle()
        : $.props.outcome === "linked"
          ? SettingsNotice.Done({ text: "Linked. You can sign in with OIDC now." })
          : SettingsNotice.Refused({ reason: oidcProblemText($.props.outcome) }),
  }),
  update: {
    Loaded: ($, { profile }) =>
      $.model.edited ? $.model : $.evolve({ form: () => formOf(profile) }),
    Changed: ($, { name, value }) =>
      $.evolve({
        form: ProfileValidation.change(name, value),
        edited: true,
        notice: () => SettingsNotice.Idle(),
      }),
    LeftField: ($, { name }) => $.evolve({ form: ProfileValidation.blur(name) }),
    Submitted: ($) => {
      if ($.model.saving) return $.model;
      const form = ProfileValidation.submit($.model.form);
      return Option.match(ProfileValidation.validate(form).value, {
        onNone: () =>
          $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: ProfileFormRef })),
        onSome: (change) =>
          $.evolve({ form: () => form, saving: true, notice: () => SettingsNotice.Idle() }).run(
            SaveProfile.make({ change }).pipe(
              Command.match({
                onSuccess: (profile) => ProfileMessage.Saved({ profile }),
                onFailure: ({ status, reason }) => ProfileMessage.Refused({ status, reason }),
              }),
            ),
          ),
      });
    },
    // The fields are locked while it is saved, so the form is what was sent.
    Saved: ($, { profile }) =>
      $.evolve({
        form: () => formOf(profile),
        edited: false,
        saving: false,
        notice: () => SettingsNotice.Done({ text: "Saved." }),
      }),
    Refused: ($, { status, reason }) =>
      status === 401
        ? $.emit(ProfileEvents.LostSession())
        : $.evolve({ saving: false, notice: () => SettingsNotice.Refused({ reason }) }),
    ChosePicture: ($, { files: [file] }) =>
      file === undefined
        ? $.model
        : $.evolve({ notice: () => SettingsNotice.Idle() }).run(
            SetAvatar.make({ file }).pipe(
              Command.match({
                onSuccess: () => ProfileMessage.SavedPicture({ text: "Your picture is saved." }),
                onFailure: ({ status, reason }) =>
                  ProfileMessage.RefusedPicture({ status, reason }),
              }),
            ),
          ),
    ClickedRemovePicture: ($) =>
      $.evolve({ notice: () => SettingsNotice.Idle() }).run(
        RemoveAvatar.make().pipe(
          Command.match({
            onSuccess: () => ProfileMessage.SavedPicture({ text: "Your picture is removed." }),
            onFailure: ({ status, reason }) => ProfileMessage.RefusedPicture({ status, reason }),
          }),
        ),
      ),
    SavedPicture: ($, { text }) => $.evolve({ notice: () => SettingsNotice.Done({ text }) }),
    RefusedPicture: ($, { status, reason }) =>
      status === 401
        ? $.emit(ProfileEvents.LostSession())
        : $.evolve({ notice: () => SettingsNotice.Refused({ reason }) }),
    ChangedPassword: ($) =>
      $.evolve({
        linkNotice: () => SettingsNotice.Done({ text: "Your password is changed." }),
      }),
    ClickedLink: ($) =>
      $.evolve({ asking: "link", promptError: null, linkNotice: () => SettingsNotice.Idle() }),
    ClickedUnlink: ($) =>
      $.evolve({ asking: "unlink", promptError: null, linkNotice: () => SettingsNotice.Idle() }),
    ClosedPrompt: ($) => $.evolve({ asking: null, promptError: null }),
    Confirmed: ($, { password }) => {
      const failed = ({ status, reason }: { readonly status: number; readonly reason: string }) =>
        ProfileMessage.RefusedLink({ status, reason });
      const asked = $.evolve({ promptError: null });
      return $.model.asking === "unlink"
        ? asked.run(
            Unlink.make({ password }).pipe(
              Command.match({ onSuccess: () => ProfileMessage.Unlinked(), onFailure: failed }),
            ),
          )
        : asked.run(
            StartLink.make({ password }).pipe(
              Command.match({ onSuccess: () => ProfileMessage.Left(), onFailure: failed }),
            ),
          );
    },
    Left: ($) => $.evolve({ asking: null }),
    Unlinked: ($) =>
      $.evolve({
        asking: null,
        linkNotice: () => SettingsNotice.Done({ text: "Unlinked." }),
      }),
    RefusedLink: ($, { status, reason }) =>
      status === 401
        ? $.evolve({ asking: null }).emit(ProfileEvents.LostSession())
        : aboutPassword(status)
          ? $.evolve({ promptError: reason })
          : $.evolve({ asking: null, linkNotice: () => SettingsNotice.Refused({ reason }) }),
    LostSession: ($) => $.emit(ProfileEvents.LostSession()),
    ClickedOpenNavigation: ($) => $.emit(ProfileEvents.OpenedNavigation()),
  },
  head: () => [Head.title("Profile")],
  view: (h, model) => {
    const profile = Option.getOrNull(AsyncResult.value(h.queries.profile));
    const problem = Option.getOrNull(AsyncResult.error(h.queries.profile));
    const prompt = PROMPT[model.asking ?? "link"];
    return panel(
      h,
      pageHeader(h, {
        openNavigation: ProfileMessage.ClickedOpenNavigation(),
        title: "Profile",
        summary: "Your name and picture, and how you sign in to this dashboard.",
      }),
      h.div
        .class("list-scroller")
        .attrs({ role: "region", "aria-label": "Profile", tabindex: "0" })
        .children(
          h.div.class("settings-grid settings-halves").children(
            problem === null
              ? null
              : Notice(h, "danger", { announce: true }).key("problem").children(problem.reason),
            profile === null
              ? problem === null
                ? waiting(h, "Loading your profile…")
                : null
              : [
                  identityCard(h, profile, model, {
                    saving: model.saving,
                    picture: h.isRunning(SetAvatar) || h.isRunning(RemoveAvatar),
                  }),
                  signInCard(h, profile, model),
                ],
          ),
        ),
      PasswordDialog(h, {
        key: "prompt",
        props: {
          ...prompt,
          open: model.asking !== null,
          username: profile?.username ?? "",
          busy: h.isRunning(StartLink) || h.isRunning(Unlink),
          error: model.promptError,
        },
        onEmit: {
          Confirmed: ({ password }) => ProfileMessage.Confirmed({ password }),
          Closed: () => ProfileMessage.ClosedPrompt(),
        },
      }),
    );
  },
});

/** The page with its Layers. The root provides the Eden client, the pictures and the way out. */
export const ProfilePage = ProfilePageNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetProfile.layer, profileCommands).pipe(Layer.provide(ProfileApi.layer)),
  ),
);
