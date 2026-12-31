import { and, asc, count, eq, lte, ne } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { DateTime, Effect, Option } from "effect";

import { Unauthorized } from "../../domain/ApiKey.ts";
import {
  AdminNotFound,
  InvalidPassword,
  LastAdmin,
  LoginFailed,
  passwordProblem,
  SESSION_LIFETIME_MS,
  SetupDone,
} from "../../domain/Auth.ts";
import { WrongPassword } from "../../domain/Profile.ts";
import {
  generateSecret,
  hashPassword,
  hashSecret,
  SESSION_PREFIX,
  verifyPassword,
} from "../auth/secret.ts";
import type { Admins } from "../ports/Admins.ts";
import { bestEffort } from "./best-effort.ts";
import { admins, sessions } from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A session is renewed on use once less than this much of it is left, so at most once a day. */
const RENEW_BELOW_MS = SESSION_LIFETIME_MS - DAY_MS;

/** What the database's transactions are given. */
type Transaction = Parameters<Parameters<BunSQLiteDatabase["transaction"]>[0]>[0];

/** The current time in milliseconds, from Effect's clock. */
const nowMillis = Effect.map(DateTime.now, DateTime.toEpochMillis);

/** ISO 8601, as every timestamp is stored. */
const iso = (millis: number): string => new Date(millis).toISOString();

/** An admin who is nobody at the OIDC provider. */
const NO_LINK = {
  oidcIssuer: null,
  oidcSubject: null,
  oidcClientId: null,
  oidcLabel: null,
  oidcLinkedAt: null,
} as const;

/** {@link Admins} on SQLite. */
export const makeAdmins = (db: BunSQLiteDatabase): Admins["Service"] => {
  /** A session by token hash, with its admin's name; a removed admin's sessions match nothing. */
  const findSession = (hash: string) =>
    db
      .select({
        sessionId: sessions.id,
        username: admins.username,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .innerJoin(admins, eq(sessions.adminId, admins.id))
      .where(eq(sessions.hash, hash))
      .get();

  /** Starts a session inside a transaction, and forgets those that ran out. */
  const startSession = (tx: Transaction, adminId: number, username: string, now: number) => {
    const token = generateSecret(SESSION_PREFIX);
    const expiresAt = iso(now + SESSION_LIFETIME_MS);
    tx.delete(sessions)
      .where(lte(sessions.expiresAt, iso(now)))
      .run();
    const { sessionId } = tx
      .insert(sessions)
      .values({ adminId, hash: hashSecret(token), createdAt: iso(now), expiresAt })
      .returning({ sessionId: sessions.id })
      .get();
    return { token, sessionId, username, expiresAt };
  };

  const accountRow = (username: string) =>
    db.select().from(admins).where(eq(admins.username, username)).get();

  return {
    configured: Effect.sync(() => (db.select({ n: count() }).from(admins).get()?.n ?? 0) > 0),

    list: Effect.sync(() =>
      db
        .select({
          username: admins.username,
          createdAt: admins.createdAt,
          updatedAt: admins.updatedAt,
        })
        .from(admins)
        .orderBy(asc(admins.createdAt), asc(admins.id))
        .all(),
    ),

    set: Effect.fnUntraced(function* (username, password) {
      const problem = passwordProblem(password);
      if (problem !== null) return yield* new InvalidPassword({ reason: problem });
      const passwordHash = yield* Effect.promise(() => hashPassword(password));
      const at = iso(yield* nowMillis);
      return db.transaction(
        (tx) => {
          const existing = tx.select().from(admins).where(eq(admins.username, username)).get();
          if (!existing) {
            tx.insert(admins)
              .values({ username, passwordHash, createdAt: at, updatedAt: at })
              .run();
            return "created" as const;
          }
          // A reset is also the way back in after a leaked password, which was enough to link
          // an identity: that must not go on signing in.
          tx.update(admins)
            .set({ passwordHash, updatedAt: at, ...NO_LINK })
            .where(eq(admins.id, existing.id))
            .run();
          tx.delete(sessions).where(eq(sessions.adminId, existing.id)).run();
          return "reset" as const;
        },
        { behavior: "immediate" },
      );
    }),

    insertFirstAdmin: Effect.fnUntraced(function* (username, password) {
      const problem = passwordProblem(password);
      if (problem !== null) return yield* new InvalidPassword({ reason: problem });
      const passwordHash = yield* Effect.promise(() => hashPassword(password));
      const now = yield* nowMillis;
      const made = db.transaction(
        (tx) => {
          // Inside the transaction, so a second setup that raced this one finds the table full.
          if ((tx.select({ n: count() }).from(admins).get()?.n ?? 0) > 0) return undefined;
          const admin = tx
            .insert(admins)
            .values({ username, passwordHash, createdAt: iso(now), updatedAt: iso(now) })
            .returning({ id: admins.id })
            .get();
          return startSession(tx, admin.id, username, now);
        },
        { behavior: "immediate" },
      );
      if (made === undefined) return yield* new SetupDone();
      return made;
    }),

    remove: Effect.fnUntraced(function* (username) {
      const outcome = db.transaction(
        (tx) => {
          const existing = tx.select().from(admins).where(eq(admins.username, username)).get();
          if (!existing) return "missing" as const;
          if ((tx.select({ n: count() }).from(admins).get()?.n ?? 0) <= 1) return "last" as const;
          tx.delete(sessions).where(eq(sessions.adminId, existing.id)).run();
          tx.delete(admins).where(eq(admins.id, existing.id)).run();
          return "removed" as const;
        },
        { behavior: "immediate" },
      );
      if (outcome === "missing") return yield* new AdminNotFound({ username });
      if (outcome === "last") return yield* new LastAdmin({ username });
    }),

    login: Effect.fnUntraced(function* (username, password) {
      const account = db.select().from(admins).where(eq(admins.username, username)).get();
      const matches = yield* Effect.promise(() =>
        verifyPassword(password, account?.passwordHash ?? null),
      );
      if (!account || !matches) return yield* new LoginFailed();

      const now = yield* nowMillis;
      const started = db.transaction(
        (tx) => {
          // A reset or removal that landed during the password check wins.
          const current = tx.select().from(admins).where(eq(admins.id, account.id)).get();
          if (current?.passwordHash !== account.passwordHash) return undefined;
          return startSession(tx, account.id, account.username, now);
        },
        { behavior: "immediate" },
      );
      if (!started) return yield* new LoginFailed();
      return started;
    }),

    authenticate: Effect.fnUntraced(function* (token) {
      const session = token.startsWith(SESSION_PREFIX) ? findSession(hashSecret(token)) : undefined;
      if (!session) return yield* new Unauthorized({ reason: "session" });

      const now = yield* nowMillis;
      const left = Date.parse(session.expiresAt) - now;
      if (!(left > 0)) {
        db.delete(sessions).where(eq(sessions.id, session.sessionId)).run();
        return yield* new Unauthorized({ reason: "session" });
      }
      if (left > RENEW_BELOW_MS) return { ...session, renewed: false };
      const expiresAt = iso(now + SESSION_LIFETIME_MS);
      // A session read as valid stays valid when its renewal cannot be written: it keeps
      // its remaining lifetime and is renewed on a later request.
      const renewed = yield* bestEffort("renew an admin session", () => {
        db.update(sessions).set({ expiresAt }).where(eq(sessions.id, session.sessionId)).run();
      });
      return renewed ? { ...session, expiresAt, renewed: true } : { ...session, renewed: false };
    }),

    check: Effect.fnUntraced(function* (token) {
      const session = token.startsWith(SESSION_PREFIX) ? findSession(hashSecret(token)) : undefined;
      if (!session || !(Date.parse(session.expiresAt) > (yield* nowMillis))) {
        return yield* new Unauthorized({ reason: "session" });
      }
      return session;
    }),

    logout: (token) =>
      Effect.sync(() => {
        if (!token.startsWith(SESSION_PREFIX)) return Option.none();
        const hash = hashSecret(token);
        const session = findSession(hash);
        db.delete(sessions).where(eq(sessions.hash, hash)).run();
        return Option.fromUndefinedOr(session);
      }),

    account: (username) =>
      Effect.sync(() => {
        const row = accountRow(username);
        if (!row) throw new Error("The session's admin is gone");
        return {
          username: row.username,
          displayName: row.displayName,
          email: row.email,
          avatar: row.avatarTag,
          createdAt: row.createdAt,
          passwordSetAt: row.updatedAt,
          link:
            row.oidcIssuer === null || row.oidcLinkedAt === null
              ? null
              : {
                  issuer: row.oidcIssuer,
                  clientId: row.oidcClientId ?? "",
                  label: row.oidcLabel ?? "",
                  linkedAt: row.oidcLinkedAt,
                },
        };
      }),

    setProfile: (username, { displayName, email }) =>
      Effect.sync(() => {
        db.update(admins).set({ displayName, email }).where(eq(admins.username, username)).run();
      }),

    avatar: (username) =>
      Effect.sync(() => {
        const row = accountRow(username);
        return row?.avatar && row.avatarTag ? { picture: row.avatar, tag: row.avatarTag } : null;
      }),

    setAvatar: (username, picture) =>
      Effect.sync(() => {
        const avatarTag =
          picture === null
            ? null
            : new Bun.CryptoHasher("sha256").update(picture).digest("hex").slice(0, 16);
        db.update(admins)
          .set({ avatar: picture, avatarTag })
          .where(eq(admins.username, username))
          .run();
      }),

    checkPassword: Effect.fnUntraced(function* (username, password) {
      const hash = accountRow(username)?.passwordHash ?? null;
      if (!(yield* Effect.promise(() => verifyPassword(password, hash)))) {
        return yield* new WrongPassword();
      }
    }),

    changePassword: Effect.fnUntraced(function* (username, { current, next }, keepSession) {
      const problem = passwordProblem(next);
      if (problem !== null) return yield* new InvalidPassword({ reason: problem });
      const account = accountRow(username);
      const matches = yield* Effect.promise(() =>
        verifyPassword(current, account?.passwordHash ?? null),
      );
      if (!account || !matches) return yield* new WrongPassword();
      const passwordHash = yield* Effect.promise(() => hashPassword(next));
      const at = iso(yield* nowMillis);
      const ended = db.transaction(
        (tx) => {
          // A reset from the command line that landed meanwhile wins.
          const changed = tx
            .update(admins)
            .set({ passwordHash, updatedAt: at })
            .where(and(eq(admins.id, account.id), eq(admins.passwordHash, account.passwordHash)))
            .returning({ id: admins.id })
            .all();
          if (changed.length === 0) return undefined;
          return tx
            .delete(sessions)
            .where(and(eq(sessions.adminId, account.id), ne(sessions.id, keepSession)))
            .returning({ id: sessions.id })
            .all();
        },
        { behavior: "immediate" },
      );
      if (ended === undefined) return yield* new WrongPassword();
      return ended.map(({ id }) => id);
    }),

    link: (sessionId, { issuer, clientId, subject, label }) =>
      Effect.map(nowMillis, (now) =>
        db.transaction(
          (tx) => {
            const session = tx.select().from(sessions).where(eq(sessions.id, sessionId)).get();
            if (!session || !(Date.parse(session.expiresAt) > now)) return "gone" as const;
            const holder = tx
              .select({ id: admins.id })
              .from(admins)
              .where(and(eq(admins.oidcIssuer, issuer), eq(admins.oidcSubject, subject)))
              .get();
            if (holder && holder.id !== session.adminId) return "taken" as const;
            tx.update(admins)
              .set({
                oidcIssuer: issuer,
                oidcSubject: subject,
                oidcClientId: clientId,
                oidcLabel: label,
                oidcLinkedAt: iso(now),
              })
              .where(eq(admins.id, session.adminId))
              .run();
            return "linked" as const;
          },
          { behavior: "immediate" },
        ),
      ),

    unlink: (username) =>
      Effect.sync(() => {
        db.update(admins).set(NO_LINK).where(eq(admins.username, username)).run();
      }),

    loginLinked: ({ issuer, clientId, subject }) =>
      Effect.map(nowMillis, (now) =>
        Option.fromUndefinedOr(
          db.transaction(
            (tx) => {
              const admin = tx
                .select({ id: admins.id, username: admins.username })
                .from(admins)
                .where(and(eq(admins.oidcIssuer, issuer), eq(admins.oidcSubject, subject)))
                .get();
              if (!admin) return undefined;
              tx.update(admins)
                .set({ oidcClientId: clientId })
                .where(eq(admins.id, admin.id))
                .run();
              return startSession(tx, admin.id, admin.username, now);
            },
            { behavior: "immediate" },
          ),
        ),
      ),

    links: ({ issuer, clientId }) =>
      Effect.sync(() => {
        const all = db
          .select({
            username: admins.username,
            issuer: admins.oidcIssuer,
            clientId: admins.oidcClientId,
          })
          .from(admins)
          .all();
        const linked = all
          .filter((one) => one.issuer === issuer && one.clientId === clientId)
          .map((one) => one.username);
        return { linked, unlinked: all.length - linked.length };
      }),
  };
};
