import { AsyncResult } from "effect/reactivity";
import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { JobSpeed } from "../../../domain/Job.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** How often an open graph asks the server again. */
const POLL_INTERVAL = "2 seconds";

/**
 * How fast one job downloaded, from its start. It polls while the Speed tab
 * shows it, and stops once the job is gone or the sign-in has ended.
 */
export class GetJobSpeed extends Query.Service<GetJobSpeed>()("downloads/GetJobSpeed", {
  args: { id: Schema.String },
  success: JobSpeed,
  error: ApiError,
  staleTime: "1 second",
  refetchInterval: (result) =>
    Option.exists(AsyncResult.error(result), ({ status }) => status === 401 || status === 404)
      ? undefined
      : POLL_INTERVAL,
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id }) => api.speed(id);
    }),
  );
}
