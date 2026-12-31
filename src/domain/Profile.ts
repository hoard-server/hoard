import { Schema } from "effect";

/** Bounds of a profile. */
export const PROFILE = {
  /** Characters of a display name. */
  nameLength: 64,
  /** The longest address mail can carry. */
  emailLength: 254,
  /** A picture as it is stored. The dashboard shrinks one to {@link PROFILE.avatarPixels} first. */
  avatarBytes: 256 * 1024,
  /** The width and height the dashboard makes of a picture. */
  avatarPixels: 256,
} as const;

/** Who an admin is at the OIDC provider. */
export const OidcLink = Schema.Struct({
  /** The email or name the provider gave, for display. */
  label: Schema.String,
  issuer: Schema.String,
  /** ISO 8601. */
  linkedAt: Schema.String,
  /** It was last used with the provider and client set now. Otherwise it may sign nobody in. */
  current: Schema.Boolean,
});

/** Decoded form of {@link OidcLink}. */
export type OidcLink = typeof OidcLink.Type;

/** The signed-in admin's own account: `GET /api/profile`. */
export const Profile = Schema.Struct({
  username: Schema.String,
  /** Shown in place of the username; `null` until one is set. */
  displayName: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  /** Changes with the picture, which `GET /api/profile/avatar` answers; `null` without one. */
  avatar: Schema.NullOr(Schema.String),
  /** ISO 8601. */
  createdAt: Schema.String,
  /** ISO 8601: the last password change. */
  passwordSetAt: Schema.String,
  /** The provider's button text while an account can be linked; `null` while OIDC is off. */
  oidc: Schema.NullOr(Schema.String),
  link: Schema.NullOr(OidcLink),
  /** False while signing in works with OIDC only. */
  passwords: Schema.Boolean,
});

/** Decoded form of {@link Profile}. */
export type Profile = typeof Profile.Type;

/** What a person writes of their profile; an empty text removes it. */
export const ProfileChange = Schema.Struct({
  displayName: Schema.String,
  email: Schema.String,
});

/** Decoded form of {@link ProfileChange}. */
export type ProfileChange = typeof ProfileChange.Type;

/** Why a display name cannot be used, or `null` when it can. Empty means none. */
export const displayNameProblem = (name: string): string | null => {
  const text = name.trim();
  if ([...text].length > PROFILE.nameLength) {
    return `Use at most ${PROFILE.nameLength} characters`;
  }
  return /\p{Cc}/u.test(text) ? "Use letters, digits and spaces" : null;
};

/** Why an email address cannot be used, or `null` when it can. Empty means none. */
export const emailProblem = (email: string): string | null => {
  const text = email.trim();
  if (text === "") return null;
  return text.length <= PROFILE.emailLength && /^[^\s@]+@[^\s@]+$/.test(text)
    ? null
    : "Enter an email address, such as name@example.org";
};

/** The profile or its picture was not accepted. `reason` is safe to show. */
export class ProfileRefused extends Schema.TaggedError<ProfileRefused>()("ProfileRefused", {
  reason: Schema.String,
}) {}

/** The current password given with a new one is wrong. */
export class WrongPassword extends Schema.TaggedError<WrongPassword>()("WrongPassword", {}) {}

/** The admin has no picture. */
export class NoAvatar extends Schema.TaggedError<NoAvatar>()("NoAvatar", {}) {}
