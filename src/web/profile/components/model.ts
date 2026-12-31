/**
 * The profile page's Schemas: its Model, messages and events. Their own
 * module, so the cards draw with them without importing the page.
 */
import { Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";
import { Html } from "effect/ui/html";

import { displayNameProblem, emailProblem, PROFILE, Profile } from "../../../domain/Profile.ts";
import { SettingsNotice } from "../../settings/components/model.ts";

const Secret = Schema.Redacted(Schema.String);

/** Rules of the name and email; the server applies the same ones. */
export const ProfileValidation = Validation.make(
  {
    displayName: {
      rules: [
        [
          (name) => displayNameProblem(name) === null,
          `Use at most ${PROFILE.nameLength} letters, digits and spaces`,
        ],
      ],
    },
    email: {
      rules: [
        [
          (email) => emailProblem(email) === null,
          "Enter an email address, such as name@example.org",
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

/** Root of the form, to focus its first invalid field. */
export const ProfileFormRef = Html.ref("ProfileForm", "form");

/** The two typed fields. */
export const ProfileField = Schema.Literals(["displayName", "email"]);

/** What the password is asked for. */
export const Asking = Schema.Literals(["link", "unlink"]);

/** Facts the profile page reacts to. */
export const ProfileMessage = UiSchema.TaggedEnum({
  /** The profile arrived: an untouched form follows it; an edited one stays. */
  Loaded: { profile: Profile },
  Changed: { name: ProfileField, value: Schema.String },
  LeftField: { name: ProfileField },
  Submitted: {},
  Saved: { profile: Profile },
  Refused: { status: Schema.Finite, reason: Schema.String },
  ChosePicture: { files: Schema.Array(Schema.instanceOf(File)) },
  ClickedRemovePicture: {},
  SavedPicture: { text: Schema.String },
  RefusedPicture: { status: Schema.Finite, reason: Schema.String },
  ChangedPassword: {},
  ClickedLink: {},
  ClickedUnlink: {},
  ClosedPrompt: {},
  Confirmed: { password: Secret },
  /** The browser is on its way to the provider. */
  Left: {},
  Unlinked: {},
  RefusedLink: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** Decoded form of {@link ProfileMessage}. */
export type ProfileMessage = typeof ProfileMessage.Type;

/** What the page tells its parent. */
export const ProfileEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** The page's Model. The profile lives in its query; this is the form and the questions. */
export const ProfileModel = Schema.Struct({
  form: ProfileValidation.State,
  /** A person changed the form, so what the server says does not replace it. */
  edited: Schema.Boolean,
  saving: Schema.Boolean,
  /** What the last save of the form or the picture came to. */
  notice: SettingsNotice,
  asking: Schema.NullOr(Asking),
  /** Why the password was refused. */
  promptError: Schema.NullOr(Schema.String),
  /** What the last link or unlink came to. */
  linkNotice: SettingsNotice,
});

/** Decoded form of {@link ProfileModel}. */
export type ProfileModel = typeof ProfileModel.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<ProfileMessage>;
