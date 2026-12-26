import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { DiskSpace } from "../../../domain/DiskSpace.ts";
import { JobsApi } from "../services/JobsApi.ts";

/** The room on the server's disk for downloads, followed while something shows it. */
export class GetDiskSpace extends Query.Service<GetDiskSpace>()("downloads/GetDiskSpace", {
  args: {},
  success: DiskSpace,
  error: ApiError,
  staleTime: "10 seconds",
  refetchInterval: "30 seconds",
}) {
  /** Runs the query through {@link JobsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      return () => api.disk;
    }),
  );
}
