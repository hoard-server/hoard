import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { OidcSettings } from "../../../domain/Oidc.ts";
import { OidcApi } from "../services/OidcApi.ts";

/** The OIDC settings, and how this admin stands with them. */
export class GetOidcSettings extends Query.Service<GetOidcSettings>()("oidc/GetOidcSettings", {
  args: {},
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
