/** Who the admin is: the picture, the username, and the name and email they may change. */
import type { Profile } from "../../../domain/Profile.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button, buttonClass } from "../../../ui/IconButton.ts";
import { icon } from "../../../ui/icons.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, HINT, INPUT } from "../../../ui/tokens.ts";
import { formatDateTime } from "../../shared/format.ts";
import { SettingsNotice } from "../../settings/components/model.ts";
import { avatarImage } from "../avatar.ts";
import {
  type H,
  ProfileFormRef,
  ProfileMessage,
  type ProfileModel,
  ProfileValidation,
} from "../components/model.ts";

/** What of the card is being done. */
export interface IdentityBusy {
  readonly saving: boolean;
  readonly picture: boolean;
}

/** A label that looks like a button and opens the file picker. */
const pictureButton = (h: H, label: string, busy: boolean) =>
  h.label
    .class(
      `${buttonClass("icon-text")} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-emerald-600 dark:has-focus-visible:outline-emerald-400 has-disabled:cursor-progress has-disabled:opacity-50`,
    )
    .children(
      icon(h, busy ? "loading" : "upload", { size: "size-4.5", spin: busy }),
      label,
      h.input
        .class("sr-only")
        .attrs({ type: "file", accept: "image/*", disabled: busy ? "" : undefined })
        // Emptied after each choice, so the same file can be chosen again.
        .value("")
        .on("change", ({ files }) => ProfileMessage.ChosePicture({ files })),
    );

/** The card. */
export const identityCard = (h: H, profile: Profile, model: ProfileModel, busy: IdentityBusy) => {
  const { fields } = ProfileValidation.validate(model.form);
  const readonly = busy.saving ? "" : undefined;
  return h.section
    .key("identity")
    .class(`${CARD} p-5`)
    .attr("aria-labelledby", h.id("identity"))
    .children(
      h.h2.class("text-base font-semibold").attr("id", h.id("identity")).children("About you"),
      h.div.class("mt-4 flex flex-wrap items-center gap-4").children(
        avatarImage(h, profile.avatar),
        h.div.class("min-w-0 flex-1 basis-48").children(
          h.p
            .class("flex flex-wrap items-center gap-2")
            .children(
              h.span
                .class("text-lg font-semibold break-all")
                .children(profile.displayName ?? profile.username),
              h.span
                .class(
                  "rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300",
                )
                .children("Admin"),
            ),
          h.p
            .class(`mt-0.5 ${HINT} wrap-anywhere`)
            .children(`${profile.username}, since ${formatDateTime(profile.createdAt)}`),
          h.div.class("mt-3 flex flex-wrap gap-2").children(
            pictureButton(
              h,
              profile.avatar === null ? "Upload picture" : "Change picture",
              busy.picture,
            ),
            profile.avatar === null
              ? null
              : button(h, {
                  kind: "icon",
                  tone: "danger",
                  label: "Remove picture",
                  icon: "remove",
                  disabled: busy.picture,
                  onClick: ProfileMessage.ClickedRemovePicture(),
                }),
          ),
        ),
      ),
      h.form
        .ref(ProfileFormRef)
        .class("mt-5 space-y-4")
        .attrs({ novalidate: "", "aria-labelledby": h.id("identity") })
        .on("submit", ProfileMessage.Submitted())
        .children(
          field(h, {
            name: "displayName",
            label: "Display name",
            hint: `Shown in place of ${profile.username}. You still sign in as ${profile.username}.`,
            error: firstError(fields.displayName),
            control: (wiring) =>
              h.input
                .class(INPUT)
                .attrs({
                  ...wiring,
                  name: "name",
                  type: "text",
                  autocomplete: "name",
                  enterkeyhint: "next",
                  readonly,
                })
                .value(fields.displayName.value)
                .on("input", ({ value }) => ProfileMessage.Changed({ name: "displayName", value }))
                .on("blur", ProfileMessage.LeftField({ name: "displayName" })),
          }),
          field(h, {
            name: "email",
            label: "Email",
            hint: "Kept on this server only. Hoard sends no mail.",
            error: firstError(fields.email),
            control: (wiring) =>
              h.input
                .class(INPUT)
                .attrs({
                  ...wiring,
                  name: "email",
                  type: "email",
                  autocomplete: "email",
                  spellcheck: "false",
                  enterkeyhint: "done",
                  readonly,
                })
                .value(fields.email.value)
                .on("input", ({ value }) => ProfileMessage.Changed({ name: "email", value }))
                .on("blur", ProfileMessage.LeftField({ name: "email" })),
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
            busyLabel: "Saving…",
            icon: "save",
            busy: busy.saving,
          }),
        ),
    );
};
