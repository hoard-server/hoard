/**
 * Asks a signed-in admin for their password before something that decides who
 * can sign in. The page that asks does the work: it gets the password with
 * `Confirmed`, keeps the dialog open and busy meanwhile, and says there what
 * was wrong with it.
 */
import { Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FormFocusInvalid } from "effect/ui/kit";

import { dialogActions, modalDialog } from "../../ui/Dialog.ts";
import { field } from "../../ui/form.ts";
import { button } from "../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../ui/Notice.ts";
import { HINT, INPUT } from "../../ui/tokens.ts";

const Secret = Schema.Redacted(Schema.String);
const nothing = Redacted.make("");

/** Facts the dialog reacts to. */
export const PasswordMessage = UiSchema.TaggedEnum({
  Changed: { value: Secret },
  ToggledShow: {},
  Submitted: {},
  Closed: {},
});

/** What the dialog tells its page. */
export const PasswordEvents = UiSchema.TaggedEnum({ Confirmed: { password: Secret }, Closed: {} });

/** What to ask for. */
export const PasswordProps = Schema.Struct({
  open: Schema.Boolean,
  title: Schema.String,
  /** What will happen. */
  text: Schema.String,
  /** What the going-ahead button says, such as `Save`. */
  confirm: Schema.String,
  /** Whose password: password managers fill in the right one. */
  username: Schema.String,
  /** The page is doing it. */
  busy: Schema.Boolean,
  /** Why the server refused the password; `null` while it did not. */
  error: Schema.NullOr(Schema.String),
});

const FormRef = Html.ref("PasswordForm", "form");

/** The dialog. It stays in the page while closed, holding no password. */
export const PasswordDialog = Html.component({
  name: "PasswordDialog",
  props: PasswordProps,
  model: Schema.Struct({ password: Secret, show: Schema.Boolean, missing: Schema.Boolean }),
  message: PasswordMessage,
  events: PasswordEvents,
  // A typed password is never kept in history.
  restore: false,
}).make({
  init: () => ({ password: nothing, show: false, missing: false }),
  update: {
    Changed: ($, { value }) => $.evolve({ password: () => value, missing: false }),
    ToggledShow: ($) => $.evolve({ show: (show) => !show }),
    // The field is emptied as the password leaves: a wrong one is typed again, not mended.
    Submitted: ($) => {
      if ($.props.busy) return $.model;
      const { password } = $.model;
      return Redacted.value(password) === ""
        ? $.evolve({ missing: true }).run(FormFocusInvalid.make({ ref: FormRef }))
        : $.evolve({ password: () => nothing, show: false, missing: false }).emit(
            PasswordEvents.Confirmed({ password }),
          );
    },
    // What was sent cannot be taken back, so the dialog stays until its answer.
    Closed: ($) =>
      $.props.open && !$.props.busy
        ? $.evolve({ password: () => nothing, show: false, missing: false }).emit(
            PasswordEvents.Closed(),
          )
        : $.model,
  },
  view: (h, model) => {
    const { open, title, text, confirm, username, busy, error } = h.props;
    return modalDialog(h, {
      titleId: h.id("title"),
      title,
      open,
      onClose: PasswordMessage.Closed(),
      describedBy: h.id("text"),
    }).children(
      h.p.class(`mt-1 ${HINT}`).attr("id", h.id("text")).children(text),
      h.form
        .ref(FormRef)
        .class("mt-4 space-y-4")
        .attrs({ novalidate: "", "aria-labelledby": h.id("title") })
        .on("submit", PasswordMessage.Submitted())
        .children(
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
            .value(username),
          field(h, {
            name: "password",
            label: "Your password",
            error: model.missing ? "Enter your password" : null,
            control: (wiring) =>
              h.div.class("flex gap-2").children(
                h.input
                  .class(INPUT)
                  .attrs({
                    ...wiring,
                    name: "password",
                    type: model.show ? "text" : "password",
                    required: "",
                    autocomplete: "current-password",
                    autocapitalize: "none",
                    autocorrect: "off",
                    spellcheck: "false",
                    enterkeyhint: "go",
                    autofocus: "",
                    readonly: busy ? "" : undefined,
                  })
                  .value(Redacted.value(model.password))
                  .on("input", ({ value }) =>
                    PasswordMessage.Changed({ value: Redacted.make(value) }),
                  ),
                button(h, {
                  kind: "icon",
                  label: "Show password",
                  icon: model.show ? "hide" : "show",
                  pressed: model.show,
                  onClick: PasswordMessage.ToggledShow(),
                }),
              ),
          }),
          liveRegion(h, "alert").children(
            error === null || busy ? null : Notice(h, "danger").children(error),
          ),
          dialogActions(h, "pt-2").children(
            button(h, { kind: "text", label: "Cancel", onClick: PasswordMessage.Closed() }),
            button(h, {
              kind: "icon-text",
              tone: "primary",
              type: "submit",
              label: confirm,
              busyLabel: "One moment…",
              icon: "verified",
              busy,
            }),
          ),
        ),
    );
  },
});
