import { Context, type Effect } from "effect";

import type {
  OidcChange,
  OidcFailed,
  OidcNeeded,
  OidcOff,
  OidcRefused,
  OidcSettings,
  OidcUnavailable,
} from "../../domain/Oidc.ts";
import type { ProviderClient, StartedSession } from "./Admins.ts";

/** How long a person may take at the provider. */
export const TICKET_LIFETIME_MS = 10 * 60 * 1000;

/** How people can sign in now. */
export interface SignInWays {
  readonly passwords: boolean;
  /** The text of the OIDC button; `null` while OIDC is off or can't work. */
  readonly oidc: string | null;
  /** The provider and client set, for telling a link to them from an earlier one. */
  readonly provider: ProviderClient;
}

/** A sign-in at the provider that has begun. */
export interface BegunOidc {
  /** Where the browser goes. */
  readonly url: string;
  /** What the same browser must bring back, as a cookie: encrypted, and good for ten minutes. */
  readonly ticket: string;
}

/** What coming back from the provider did. */
export type FinishedOidc =
  { readonly kind: "signed-in"; readonly session: StartedSession } | { readonly kind: "linked" };

/** Signing in with an OpenID Connect provider. For the dashboard only; API keys never use it. */
export class Oidc extends Context.Service<
  Oidc,
  {
    /**
     * Passwords are off only while OIDC works in their place: turned on, its secret
     * readable, tried, and linked by an admin. Read from storage every time, as the command
     * line may turn passwords on again.
     */
    readonly ways: Effect.Effect<SignInWays>;
    /** The settings, as this admin sees them. */
    settings(username: string): Effect.Effect<OidcSettings>;
    /**
     * Saves the settings. The provider is asked who it is when OIDC is turned on or the
     * connection changed. A changed connection turns "OIDC only" off until it is chosen again.
     */
    save(
      username: string,
      change: OidcChange,
    ): Effect.Effect<OidcSettings, OidcRefused | OidcUnavailable>;
    /** Turns passwords off, or on again. Off needs a link of this admin that has worked. */
    setOnly(username: string, only: boolean): Effect.Effect<OidcSettings, OidcRefused>;
    /** Removes this admin's link, unless they need it to sign in. */
    unlink(username: string): Effect.Effect<void, OidcNeeded>;
    /**
     * Begins a sign-in, or the linking of the account of the session `linkTo`.
     *
     * @param redirectUri - Where the provider sends the browser back: this server's
     * callback, at the address the browser uses.
     */
    start(
      redirectUri: string,
      linkTo: number | null,
    ): Effect.Effect<BegunOidc, OidcOff | OidcUnavailable>;
    /**
     * Ends what {@link start} began.
     *
     * @param ticket - What the browser brought back; `null` when nothing.
     * @param answer - The query the provider added to the callback's address.
     */
    finish(ticket: string | null, answer: string): Effect.Effect<FinishedOidc, OidcFailed>;
  }
>()("hoard/Oidc") {}
