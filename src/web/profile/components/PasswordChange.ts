/** The Change password button and its dialog. */
import { Equal, Layer, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { PASSWORD } from "../../../domain/Auth.ts";
import { dialogActions, modalDialog } from "../../../ui/Dialog.ts";
import { field, firstError } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { HINT, INPUT } from "../../../ui/tokens.ts";
import { emptySecret, newPassword, Secret } from "../../setup/validation.ts";
import { ChangePassword } from "../commands.ts";
import { ProfileApi } from "../services/ProfileApi.ts";

/** Rules of the dialog's form. */
export const PasswordValidation = Validation.make(
  {
    current: { value: Secret, required: "Enter your current password" },
    next: newPassword,
    confirm: {
      value: Secret,
      required: "Repeat the new password",
      rules: [
        [(confirm, values) => Equal.equals(confirm, values.next), "The passwords do not match"],
      ],
    },
  },
  { mode: "onBlur" },
);

const FieldName = Schema.Literals(["current", "next", "confirm"]);
type FieldName = typeof FieldName.Type;

/** Facts the dialog reacts to. */
export const ChangeMessage = UiSchema.TaggedEnum({
  ClickedOpen: {},
  Closed: {},
  Changed: { name: FieldName, value: Secret },
  LeftField: { name: FieldName },
  ToggledShow: {},
  Submitted: {},
  Saved: {},
  Refused: { status: Schema.Finite, reason: Schema.String },
});

/** What the dialog tells the page. */
export const ChangeEvents = UiSchema.TaggedEnum({ Changed: {}, LostSession: {} });

const FormRef = Html.ref("ChangePasswordForm", "form");
const blank = PasswordValidation.init({
  current: emptySecret,
  next: emptySecret,
  confirm: emptySecret,
});
const closed = { open: false, form: blank, show: false, saving: false, error: null };

/** The button and the dialog, without their Layers, for tests. */
export const PasswordChangeNoDeps = Html.component({
  name: "PasswordChange",
  props: Schema.Struct({ username: Schema.String }),
  model: Schema.Struct({
    open: Schema.Boolean,
    form: PasswordValidation.State,
    show: Schema.Boolean,
    saving: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: ChangeMessage,
  events: ChangeEvents,
  // A typed password is never kept in history.
  restore: false,
}).make({
  init: () => closed,
  update: {
    ClickedOpen: ($) => $.set({ ...closed, open: true }),
    Closed: ($) => ($.model.open && !$.model.saving ? $.set(closed) : $.model),
    Changed: ($, { name, value }) =>
      $.evolve({ form: PasswordValidation.change(name, value), error: null }),
    LeftField: ($, { name }) => $.evolve({ form: PasswordValidation.blur(name) }),
    ToggledShow: ($) => $.evolve({ show: (show) => !show }),
    Submitted: ($) => {
      if ($.model.saving) return $.model;
      const form = PasswordValidation.submit($.model.form);
      return Option.match(PasswordValidation.validate(form).value, {
        onNone: () => $.evolve({ form: () => form }).run(FormFocusInvalid.make({ ref: FormRef })),
        onSome: ({ current, next }) =>
          $.evolve({ form: () => form, saving: true, error: null }).run(
            ChangePassword.make({ current, next }).pipe(
              Command.match({
                onSuccess: () => ChangeMessage.Saved(),
                onFailure: ({ status, reason }) => ChangeMessage.Refused({ status, reason }),
              }),
            ),
          ),
      });
    },
    Saved: ($) => $.set(closed).emit(ChangeEvents.Changed()),
    Refused: ($, { status, reason }) =>
      status === 401
        ? $.set(closed).emit(ChangeEvents.LostSession())
        : $.evolve({ saving: false, error: reason }),
  },
  view: (h, model) => {
    const busy = model.saving;
    const { fields } = PasswordValidation.validate(model.form);
    const input = (name: FieldName, autocomplete: string, enterkeyhint: string) =>
      h.input
        .class(INPUT)
        .attrs({
          name: `${name}-password`,
          type: model.show ? "text" : "password",
          required: "",
          autocomplete,
          autocapitalize: "none",
          autocorrect: "off",
          spellcheck: "false",
          enterkeyhint,
          readonly: busy ? "" : undefined,
        })
        .value(Redacted.value(fields[name].value))
        .on("input", ({ value }) => ChangeMessage.Changed({ name, value: Redacted.make(value) }))
        .on("blur", ChangeMessage.LeftField({ name }));
    return h.div.children(
      button(h, {
        kind: "icon-text",
        label: "Change password",
        icon: "edit",
        attrs: { "aria-haspopup": "dialog" },
        onClick: ChangeMessage.ClickedOpen(),
      }),
      modalDialog(h, {
        titleId: h.id("title"),
        title: "Change password",
        open: model.open,
        onClose: ChangeMessage.Closed(),
        describedBy: h.id("text"),
      }).children(
        h.p
          .class(`mt-1 ${HINT}`)
          .attr("id", h.id("text"))
          .children(
            "You stay signed in here, and are signed out everywhere else. API keys keep working.",
          ),
        h.form
          .ref(FormRef)
          .class("mt-4 space-y-4")
          .attrs({ novalidate: "", "aria-labelledby": h.id("title") })
          .on("submit", ChangeMessage.Submitted())
          .children(
            // Tells a password manager whose password this is.
            h.input
              .class("sr-only")
              .attrs({
                type: "text",
                name: "username",
                autocomplete: "username",
                readonly: "",
                tabindex: "-1",
                "aria-hidden": "true",
              })
              .value(h.props.username),
            field(h, {
              name: "current",
              label: "Current password",
              error: firstError(fields.current),
              control: (wiring) =>
                h.div.class("flex gap-2").children(
                  input("current", "current-password", "next").attrs({ ...wiring, autofocus: "" }),
                  button(h, {
                    kind: "icon",
                    label: "Show passwords",
                    icon: model.show ? "hide" : "show",
                    pressed: model.show,
                    onClick: ChangeMessage.ToggledShow(),
                  }),
                ),
            }),
            field(h, {
              name: "next",
              label: "New password",
              hint: `At least ${PASSWORD.minLength} characters.`,
              error: firstError(fields.next),
              control: (wiring) => input("next", "new-password", "next").attrs({ ...wiring }),
            }),
            field(h, {
              name: "confirm",
              label: "Repeat the new password",
              error: firstError(fields.confirm),
              control: (wiring) => input("confirm", "new-password", "done").attrs({ ...wiring }),
            }),
            liveRegion(h, "alert").children(
              model.error === null ? null : Notice(h, "danger").children(model.error),
            ),
            dialogActions(h, "pt-2").children(
              button(h, { kind: "text", label: "Cancel", onClick: ChangeMessage.Closed() }),
              button(h, {
                kind: "icon-text",
                tone: "primary",
                type: "submit",
                label: "Save password",
                busyLabel: "Saving…",
                icon: "save",
                busy,
              }),
            ),
          ),
      ),
    );
  },
});

/** The button and the dialog with their Layers. The root provides the Eden client. */
export const PasswordChange = PasswordChangeNoDeps.pipe(
  Component.provide(ChangePassword.layer.pipe(Layer.provide(ProfileApi.layer))),
);
