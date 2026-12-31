import { Clock, Effect, Layer, Option, Schema } from "effect";

import {
  OIDC_BUTTON_TEXT,
  OIDC_LIMITS,
  OidcFailed,
  OidcNeeded,
  OidcOff,
  type OidcProblem,
  OidcRefused,
  type OidcSettings,
  OidcUnavailable,
} from "../../domain/Oidc.ts";
import { makeSealer } from "../sealer.ts";
import { Admins, type ProviderClient } from "../ports/Admins.ts";
import { Oidc, type SignInWays, TICKET_LIFETIME_MS } from "../ports/Oidc.ts";
import { OidcStore, type StoredOidc } from "../ports/OidcStore.ts";
import * as provider from "./provider.ts";

/** What a sign-in that has begun must remember. The browser keeps it, encrypted. */
const Ticket = Schema.fromJsonString(
  Schema.Struct({
    state: Schema.String,
    nonce: Schema.String,
    verifier: Schema.String,
    redirectUri: Schema.String,
    /** The session whose admin is to be linked; `null` to sign in. */
    linkTo: Schema.NullOr(Schema.Finite),
    expiresAt: Schema.Finite,
  }),
);

/** What each sealed text is bound to, so one is never taken for the other. */
const SECRET = "client secret";
const TICKET = "ticket";

/** The part of the settings that a link is tied to. */
const clientOf = ({ issuer, clientId }: StoredOidc): ProviderClient => ({ issuer, clientId });

/** What a person is told when the provider can't be reached or is not one. */
const UNREACHABLE =
  "The provider did not answer as an OIDC provider. Check the issuer address, and that this server can reach it.";

/** Why the settings can't be saved, or `null`. Nothing has to be filled in while OIDC is off. */
const problemOf = (change: {
  readonly enabled: boolean;
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret?: string | null;
  readonly buttonText: string;
}): string | null => {
  const { enabled, issuer, clientId, clientSecret, buttonText } = change;
  if (issuer !== "" || enabled) {
    const url = URL.parse(issuer);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
      return "The issuer must be a web address, such as https://auth.example.org";
    }
    if (url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "") {
      return "The issuer is an address without a user name, a ? or a #";
    }
  }
  if (enabled && clientId === "") return "Enter the client ID";
  if (
    issuer.length > OIDC_LIMITS.issuer ||
    clientId.length > OIDC_LIMITS.clientId ||
    (clientSecret ?? "").length > OIDC_LIMITS.clientSecret ||
    buttonText.length > OIDC_LIMITS.buttonText
  ) {
    return "One of the texts is too long";
  }
  return null;
};

/**
 * {@link Oidc} over the stored settings and the provider.
 *
 * @param secret - The server's secret: it encrypts the client secret, and the tickets.
 */
export const oidcLayer = (secret: string): Layer.Layer<Oidc, never, OidcStore | Admins> =>
  Layer.effect(
    Oidc,
    Effect.gen(function* () {
      const store = yield* OidcStore;
      const admins = yield* Admins;
      const sealer = yield* Effect.promise(() => makeSealer(secret, "oidc v1"));
      const connect = provider.makeConnector();

      /** The stored client secret, `null` for none, or `lost` when this server can't read it. */
      const readSecret = ({
        clientSecret,
      }: StoredOidc): Effect.Effect<{ readonly text: string | null } | "lost"> =>
        clientSecret === null
          ? Effect.succeed({ text: null })
          : Effect.tryPromise(() => sealer.open(SECRET, clientSecret)).pipe(
              Effect.map((text) => ({ text })),
              Effect.orElseSucceed(() => "lost" as const),
            );

      const ways: Effect.Effect<SignInWays> = Effect.gen(function* () {
        const stored = yield* store.get;
        const client = clientOf(stored);
        if (!stored.enabled || (yield* readSecret(stored)) === "lost") {
          return { passwords: true, oidc: null, provider: client };
        }
        const { linked } = yield* admins.links(client);
        return {
          passwords: !(stored.only && stored.worked && linked.length > 0),
          oidc: stored.buttonText,
          provider: client,
        };
      });

      const settings = (username: string): Effect.Effect<OidcSettings> =>
        Effect.gen(function* () {
          const stored = yield* store.get;
          const { linked, unlinked } = yield* admins.links(clientOf(stored));
          const isLinked = linked.includes(username);
          return {
            enabled: stored.enabled,
            issuer: stored.issuer,
            clientId: stored.clientId,
            hasSecret: stored.clientSecret !== null,
            secretLost: (yield* readSecret(stored)) === "lost",
            buttonText: stored.buttonText,
            worked: stored.worked,
            linked: isLinked,
            othersUnlinked: isLinked ? unlinked : unlinked - 1,
            only: !(yield* ways).passwords,
          };
        });

      /** The provider as set now, ready to use, with the settings it was made from. */
      const connected: Effect.Effect<
        {
          readonly stored: StoredOidc;
          readonly config: Awaited<ReturnType<typeof connect>>;
        },
        OidcOff | OidcUnavailable
      > = Effect.gen(function* () {
        const stored = yield* store.get;
        const read = yield* readSecret(stored);
        if (!stored.enabled || read === "lost") return yield* new OidcOff();
        const config = yield* Effect.tryPromise({
          try: () =>
            connect({
              issuer: stored.issuer,
              clientId: stored.clientId,
              clientSecret: read.text,
            }),
          catch: (error) => {
            console.warn(`OIDC provider not reached: ${provider.errorKind(error)}`);
            return new OidcUnavailable({ reason: UNREACHABLE });
          },
        });
        return { stored, config };
      });

      /** The settings may have changed while the person was away; then nothing learnt counts. */
      const unchanged = (before: StoredOidc) =>
        Effect.map(
          store.get,
          (now) =>
            now.enabled &&
            now.issuer === before.issuer &&
            now.clientId === before.clientId &&
            Buffer.compare(
              now.clientSecret ?? Buffer.alloc(0),
              before.clientSecret ?? Buffer.alloc(0),
            ) === 0,
        );

      return {
        ways,
        settings,

        save: Effect.fnUntraced(function* (username, typed) {
          const change = {
            ...typed,
            issuer: provider.issuerOf(typed.issuer),
            clientId: typed.clientId.trim(),
            buttonText: typed.buttonText.trim() || OIDC_BUTTON_TEXT,
          };
          const problem = problemOf(change);
          if (problem !== null) return yield* new OidcRefused({ reason: problem });
          const stored = yield* store.get;
          const read = yield* readSecret(stored);
          // A lost one typed again is a new one.
          const kept = read === "lost" ? undefined : read.text;
          // Trimmed on purpose: a space around a pasted secret is a slip.
          const next =
            change.clientSecret === undefined ? kept : change.clientSecret?.trim() || null;
          if (change.enabled && next === undefined) {
            return yield* new OidcRefused({ reason: "Enter the client secret again" });
          }
          const sameSecret = change.clientSecret === undefined || next === kept;
          const asTyped =
            change.issuer === stored.issuer && change.clientId === stored.clientId && sameSecret;
          const issuer =
            change.enabled && !(asTyped && stored.enabled)
              ? yield* Effect.tryPromise({
                  try: () => provider.askIssuer(change.issuer, change.clientId),
                  catch: (error) => {
                    console.warn(`OIDC provider not accepted: ${provider.errorKind(error)}`);
                    return new OidcUnavailable({ reason: UNREACHABLE });
                  },
                })
              : change.issuer;
          const same =
            issuer === stored.issuer && change.clientId === stored.clientId && sameSecret;
          const clientSecret = sameSecret
            ? stored.clientSecret
            : next === null || next === undefined
              ? null
              : yield* Effect.promise(() => sealer.seal(SECRET, next));
          yield* store.set({
            enabled: change.enabled,
            issuer,
            clientId: change.clientId,
            clientSecret,
            buttonText: change.buttonText,
            worked: same && stored.worked,
            // Settings nobody has signed in with yet must not be the only way in.
            only: same && change.enabled && stored.only,
          });
          return yield* settings(username);
        }),

        setOnly: Effect.fnUntraced(function* (username, only) {
          if (only) {
            const now = yield* settings(username);
            if (!now.enabled || now.secretLost) {
              return yield* new OidcRefused({ reason: "Turn OIDC on first" });
            }
            if (!now.linked || !now.worked) {
              return yield* new OidcRefused({
                reason: "Link your own account to OIDC first, with the settings as they are now",
              });
            }
          }
          yield* store.set({ only });
          return yield* settings(username);
        }),

        unlink: Effect.fnUntraced(function* (username) {
          if (!(yield* ways).passwords) return yield* new OidcNeeded();
          yield* admins.unlink(username);
        }),

        start: Effect.fnUntraced(function* (redirectUri, linkTo) {
          const { config } = yield* connected;
          const checks = provider.newChecks();
          const url = yield* Effect.promise(() =>
            provider.authorizationUrl(config, redirectUri, checks),
          );
          const text = yield* Schema.encodeEffect(Ticket)({
            ...checks,
            redirectUri,
            linkTo,
            expiresAt: (yield* Clock.currentTimeMillis) + TICKET_LIFETIME_MS,
          }).pipe(Effect.orDie);
          const sealed = yield* Effect.promise(() => sealer.seal(TICKET, text));
          return { url, ticket: Buffer.from(sealed).toString("base64url") };
        }),

        finish: Effect.fnUntraced(function* (sealed, answer) {
          const ticket = yield* Effect.tryPromise(() =>
            sealer.open(TICKET, Buffer.from(sealed ?? "", "base64url")),
          ).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Ticket)),
            Effect.mapError(() => new OidcFailed({ problem: "expired", linking: false })),
          );
          const linking = ticket.linkTo !== null;
          const failed = (problem: OidcProblem) => new OidcFailed({ problem, linking });
          if (ticket.expiresAt <= (yield* Clock.currentTimeMillis)) return yield* failed("expired");

          const { stored, config } = yield* connected.pipe(
            Effect.mapError((error) => failed(error._tag === "OidcOff" ? "off" : "failed")),
          );
          const person = yield* Effect.tryPromise({
            // The address the provider was told, not the one a proxy passed on.
            try: () => provider.personOf(config, new URL(`${ticket.redirectUri}${answer}`), ticket),
            catch: (error) => {
              if (error instanceof provider.TurnedDown) return failed("cancelled");
              console.warn(`OIDC sign-in not accepted: ${provider.errorKind(error)}`);
              return failed("failed");
            },
          });
          if (!(yield* unchanged(stored))) return yield* failed("off");
          const client = clientOf(stored);
          // "OIDC only" stays stored when its last linked admin is removed or reset, and
          // passwords are back. The next link must not turn them off again by itself.
          const worked = (yield* ways).passwords ? { worked: true, only: false } : { worked: true };

          if (ticket.linkTo !== null) {
            const outcome = yield* admins.link(ticket.linkTo, { ...client, ...person });
            if (outcome === "gone") return yield* failed("expired");
            if (outcome === "taken") return yield* failed("taken");
            yield* store.set(worked);
            return { kind: "linked" } as const;
          }
          const session = yield* admins.loginLinked({ ...client, subject: person.subject });
          if (Option.isNone(session)) return yield* failed("not-linked");
          yield* store.set(worked);
          return { kind: "signed-in", session: session.value } as const;
        }),
      };
    }),
  );
