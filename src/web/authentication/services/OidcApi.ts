import { Context, Effect, Layer, Redacted } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { OidcChange, OidcSettings } from "../../../domain/Oidc.ts";
import { explainPassword } from "../../profile/services/ProfileApi.ts";
import { request } from "../../shared/request.ts";

/** The server's OIDC settings, for the signed-in admin. */
export class OidcApi extends Context.Service<
  OidcApi,
  {
    readonly get: Effect.Effect<OidcSettings, ApiError>;
    save(
      change: OidcChange,
      password: Redacted.Redacted<string>,
    ): Effect.Effect<OidcSettings, ApiError>;
    /** Turns usernames and passwords off, or on again. */
    setOnly(
      only: boolean,
      password: Redacted.Redacted<string>,
    ): Effect.Effect<OidcSettings, ApiError>;
  }
>()("hoard/web/OidcApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    OidcApi,
    Effect.gen(function* () {
      const { api } = yield* ApiClient;
      return {
        get: request(() => api.settings.oidc.get()),
        save: (change, password) =>
          request(
            () => api.settings.oidc.put({ ...change, password: Redacted.value(password) }),
            explainPassword,
          ),
        setOnly: (only, password) =>
          request(
            () => api.settings.oidc.only.put({ only, password: Redacted.value(password) }),
            explainPassword,
          ),
      };
    }),
  );
}
