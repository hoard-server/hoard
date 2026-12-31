/** Talks to an OpenID Connect provider, through `openid-client`. */
import * as oidc from "openid-client";

/** What a client is known by at the provider. */
export interface Connection {
  readonly issuer: string;
  readonly clientId: string;
  /** `null` for a public client, which PKCE alone protects. */
  readonly clientSecret: string | null;
}

/** What one sign-in must bring back to be believed. */
export interface Checks {
  readonly state: string;
  readonly nonce: string;
  readonly verifier: string;
}

/** Who signed in at the provider. */
export interface Person {
  readonly subject: string;
  /** An email or a name, for display. */
  readonly label: string;
}

/** The provider said that the person turned the sign-in down. */
export class TurnedDown extends Error {}

/** Seconds a provider may take to answer. */
const TIMEOUT_SECONDS = 10;

const WELL_KNOWN = "/.well-known/openid-configuration";

/** An issuer as people paste it: the address of its configuration is cut to the issuer. */
export const issuerOf = (typed: string): string => {
  const text = typed.trim();
  return text.endsWith(WELL_KNOWN) ? text.slice(0, -WELL_KNOWN.length) : text;
};

/** Lets a provider on plain HTTP be used: whether to use HTTPS is the owner's choice. */
const overHttp = (issuer: string) =>
  new URL(issuer).protocol === "http:" ? [oidc.allowInsecureRequests] : [];

/** Asks the provider for its configuration. Its issuer must be the address given, or it throws. */
const discover = (issuer: string, clientId: string): Promise<oidc.Configuration> =>
  oidc.discovery(new URL(issuer), clientId, undefined, oidc.None(), {
    execute: overHttp(issuer),
    timeout: TIMEOUT_SECONDS,
  });

/**
 * Asks the provider who it is, and answers its issuer as it writes it. A slash at the end
 * is part of an issuer, and easily missed, so both forms are tried.
 */
export const askIssuer = async (issuer: string, clientId: string): Promise<string> => {
  const other = issuer.endsWith("/") ? issuer.slice(0, -1) : `${issuer}/`;
  const found = await discover(issuer, clientId).catch((error: unknown) =>
    discover(other, clientId).catch(() => Promise.reject(error)),
  );
  return found.serverMetadata().issuer;
};

/** How long a provider's configuration is used before it is asked for again. */
const REUSE_MS = 5 * 60 * 1000;

/**
 * {@link connect}, asking the provider at most once in {@link REUSE_MS} while the connection
 * stays the same: anybody may begin a sign-in, and must not make this server ask each time.
 * A failure is not kept.
 */
export const makeConnector = () => {
  let last: {
    readonly key: string;
    readonly at: number;
    readonly config: Promise<oidc.Configuration>;
  } | null = null;
  return (connection: Connection): Promise<oidc.Configuration> => {
    const { issuer, clientId, clientSecret } = connection;
    const key = JSON.stringify([issuer, clientId, clientSecret]);
    if (last?.key === key && performance.now() - last.at < REUSE_MS) return last.config;
    const config = connect(connection);
    const mine = { key, at: performance.now(), config };
    last = mine;
    config.catch(() => {
      if (last === mine) last = null;
    });
    return config;
  };
};

/** The provider, ready to sign people in. */
const connect = async ({
  issuer,
  clientId,
  clientSecret,
}: Connection): Promise<oidc.Configuration> => {
  const server = (await discover(issuer, clientId)).serverMetadata();
  // What the provider takes; the standard says "basic" when it names nothing.
  const post = server.token_endpoint_auth_methods_supported?.includes("client_secret_post");
  const config = new oidc.Configuration(
    server,
    clientId,
    undefined,
    clientSecret === null
      ? oidc.None()
      : post
        ? oidc.ClientSecretPost(clientSecret)
        : oidc.ClientSecretBasic(clientSecret),
  );
  config.timeout = TIMEOUT_SECONDS;
  for (const allow of overHttp(issuer)) allow(config);
  // The ID token's signature is checked too: over plain HTTP nothing else vouches for it.
  oidc.enableNonRepudiationChecks(config);
  return config;
};

/** What {@link authorizationUrl} asks to get back; new for each sign-in. */
export const newChecks = (): Checks => ({
  state: oidc.randomState(),
  nonce: oidc.randomNonce(),
  verifier: oidc.randomPKCECodeVerifier(),
});

/** Where the browser goes to sign in. */
export const authorizationUrl = async (
  config: oidc.Configuration,
  redirectUri: string,
  { state, nonce, verifier }: Checks,
): Promise<string> =>
  oidc.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri,
    scope: "openid profile email",
    state,
    nonce,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
  }).href;

/** The first of these claims that holds a text. */
const textOf = (claims: Readonly<Record<string, unknown>>): string | null => {
  for (const name of ["email", "preferred_username", "name"]) {
    const value = claims[name];
    if (typeof value === "string" && value.trim() !== "") return value.trim().slice(0, 254);
  }
  return null;
};

/**
 * Trades the provider's answer for who signed in.
 *
 * @param answer - The callback's address as the browser asked for it, with its query.
 * @throws {TurnedDown} When the person turned it down; anything else when it is not to be believed.
 */
export const personOf = async (
  config: oidc.Configuration,
  answer: URL,
  { state, nonce, verifier }: Checks,
): Promise<Person> => {
  const tokens = await oidc
    .authorizationCodeGrant(config, answer, {
      expectedState: state,
      expectedNonce: nonce,
      pkceCodeVerifier: verifier,
      idTokenExpected: true,
    })
    .catch((error: unknown) => {
      if (error instanceof oidc.AuthorizationResponseError && error.error === "access_denied") {
        throw new TurnedDown();
      }
      throw error;
    });
  const claims = tokens.claims();
  if (claims === undefined) throw new Error("The provider sent no ID token");
  const { sub: subject } = claims;
  // Some providers name a person only when asked separately; a name is a nicety, so no answer is fine.
  const label =
    textOf(claims) ??
    (await oidc.fetchUserInfo(config, tokens.access_token, subject).then(textOf, () => null));
  return { subject, label: label ?? subject };
};

/** What an error is, for the log: its kind and codes, never what the provider was sent. */
export const errorKind = (error: unknown): string => {
  if (!(error instanceof Error)) return "not an Error";
  const parts = [error.name];
  if ("code" in error && typeof error.code === "string") parts.push(error.code);
  if ("error" in error && typeof error.error === "string") parts.push(error.error.slice(0, 80));
  if (error.cause instanceof Error) parts.push(error.cause.name, error.cause.message.slice(0, 200));
  return parts.join(" ");
};
