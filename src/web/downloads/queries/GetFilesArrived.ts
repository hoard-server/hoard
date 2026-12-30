import { AsyncResult } from "effect/reactivity";
import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { FilesArrived } from "../../../domain/Torrent.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** How often shown files are asked how far they are. */
const POLL_INTERVAL = "2 seconds";

/**
 * How much of each file of a torrent has arrived, and which it takes. Apart from the
 * list of files, which may be long, so that is not sent again each time.
 */
export class GetFilesArrived extends Query.Service<GetFilesArrived>()("downloads/GetFilesArrived", {
  // Once it is over, one answer is enough: nothing changes any more.
  args: { id: Schema.String, over: Schema.Boolean },
  success: FilesArrived,
  error: ApiError,
  staleTime: "1 second",
  refetchInterval: (result, { over }) =>
    (over && AsyncResult.isSuccess(result)) ||
    Option.exists(AsyncResult.error(result), ({ status }) => status === 401 || status === 404)
      ? undefined
      : POLL_INTERVAL,
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id }) => api.filesArrived(id);
    }),
  );
}
