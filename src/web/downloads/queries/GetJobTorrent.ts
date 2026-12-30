import { AsyncResult } from "effect/reactivity";
import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { JobTorrent } from "../../../domain/Torrent.ts";
import { JobsApi } from "../services/JobsApi.ts";

/**
 * What a torrent holds and which files it takes. It is asked again only while
 * a magnet link's list of files is not there yet: a list may be long, and
 * changes no more once it is known.
 */
export class GetJobTorrent extends Query.Service<GetJobTorrent>()("downloads/GetJobTorrent", {
  args: { id: Schema.String },
  success: JobTorrent,
  error: ApiError,
  staleTime: "1 second",
  refetchInterval: (result) =>
    Option.exists(AsyncResult.value(result), ({ info }) => info !== null) ||
    Option.exists(AsyncResult.error(result), ({ status }) => status === 401 || status === 404)
      ? undefined
      : "3 seconds",
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id }) => api.torrent(id);
    }),
  );
}
