import { Clock, Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { Job } from "../../../domain/Job.ts";
import { PendingDownloads } from "../../shared/Browser.ts";
import { JobsApi } from "../services/JobsApi.ts";
import { sameDownload } from "../services/sameDownload.ts";

/** A download of the same link. */
export const Same = Schema.Struct({
  job: Job,
  /** When it was looked for, to say how long ago the download ended. */
  at: Schema.Finite,
});

/** Decoded form of {@link Same}. */
export type Same = typeof Same.Type;

/**
 * The download the server already has of what waits under an id, or `null`.
 * Asked once, as the window opens: one added later must not take the window
 * away from the choices being made in it. Without an answer there is none.
 */
export class FindSame extends Query.Service<FindSame>()("extension/FindSame", {
  args: { id: Schema.String },
  success: Schema.NullOr(Same),
  staleTime: "Infinity",
}) {
  /** Asks the server for its list. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* JobsApi;
      const downloads = yield* PendingDownloads;
      return ({ id }) =>
        Effect.gen(function* () {
          const pending = yield* downloads.get(id);
          // To open a downloaded torrent file is not to download it again.
          if (Option.isNone(pending) || pending.value.opens !== undefined) return null;
          const job = sameDownload(yield* api.list, pending.value.url);
          return job === null ? null : { job, at: yield* Clock.currentTimeMillis };
        }).pipe(Effect.orElseSucceed(() => null));
    }),
  );
}
