import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { Profile } from "../../../domain/Profile.ts";
import { ProfileApi } from "../services/ProfileApi.ts";

/** The signed-in admin's account. The sidebar shows its name and picture. */
export class GetProfile extends Query.Service<GetProfile>()("profile/GetProfile", {
  // The server answers for whoever is signed in. The name keeps apart what is remembered of two
  // admins who sign in one after the other in the same tab.
  args: { username: Schema.String },
  success: Profile,
  error: ApiError,
  staleTime: "1 minute",
}) {
  /** Runs the query through {@link ProfileApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* ProfileApi;
      return () => api.get;
    }),
  );
}
