import { Context, Effect, Layer, Redacted } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { Profile, ProfileChange } from "../../../domain/Profile.ts";
import { formatDuration } from "../../shared/format.ts";
import { type Explain, request } from "../../shared/request.ts";

/**
 * What a refusal means where a password was asked for. A wrong one, and too many of them, are
 * 403 and 429, so {@link aboutPassword} tells them from the rest.
 */
export const explainPassword: Explain = ({ status, error, detail, retryAfterSeconds }) => {
  if (error === "WrongPassword") return "That is not your password. Try again.";
  if (status === 429) {
    return retryAfterSeconds === null
      ? "The server is busy right now. Try again in a moment."
      : `Too many wrong passwords. Try again in ${formatDuration(retryAfterSeconds, "en")}.`;
  }
  // The server's own words say what to put right.
  return status === 409 || status === 422 || status === 502 ? detail : null;
};

/** Whether a refusal is about the password, so the dialog that asked for it says so. */
export const aboutPassword = (status: number): boolean => status === 403 || status === 429;

const explain: Explain = ({ status, detail }) => (status === 422 ? detail : null);

/** The server's profile routes, for the signed-in admin's own account. */
export class ProfileApi extends Context.Service<
  ProfileApi,
  {
    readonly get: Effect.Effect<Profile, ApiError>;
    save(change: ProfileChange): Effect.Effect<Profile, ApiError>;
    /** Ends every other session of this admin. */
    changePassword(
      current: Redacted.Redacted<string>,
      next: Redacted.Redacted<string>,
    ): Effect.Effect<Profile, ApiError>;
    /** @param picture - A PNG, JPEG or WebP file in Base64; `null` removes it. */
    setAvatar(picture: string | null): Effect.Effect<Profile, ApiError>;
    /** Begins linking the account; answers where the browser goes. */
    startLink(password: Redacted.Redacted<string>): Effect.Effect<string, ApiError>;
    unlink(password: Redacted.Redacted<string>): Effect.Effect<void, ApiError>;
  }
>()("hoard/web/ProfileApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    ProfileApi,
    Effect.gen(function* () {
      const { api } = yield* ApiClient;
      return {
        get: request(() => api.profile.get()),
        save: (change) => request(() => api.profile.patch({ ...change }), explain),
        changePassword: (current, next) =>
          request(
            () =>
              api.profile.password.post({
                current: Redacted.value(current),
                next: Redacted.value(next),
              }),
            explainPassword,
          ),
        setAvatar: (picture) =>
          picture === null
            ? request(() => api.profile.avatar.delete())
            : request(() => api.profile.avatar.put({ picture }), explain),
        startLink: (password) =>
          request(
            () => api.profile.oidc.post({ password: Redacted.value(password) }),
            explainPassword,
          ).pipe(Effect.map(({ url }) => url)),
        unlink: (password) =>
          request(
            () => api.profile.oidc.unlink.post({ password: Redacted.value(password) }),
            explainPassword,
          ).pipe(Effect.asVoid),
      };
    }),
  );
}
