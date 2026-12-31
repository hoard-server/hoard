import { Effect } from "effect";

import { LoginBusy, LoginThrottled } from "../../domain/Auth.ts";
import type { WrongPassword } from "../../domain/Profile.ts";
import { Admins } from "../ports/Admins.ts";
import { LoginLimiter } from "./limits.ts";

/** Asks a signed-in admin for their password before something that decides who can sign in. */
export type PasswordConfirm = ReturnType<typeof makePasswordConfirm>;

/**
 * The checks of the current password, all under one backoff.
 *
 * @param limiter - Apart from the sign-in's, so a wrong password here never makes signing in wait.
 */
export const makePasswordConfirm = (limiter = new LoginLimiter()) => {
  /** Runs `check`, which reads the password of `username`, unless too many were wrong or are running. */
  const guarded = <A, E extends { readonly _tag: string }, R>(
    username: string,
    check: Effect.Effect<A, E | WrongPassword, R>,
  ): Effect.Effect<A, E | WrongPassword | LoginThrottled | LoginBusy, R> =>
    Effect.gen(function* () {
      const wait = limiter.waitSeconds(username);
      if (wait > 0) return yield* new LoginThrottled({ retryAfterSeconds: wait });
      if (!limiter.begin()) return yield* new LoginBusy();
      const result = yield* check.pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (error._tag === "WrongPassword") limiter.failed(username);
          }),
        ),
        Effect.ensuring(Effect.sync(() => limiter.end())),
      );
      limiter.succeeded(username);
      return result;
    });

  return {
    guarded,
    /** Fails unless `password` is the admin's. */
    check: (username: string, password: string) =>
      guarded(
        username,
        Admins.use((admins) => admins.checkPassword(username, password)),
      ),
  };
};
