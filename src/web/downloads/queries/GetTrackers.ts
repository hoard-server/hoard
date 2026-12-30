import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { JobTrackers } from "../../../domain/Torrent.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** The trackers a torrent asks for peers. Only a person changes them, so they are asked for once. */
export class GetTrackers extends Query.Service<GetTrackers>()("downloads/GetTrackers", {
  args: { id: Schema.String },
  success: JobTrackers,
  error: ApiError,
  staleTime: "1 second",
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return ({ id }) => api.trackers(id);
    }),
  );
}
