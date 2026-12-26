import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { DiskSpace } from "../../../domain/DiskSpace.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** The room on the server's disk. An older server does not say, and its windows do not warn. */
export class GetDiskSpace extends Query.Service<GetDiskSpace>()("extension/GetDiskSpace", {
  args: {},
  success: DiskSpace,
  error: ApiError,
  staleTime: "1 minute",
}) {
  /** Asks the server. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return () => api.disk;
    }),
  );
}
