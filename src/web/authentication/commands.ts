/** The Authentication page's Commands; both need the admin's password. */
import { Effect, Redacted, Schema } from "effect";
import { Command } from "effect/ui";

import { ApiError } from "../../domain/ApiError.ts";
import { OidcSettings } from "../../domain/Oidc.ts";
import { GetProfile } from "../profile/queries/GetProfile.ts";
import { GetOidcSettings } from "./queries/GetOidcSettings.ts";
import { OidcApi } from "./services/OidcApi.ts";

const Secret = Schema.Redacted(Schema.String);

/** Saves the provider. */
export class SaveOidc extends Command.Service<SaveOidc>()("oidc/SaveOidc", {
  args: {
    enabled: Schema.Boolean,
    issuer: Schema.String,
    clientId: Schema.String,
    /** `undefined` keeps the stored one; `null` removes it. */
    clientSecret: Schema.UndefinedOr(Schema.NullOr(Secret)),
    buttonText: Schema.String,
    password: Secret,
  },
  success: OidcSettings,
  error: ApiError,
  invalidates: () => [GetOidcSettings, GetProfile],
}) {
  /** Runs through {@link OidcApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OidcApi;
      return ({ password, clientSecret, enabled, issuer, clientId, buttonText }) =>
        api.save(
          {
            enabled,
            issuer,
            clientId,
            buttonText,
            ...(clientSecret === undefined
              ? {}
              : { clientSecret: clientSecret && Redacted.value(clientSecret) }),
          },
          password,
        );
    }),
  );
}

/** Turns usernames and passwords off, or on again. */
export class SetOidcOnly extends Command.Service<SetOidcOnly>()("oidc/SetOidcOnly", {
  args: { only: Schema.Boolean, password: Secret },
  success: OidcSettings,
  error: ApiError,
  invalidates: () => [GetOidcSettings, GetProfile],
}) {
  /** Runs through {@link OidcApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OidcApi;
      return ({ only, password }) => api.setOnly(only, password);
    }),
  );
}
