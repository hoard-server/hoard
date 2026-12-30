import { Effect } from "effect";
import { Query } from "effect/ui";

import { ApiError } from "../../../domain/ApiError.ts";
import { TorrentPort } from "../../../domain/TorrentPort.ts";
import { TorrentPortApi } from "../services/TorrentPortApi.ts";

/** The port of torrents, and whether Hoard can use it. The server tries it at each question, so it is not polled. */
export class GetTorrentPort extends Query.Service<GetTorrentPort>()("settings/GetTorrentPort", {
  args: {},
  success: TorrentPort,
  error: ApiError,
  staleTime: "5 seconds",
}) {
  /** Runs the query through {@link TorrentPortApi}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* TorrentPortApi;
      return () => api.get;
    }),
  );
}
