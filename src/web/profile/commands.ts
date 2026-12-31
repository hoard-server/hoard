/**
 * The profile's Commands. Each keeps its typed error; the page maps it to its
 * own messages with `Command.match`.
 */
import { Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

import { ApiError } from "../../domain/ApiError.ts";
import { Profile, ProfileChange } from "../../domain/Profile.ts";
import { GetOidcSettings } from "../authentication/queries/GetOidcSettings.ts";
import { Leave } from "../shared/Leave.ts";
import { GetProfile } from "./queries/GetProfile.ts";
import { Pictures } from "./services/Pictures.ts";
import { ProfileApi } from "./services/ProfileApi.ts";

const Secret = Schema.Redacted(Schema.String);

/** Saves the name and the email. */
export class SaveProfile extends Command.Service<SaveProfile>()("profile/SaveProfile", {
  args: { change: ProfileChange },
  success: Profile,
  error: ApiError,
  invalidates: () => [GetProfile],
}) {
  /** Runs through {@link ProfileApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ProfileApi;
      return ({ change }) => api.save(change);
    }),
  );
}

/** Shrinks a picture in the browser and stores it. */
export class SetAvatar extends Command.Service<SetAvatar>()("profile/SetAvatar", {
  args: { file: Schema.instanceOf(File) },
  success: Profile,
  error: ApiError,
  invalidates: () => [GetProfile],
}) {
  /** Runs through {@link Pictures} and {@link ProfileApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ProfileApi;
      const pictures = yield* Pictures;
      return ({ file }) =>
        pictures.square(file).pipe(
          Effect.mapError(
            () =>
              new ApiError({
                status: 422,
                reason: "This browser can't read that file as a picture. Try a PNG or JPEG file.",
              }),
          ),
          Effect.flatMap(api.setAvatar),
        );
    }),
  );
}

/** Removes the picture. */
export class RemoveAvatar extends Command.Service<RemoveAvatar>()("profile/RemoveAvatar", {
  success: Profile,
  error: ApiError,
  invalidates: () => [GetProfile],
}) {
  /** Runs through {@link ProfileApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ProfileApi;
      return () => api.setAvatar(null);
    }),
  );
}

/** Sets a new password. */
export class ChangePassword extends Command.Service<ChangePassword>()("profile/ChangePassword", {
  args: { current: Secret, next: Secret },
  success: Profile,
  error: ApiError,
  invalidates: () => [GetProfile],
}) {
  /** Runs through {@link ProfileApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ProfileApi;
      return ({ current, next }) => api.changePassword(current, next);
    }),
  );
}

/** Leaves for the provider, to link the account. */
export class StartLink extends Command.Service<StartLink>()("profile/StartLink", {
  args: { password: Secret },
  error: ApiError,
}) {
  /** Runs through {@link ProfileApi} and {@link Leave}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ProfileApi;
      const leave = yield* Leave;
      return ({ password }) => api.startLink(password).pipe(Effect.flatMap(leave.to));
    }),
  );
}

/** Removes the link to the provider. */
export class Unlink extends Command.Service<Unlink>()("profile/Unlink", {
  args: { password: Secret },
  error: ApiError,
  invalidates: () => [GetProfile, GetOidcSettings],
}) {
  /** Runs through {@link ProfileApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ProfileApi;
      return ({ password }) => api.unlink(password);
    }),
  );
}

/** Every Command of the profile page. */
export const profileCommands = Layer.mergeAll(
  SaveProfile.layer,
  SetAvatar.layer,
  RemoveAvatar.layer,
  StartLink.layer,
  Unlink.layer,
);
