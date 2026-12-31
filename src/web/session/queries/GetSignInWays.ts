import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { SessionApi, SignInWays } from "../services/SessionApi.ts";

/** How people can sign in: what the sign-in form offers. */
export class GetSignInWays extends Query.Service<GetSignInWays>()("session/GetSignInWays", {
  args: {},
  success: SignInWays,
  error: ApiError,
  // Another admin may change it at any time; asked again each time the form comes up.
  staleTime: "5 seconds",
}) {
  /** Runs the query through {@link SessionApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SessionApi;
      return () => api.ways;
    }),
  );
}
