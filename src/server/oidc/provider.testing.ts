/** A small OpenID Connect provider on a free local port, for tests. */
import { exportJWK, generateKeyPair, SignJWT } from "jose";

/** What the provider says of the person signing in. */
export interface TestPerson {
  readonly sub: string;
  readonly email?: string;
  readonly name?: string;
}

/** The client every test provider knows. */
export const TEST_CLIENT = { id: "hoard", secret: "client-secret-client-secret" } as const;

let keys: ReturnType<typeof generateKeyPair> | undefined;

/** Starts a provider. {@link testProvider.approve} plays the person in the browser. */
export const testProvider = async () => {
  const { publicKey, privateKey } = await (keys ??= generateKeyPair("RS256"));
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  /** What each code was given for. */
  const codes = new Map<string, { readonly person: TestPerson; readonly asked: URLSearchParams }>();
  const state = {
    /** While set, the provider answers nothing but 500. */
    down: false,
    /** While set, ID tokens carry this in place of the nonce asked for. */
    nonce: null as string | null,
    /** How often the configuration was asked for. */
    discoveries: 0,
  };
  const server: Bun.Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request): Promise<Response> => {
      if (state.down) return new Response("down", { status: 500 });
      const { pathname } = new URL(request.url);
      const issuer = `http://127.0.0.1:${server.port}`;
      if (pathname === "/.well-known/openid-configuration") {
        state.discoveries++;
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          code_challenge_methods_supported: ["S256"],
        });
      }
      if (pathname === "/jwks") return Response.json({ keys: [jwk] });
      if (pathname === "/token") {
        const form = new URLSearchParams(await request.text());
        const given = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const authorization = request.headers.get("authorization");
        const challenge = new Bun.CryptoHasher("sha256")
          .update(form.get("code_verifier") ?? "")
          .digest("base64url");
        const [id, secret] = atob(authorization?.replace("Basic ", "") ?? "")
          .split(":")
          .map(decodeURIComponent);
        if (id !== TEST_CLIENT.id || secret !== TEST_CLIENT.secret) {
          return Response.json({ error: "invalid_client" }, { status: 401 });
        }
        if (
          !given ||
          given.asked.get("code_challenge") !== challenge ||
          given.asked.get("redirect_uri") !== form.get("redirect_uri")
        ) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        const { sub, ...claims } = given.person;
        const idToken = await new SignJWT({
          ...claims,
          nonce: state.nonce ?? given.asked.get("nonce"),
        })
          .setProtectedHeader({ alg: "RS256", kid: "k1" })
          .setIssuer(issuer)
          .setAudience(TEST_CLIENT.id)
          .setSubject(sub)
          .setIssuedAt()
          .setExpirationTime("5 minutes")
          .sign(privateKey);
        return Response.json({ access_token: "at", token_type: "Bearer", id_token: idToken });
      }
      return new Response("nothing here", { status: 404 });
    },
  });
  return {
    issuer: `http://127.0.0.1:${server.port}`,
    state,
    /** The person signs in at `url`: the address the browser is sent back to. */
    approve: (url: string, person: TestPerson): string => {
      const asked = new URL(url).searchParams;
      const code = crypto.randomUUID();
      codes.set(code, { person, asked });
      const back = new URL(asked.get("redirect_uri") ?? "");
      back.searchParams.set("code", code);
      back.searchParams.set("state", asked.get("state") ?? "");
      return back.href;
    },
    /** The person turns it down. */
    deny: (url: string): string => {
      const asked = new URL(url).searchParams;
      const back = new URL(asked.get("redirect_uri") ?? "");
      back.searchParams.set("error", "access_denied");
      back.searchParams.set("state", asked.get("state") ?? "");
      return back.href;
    },
    stop: () => server.stop(true),
  };
};
