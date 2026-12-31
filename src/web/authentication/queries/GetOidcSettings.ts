import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { OidcSettings } from "../../../domain/Oidc.ts";
import { OidcApi } from "../services/OidcApi.ts";

/** The OIDC settings, and how this admin stands with them. */
export class GetOidcSettings extends Query.Service<GetOidcSettings>()("oidc/GetOidcSettings", {
  // The server answers for whoever is signed in. The name keeps apart what is remembered of two
  // admins who sign in one after the other in the same tab.
  args: { username: Schema.String },
  success: OidcSettings,
  error: ApiError,
  // A link made on the profile, or in another tab, changes what the page offers.
  staleTime: "5 seconds",
}) {
  /** Runs the query through {@link OidcApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OidcApi;
      return () => api.get;
    }),
  );
}
