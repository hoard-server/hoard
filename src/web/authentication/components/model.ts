/**
 * The Authentication page's Schemas and rules: its Model, messages and
 * events. Their own module, so the cards draw with them without importing the
 * page.
 */
import { Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { OidcSettings } from "../../../domain/Oidc.ts";
import { SettingsNotice } from "../../settings/components/model.ts";

const Secret = Schema.Redacted(Schema.String);

/** The provider as it is typed. */
export const Draft = Schema.Struct({
  enabled: Schema.Boolean,
  issuer: Schema.String,
  clientId: Schema.String,
  /** Empty keeps the stored one: it is never shown again. */
  clientSecret: Secret,
  /** Forget the stored secret, for a client that has none. */
  dropSecret: Schema.Boolean,
  buttonText: Schema.String,
});

/** Decoded form of {@link Draft}. */
export type Draft = typeof Draft.Type;

/** The fields that can be wrong. */
export const DraftField = Schema.Literals(["issuer", "clientId"]);

/** Decoded form of {@link DraftField}. */
export type DraftField = typeof DraftField.Type;

/** What is wrong with each field. */
export type DraftErrors = Readonly<Record<DraftField, string | null>>;

/** Nothing is wrong. */
export const NO_ERRORS: DraftErrors = { issuer: null, clientId: null };

/** What is wrong with a draft; the server applies the same rules. While off, nothing has to be there. */
export const draftErrors = ({ enabled, issuer, clientId }: Draft): DraftErrors => {
  const address = issuer.trim();
  const { protocol } = URL.parse(address) ?? { protocol: null };
  return {
    issuer:
      address === "" && !enabled
        ? null
        : protocol === "https:" || protocol === "http:"
          ? null
          : "Enter the provider's address, such as https://auth.example.org",
    clientId: enabled && clientId.trim() === "" ? "Enter the client ID" : null,
  };
};

/** The stored settings as a draft. */
export const draftOf = (settings: OidcSettings): Draft => ({
  enabled: settings.enabled,
  issuer: settings.issuer,
  clientId: settings.clientId,
  clientSecret: Redacted.make(""),
  dropSecret: false,
  buttonText: settings.buttonText,
});

/** What the password is asked for. */
export const Asking = Schema.Literals(["save", "only", "passwords"]);

/** Facts the page reacts to. */
export const AuthMessage = UiSchema.TaggedEnum({
  /** The settings arrived: an untouched form follows them; an edited one stays. */
  Loaded: { settings: OidcSettings },
  /** Something was typed or chosen: these are the parts that are new. */
  Changed: {
    enabled: Schema.optionalKey(Schema.Boolean),
    issuer: Schema.optionalKey(Schema.String),
    clientId: Schema.optionalKey(Schema.String),
    clientSecret: Schema.optionalKey(Secret),
    dropSecret: Schema.optionalKey(Schema.Boolean),
    buttonText: Schema.optionalKey(Schema.String),
  },
  /** The address this dashboard is open at. */
  ReadAddress: { address: Schema.String },
  LeftField: { name: DraftField },
  ToggledShowSecret: {},
  FocusedField: {},
  Submitted: {},
  ClickedOnly: {},
  ClickedAllowPasswords: {},
  ClosedPrompt: {},
  Confirmed: { password: Secret },
  Saved: { settings: OidcSettings },
  SetOnly: { settings: OidcSettings },
  Refused: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** Decoded form of {@link AuthMessage}. */
export type AuthMessage = typeof AuthMessage.Type;

/** What the page tells its parent. */
export const AuthEvents = UiSchema.TaggedEnum({ LostSession: {}, OpenedNavigation: {} });

/** The page's Model. The settings live in their query; this is the form and the questions. */
export const AuthModel = Schema.Struct({
  /** Where this dashboard is open; `null` for the moment before it is read. */
  address: Schema.NullOr(Schema.String),
  draft: Draft,
  /** A person changed the form, so what the server says does not replace it. */
  edited: Schema.Boolean,
  errors: Schema.Struct({
    issuer: Schema.NullOr(Schema.String),
    clientId: Schema.NullOr(Schema.String),
  }),
  showSecret: Schema.Boolean,
  asking: Schema.NullOr(Asking),
  /** Why the password was refused. */
  promptError: Schema.NullOr(Schema.String),
  /** What the last save came to. */
  notice: SettingsNotice,
  /** What turning passwords off or on came to. */
  onlyNotice: SettingsNotice,
});

/** Decoded form of {@link AuthModel}. */
export type AuthModel = typeof AuthModel.Type;

/** The page's view builder, typed by its messages. */
export type H = Html.H<AuthMessage>;

/** The fields that can be wrong, to focus the first that is. */
export const DraftFieldRef = Html.ref("OidcField", "input");
