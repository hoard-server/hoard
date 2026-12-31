import { AsyncResult } from "effect/reactivity";
import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { Peer } from "../../../domain/Torrent.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** Who a torrent that runs exchanges data with, asked again while it shows. */
export class GetPeers extends Query.Service<GetPeers>()("downloads/GetPeers", {
  args: { id: Schema.String },
  success: Schema.Array(Peer),
  error: ApiError,
  staleTime: "1 second",
  refetchInterval: (result) =>
    Option.exists(AsyncResult.error(result), ({ status }) => status === 401 || status === 404)
      ? undefined
      : "2 seconds",
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id }) => api.peers(id);
    }),
  );
}
