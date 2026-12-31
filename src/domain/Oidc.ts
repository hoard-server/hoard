import { Schema } from "effect";

/** What the sign-in button says until an admin writes something else. */
export const OIDC_BUTTON_TEXT = "Login With OIDC";

/** Bounds of the OIDC settings, in characters. */
export const OIDC_LIMITS = {
  issuer: 2048,
  clientId: 512,
  clientSecret: 4096,
  buttonText: 64,
} as const;

/** Where the provider sends the browser back to, on this server. */
export const OIDC_CALLBACK = "/api/oidc/callback";

/** Signing in with OIDC, as the Authentication page shows it: `GET /api/settings/oidc`. */
export const OidcSettings = Schema.Struct({
  enabled: Schema.Boolean,
  issuer: Schema.String,
  clientId: Schema.String,
  /** A client secret is stored; it is never sent back. */
  hasSecret: Schema.Boolean,
  /** The stored secret cannot be read with the server's own secret, so OIDC does not work. */
  secretLost: Schema.Boolean,
  buttonText: Schema.String,
  /** Somebody has signed in or linked with these settings. */
  worked: Schema.Boolean,
  /** The admin asking has linked their account to this provider. */
  linked: Schema.Boolean,
  /** How many other admins have not, and so could not sign in without passwords. */
  othersUnlinked: Schema.Finite,
  /** Signing in works with OIDC only: passwords are off. */
  only: Schema.Boolean,
});

/** Decoded form of {@link OidcSettings}. */
export type OidcSettings = typeof OidcSettings.Type;

/** What the Authentication page saves. */
export const OidcChange = Schema.Struct({
  enabled: Schema.Boolean,
  issuer: Schema.String,
  clientId: Schema.String,
  /** Left out keeps the stored one; `null` removes it, for a public client. */
  clientSecret: Schema.optionalKey(Schema.NullOr(Schema.String)),
  buttonText: Schema.String,
});

/** Decoded form of {@link OidcChange}. */
export type OidcChange = typeof OidcChange.Type;

/** Where the browser goes to sign in at the provider. */
export const OidcStart = Schema.Struct({ url: Schema.String });

/** Decoded form of {@link OidcStart}. */
export type OidcStart = typeof OidcStart.Type;

/** Why the way back from the provider ended without a sign-in or a link. */
export const OidcProblem = Schema.Literals([
  /** The person turned it down there. */
  "cancelled",
  /** It took too long, or was started in another browser. */
  "expired",
  /** Nobody here has linked that account. */
  "not-linked",
  /** Another admin has linked that account. */
  "taken",
  /** OIDC was turned off meanwhile. */
  "off",
  /** The provider's answer was not accepted; the log says why. */
  "failed",
]);

/** Decoded form of {@link OidcProblem}. */
export type OidcProblem = typeof OidcProblem.Type;

/** The settings were not accepted. `reason` is safe to show. */
export class OidcRefused extends Schema.TaggedError<OidcRefused>()("OidcRefused", {
  reason: Schema.String,
}) {}

/** The provider did not answer as one. `reason` is safe to show. */
export class OidcUnavailable extends Schema.TaggedError<OidcUnavailable>()("OidcUnavailable", {
  reason: Schema.String,
}) {}

/** Signing in with OIDC is off. */
export class OidcOff extends Schema.TaggedError<OidcOff>()("OidcOff", {}) {}

/** The link is the only way this admin can sign in. */
export class OidcNeeded extends Schema.TaggedError<OidcNeeded>()("OidcNeeded", {}) {}

/** Coming back from the provider ended without a sign-in or a link. */
export class OidcFailed extends Schema.TaggedError<OidcFailed>()("OidcFailed", {
  problem: OidcProblem,
  /** It was to link an account, so the profile says what went wrong. */
  linking: Schema.Boolean,
}) {}
