import { Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { PluginLogList } from "../../../domain/Plugin.ts";
import { PluginsApi } from "../services/PluginsApi.ts";

/**
 * The times one plugin was asked, newest first, followed while its page is
 * open. It stops once the plugin is gone or the sign-in has ended.
 */
export class GetPluginLog extends Query.Service<GetPluginLog>()("plugins/GetPluginLog", {
  args: { id: Schema.String },
  success: PluginLogList,
  error: ApiError,
  staleTime: "1 second",
  refetchInterval: (result) =>
    Option.exists(AsyncResult.error(result), ({ status }) => status === 401 || status === 404)
      ? undefined
      : "5 seconds",
}) {
  /** Runs the query through {@link PluginsApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* PluginsApi;
      return ({ id }) => api.log(id);
    }),
  );
}
