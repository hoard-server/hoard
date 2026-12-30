import { treaty } from "@elysiajs/eden";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";

import type { ApiClient } from "../../client/ApiClient.ts";
import { fromEden } from "../../client/fromEden.ts";
import { ApiError } from "../../domain/ApiError.ts";
import type { App } from "../../server/app.ts";
import type { Settings } from "./Settings.ts";

/** Where to connect, and the key to send; `null` sends none, for public routes such as the health check. */
export interface Connect {
  readonly server: string;
  readonly apiKey: Settings["apiKey"] | null;
}

/** Treaty options for a given key, or none. Dates stay the strings the domain expects. */
export const clientConfig = (apiKey: Connect["apiKey"]) => ({
  parseDate: false,
  headers: apiKey === null ? {} : { authorization: `Bearer ${Redacted.value(apiKey)}` },
});

/**
 * Builds Eden clients. The extension learns the server's address at run time,
 * and it can change while a window is open.
 */
export class HoardClient extends Context.Service<
  HoardClient,
  { connect(settings: Connect): ApiClient["Service"] }
>()("extension/HoardClient") {
  /** Clients that talk over the network. */
  static readonly layer = Layer.succeed(HoardClient, {
    connect: ({ server, apiKey }) => treaty<App>(server, clientConfig(apiKey)),
  });
}

/** The parts of an Eden response {@link request} looks at. */
interface EdenResponse {
  readonly data: object | string | number | boolean | null;
  readonly error: { readonly value: unknown } | null;
  readonly status: number;
  readonly response?: Response | undefined;
}

/** How the server words a failure. */
const ErrorBody = Schema.Struct({
  detail: Schema.String,
  jobId: Schema.optionalKey(Schema.String),
});

/**
 * {@link fromEden} with two facts it drops: Eden reports an unreachable server
 * as a made-up 503 without a response, which becomes status 0 here, and the
 * server's own explanation replaces the generic reason.
 *
 * @param send - Starts the call. It runs once per Effect execution; the signal ends one that is interrupted.
 */
export const request = <R extends EdenResponse>(
  send: (signal: AbortSignal) => PromiseLike<R>,
): Effect.Effect<NonNullable<R["data"]>, ApiError> =>
  Effect.suspend(() => {
    let told = Option.none<typeof ErrorBody.Type>();
    return fromEden(async (signal) => {
      const result = await send(signal);
      if (result.error !== null && result.response === undefined) {
        throw new Error("The server can't be reached");
      }
      told = Schema.decodeUnknownOption(ErrorBody)(result.error?.value);
      return result;
    }).pipe(
      Effect.mapError((error) =>
        Option.match(told, {
          onNone: () => error,
          onSome: ({ detail, ...rest }) =>
            new ApiError({ status: error.status, reason: detail, ...rest }),
        }),
      ),
    );
  });
