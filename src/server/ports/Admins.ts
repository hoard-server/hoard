import { Context, type Effect, type Option } from "effect";

import type { Unauthorized } from "../../domain/ApiKey.ts";
import type { WrongPassword } from "../../domain/Profile.ts";
import type {
  AdminInfo,
  AdminNotFound,
  InvalidPassword,
  LastAdmin,
  LoginFailed,
  SetupDone,
} from "../../domain/Auth.ts";

/** A valid dashboard session. */
export interface AdminSession {
  readonly sessionId: number;
  readonly username: string;
  /** ISO 8601. */
  readonly expiresAt: string;
}

/** An OIDC provider, and what Hoard is known by there. */
export interface ProviderClient {
  readonly issuer: string;
  readonly clientId: string;
}

/** Who an admin is at an OIDC provider. */
export interface Identity extends ProviderClient {
  /** The provider's own id of the person, which never changes. */
  readonly subject: string;
}

/** An admin's account, as its owner sees it. */
export interface Account {
  readonly username: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly avatar: string | null;
  readonly createdAt: string;
  readonly passwordSetAt: string;
  readonly link: {
    readonly issuer: string;
    /** The client it was last used with. */
    readonly clientId: string;
    readonly label: string;
    readonly linkedAt: string;
  } | null;
}

/** A session that a check found valid. */
export interface CheckedSession extends AdminSession {
  /** The check moved `expiresAt` on, so the cookie should be sent again. */
  readonly renewed: boolean;
}

/** A new session. `token` exists only here; the server stores its hash. */
export interface StartedSession extends AdminSession {
  readonly token: string;
}

/**
 * Admin accounts and their sessions. The first account is made by the setup page; later ones
 * from the command line only. Job code never depends on this: a job outlives every session.
 */
export class Admins extends Context.Service<
  Admins,
  {
    /** Whether any admin exists. */
    readonly configured: Effect.Effect<boolean>;
    readonly list: Effect.Effect<ReadonlyArray<AdminInfo>>;
    /**
     * Creates the admin, or sets a new password, removes its link to the OIDC
     * provider and ends all of its sessions, in one transaction.
     */
    set(username: string, password: string): Effect.Effect<"created" | "reset", InvalidPassword>;
    /**
     * Makes the FIRST admin and its session in one transaction that inserts
     * only while no admin exists, so of two racing calls one gets `SetupDone`.
     * Nothing checks the username or who asks: the route does.
     */
    insertFirstAdmin(
      username: string,
      password: string,
    ): Effect.Effect<StartedSession, InvalidPassword | SetupDone>;
    /** Deletes the admin and its sessions; refuses to remove the last one. */
    remove(username: string): Effect.Effect<void, AdminNotFound | LastAdmin>;
    /**
     * Checks the password and starts a session. An unknown username takes as
     * long as a wrong password: it is checked against a dummy hash.
     */
    login(username: string, password: string): Effect.Effect<StartedSession, LoginFailed>;
    /**
     * Resolves a session token, unless unknown or expired. Moves the expiry
     * on at most once a day.
     */
    authenticate(token: string): Effect.Effect<CheckedSession, Unauthorized>;
    /**
     * Resolves a session token like {@link authenticate}, but only reads: the
     * expiry is never moved on and nothing is deleted. For checks whose result
     * never reaches the browser's cookie, such as an open stream's recheck.
     */
    check(token: string): Effect.Effect<AdminSession, Unauthorized>;
    /** Ends the session of this token; `None` when there was none. */
    logout(token: string): Effect.Effect<Option.Option<AdminSession>>;
    /** The account of this admin; a removed one is a defect, as a session names it. */
    account(username: string): Effect.Effect<Account>;
    /** Stores the texts of the profile, tidied already. */
    setProfile(
      username: string,
      profile: { readonly displayName: string | null; readonly email: string | null },
    ): Effect.Effect<void>;
    /** The admin's picture and its tag, as in {@link Account}; `null` without one. */
    avatar(
      username: string,
    ): Effect.Effect<{ readonly picture: Uint8Array; readonly tag: string } | null>;
    setAvatar(username: string, picture: Uint8Array | null): Effect.Effect<void>;
    /** Fails unless this is the admin's password. */
    checkPassword(username: string, password: string): Effect.Effect<void, WrongPassword>;
    /**
     * Sets a new password given the current one, and ends the admin's sessions
     * but `keepSession`. Returns the ids of those ended.
     */
    changePassword(
      username: string,
      passwords: { readonly current: string; readonly next: string },
      keepSession: number,
    ): Effect.Effect<ReadonlyArray<number>, InvalidPassword | WrongPassword>;
    /**
     * Links the admin of this session to an identity, in place of the one before.
     * `gone` when the session has ended, `taken` when another admin has the identity.
     */
    link(
      sessionId: number,
      identity: Identity & { readonly label: string },
    ): Effect.Effect<"linked" | "taken" | "gone">;
    unlink(username: string): Effect.Effect<void>;
    /**
     * Starts a session for the admin linked to this identity; `None` when there is none.
     * The link may be from an earlier client of the same provider: it now counts for this one.
     */
    loginLinked(identity: Identity): Effect.Effect<Option.Option<StartedSession>>;
    /**
     * The admins whose link was last used with this very client, by username, and how many
     * others there are. With another client the provider may know a person by another id.
     */
    links(
      provider: ProviderClient,
    ): Effect.Effect<{ readonly linked: ReadonlyArray<string>; readonly unlinked: number }>;
  }
>()("hoard/Admins") {}
