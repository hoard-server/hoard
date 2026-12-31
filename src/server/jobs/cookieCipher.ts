import { Effect, Schema } from "effect";

import { Cookie } from "../../domain/Job.ts";
import { makeSealer } from "../sealer.ts";

const Cookies = Schema.fromJsonString(Schema.Array(Cookie));

/** Stored cookies cannot be read, for example because the secret changed. */
export class CookiesUnreadable extends Schema.TaggedError<CookiesUnreadable>()(
  "CookiesUnreadable",
  {},
) {}

/** Encrypts the cookies of one job. */
export interface CookieCipher {
  /** `nonce || ciphertext`, bound to the job id. */
  seal(jobId: string, cookies: ReadonlyArray<Cookie>): Effect.Effect<Uint8Array>;
  open(jobId: string, sealed: Uint8Array): Effect.Effect<ReadonlyArray<Cookie>, CookiesUnreadable>;
}

/** The cipher of the jobs' cookies, with a key of its own from the server's secret. */
export const makeCookieCipher = (secret: string): Effect.Effect<CookieCipher> =>
  Effect.promise(() => makeSealer(secret, "job cookies v1")).pipe(
    Effect.map((sealer) => ({
      seal: (jobId, cookies) =>
        Schema.encodeEffect(Cookies)(cookies).pipe(
          Effect.orDie,
          Effect.flatMap((json) => Effect.promise(() => sealer.seal(jobId, json))),
        ),
      open: (jobId, sealed) =>
        Effect.tryPromise(() => sealer.open(jobId, sealed)).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Cookies)),
          Effect.mapError(() => new CookiesUnreadable()),
        ),
    })),
  );
