import { Context, Effect, Layer } from "effect";

import { ApiClient } from "../../../client/ApiClient.ts";
import type { ApiError } from "../../../domain/ApiError.ts";
import type { PortCheck, TorrentPort } from "../../../domain/TorrentPort.ts";
import { request } from "../../shared/request.ts";

/** The server's routes for the port of torrents, for the signed-in admin. */
export class TorrentPortApi extends Context.Service<
  TorrentPortApi,
  {
    readonly get: Effect.Effect<TorrentPort, ApiError>;
    /** Has a site on the internet connect to it, which takes some seconds. */
    readonly check: Effect.Effect<PortCheck, ApiError>;
  }
>()("hoard/web/TorrentPortApi") {
  /** Implementation over the Eden client; the session cookie signs each call. */
  static readonly layer = Layer.effect(
    TorrentPortApi,
    Effect.gen(function* () {
      const client = yield* ApiClient;
      return {
        get: request(() => client.api.torrents.port.get()),
        check: request(() => client.api.torrents.port.check.post()),
      };
    }),
  );
}
