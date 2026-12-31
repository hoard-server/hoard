import { Effect } from "effect";
import { Elysia, t } from "elysia";

import { CrossOrigin, PASSWORD } from "../../domain/Auth.ts";
import { OIDC_CALLBACK, OIDC_LIMITS } from "../../domain/Oidc.ts";
import type { PasswordConfirm } from "../auth/confirm.ts";
import { TICKET_LIFETIME_MS } from "../oidc/service.ts";
import { Oidc } from "../ports/Oidc.ts";
import { type Access, fromSameOrigin, overHttps, sessionCookie } from "./access.ts";

/** Holds the ticket of a sign-in at the provider, in the browser that began it. */
export const OIDC_COOKIE = "hoard_oidc";

/**
 * `Set-Cookie` for a ticket; an empty one clears it. `Lax`, unlike the session's cookie: the
 * browser comes back from another site, and must bring it.
 */
const ticketCookie = (request: Request, ticket: string): string =>
  new Bun.Cookie(OIDC_COOKIE, ticket, {
    httpOnly: true,
    sameSite: "lax",
    path: "/api/oidc",
    maxAge: ticket === "" ? 0 : TICKET_LIFETIME_MS / 1000,
    secure: overHttps(request),
  }).serialize();

/**
 * The callback at the address the browser uses, which only its `Origin` tells: behind a
 * proxy this server doesn't know its own. Called once {@link fromSameOrigin} holds.
 */
const callbackAt = (request: Request): string =>
  `${new URL(request.headers.get("origin") ?? "").origin}${OIDC_CALLBACK}`;

/** Begins a sign-in or a link: answers where to go, and gives the browser its ticket. */
const begin = (
  request: Request,
  set: { headers: Record<string, string | number> },
  linkTo: number | null,
) =>
  Effect.gen(function* () {
    if (!fromSameOrigin(request)) return yield* new CrossOrigin();
    const oidc = yield* Oidc;
    const { url, ticket } = yield* oidc.start(callbackAt(request), linkTo);
    set.headers["set-cookie"] = ticketCookie(request, ticket);
    return { url };
  });

/**
 * Signing in with OIDC, under `/api/oidc`, for people who are not signed in yet.
 *
 * - `POST /api/oidc/sign-in`: where the browser goes to sign in
 * - `GET /api/oidc/callback`: where it comes back; always answers with a redirect to a page
 */
export const oidcSignInRoutes = (access: Access) =>
  new Elysia({ prefix: "/api/oidc" })
    .post("/sign-in", async ({ request, set, status }) => {
      const result = await access.run(request, set, begin(request, set, null));
      return result.ok ? result.value : status(result.code, result.body);
    })
    .get("/callback", async ({ request }) => {
      const ticket = new Bun.CookieMap(request.headers.get("cookie") ?? "").get(OIDC_COOKIE);
      const headers = new Headers({
        "cache-control": "no-store",
        // The address holds the provider's code.
        "referrer-policy": "no-referrer",
      });
      headers.append("set-cookie", ticketCookie(request, ""));
      const result = await access.run(
        request,
        null,
        Oidc.use((oidc) => oidc.finish(ticket ?? null, new URL(request.url).search)).pipe(
          Effect.map((done) => {
            if (done.kind === "linked") return "/profile?oidc=linked";
            headers.append("set-cookie", sessionCookie(request, done.session.token));
            return "/";
          }),
          Effect.catchTag("OidcFailed", ({ problem, linking }) =>
            Effect.succeed(linking ? `/profile?oidc=${problem}` : `/sign-in?problem=${problem}`),
          ),
        ),
      );
      headers.set("location", result.ok ? result.value : "/sign-in?problem=failed");
      return new Response(null, { status: 303, headers });
    });

/** The admin's own password, asked for again before anything that decides who can sign in. */
const password = t.String({ minLength: 1, maxLength: PASSWORD.maxBytes });

const oidcBody = t.Object({
  password,
  enabled: t.Boolean(),
  issuer: t.String({ maxLength: OIDC_LIMITS.issuer }),
  clientId: t.String({ maxLength: OIDC_LIMITS.clientId }),
  clientSecret: t.Optional(t.Union([t.Null(), t.String({ maxLength: OIDC_LIMITS.clientSecret })])),
  buttonText: t.String({ maxLength: OIDC_LIMITS.buttonText }),
});

/**
 * The Authentication page and the link of one's own account, for the admin session only.
 * Whatever changes something needs the admin's password too.
 *
 * - `GET /api/settings/oidc`, `PUT /api/settings/oidc`: the provider; its secret is never answered
 * - `PUT /api/settings/oidc/only`: passwords off, or on again
 * - `POST /api/profile/oidc`: where the browser goes to link the account
 * - `POST /api/profile/oidc/unlink`: removes the link
 *
 * @param confirm - Checks the password.
 */
export const oidcRoutes = (access: Access, confirm: PasswordConfirm) =>
  access
    .guarded("admin")
    .get("/settings/oidc", async ({ request, set, status }) => {
      const result = await access.admin({ request, set }, ({ username }) =>
        Oidc.use((oidc) => oidc.settings(username)),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .put(
      "/settings/oidc",
      async ({ request, set, body, status }) => {
        const result = await access.admin({ request, set }, ({ username }) =>
          confirm
            .check(username, body.password)
            .pipe(Effect.andThen(Oidc.use((oidc) => oidc.save(username, body)))),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: oidcBody },
    )
    .put(
      "/settings/oidc/only",
      async ({ request, set, body, status }) => {
        const result = await access.admin({ request, set }, ({ username }) =>
          confirm
            .check(username, body.password)
            .pipe(Effect.andThen(Oidc.use((oidc) => oidc.setOnly(username, body.only)))),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: t.Object({ password, only: t.Boolean() }) },
    )
    .post(
      "/profile/oidc",
      async ({ request, set, body, status }) => {
        const result = await access.admin({ request, set }, ({ username, sessionId }) =>
          confirm
            .check(username, body.password)
            .pipe(Effect.andThen(begin(request, set, sessionId))),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: t.Object({ password }) },
    )
    .post(
      "/profile/oidc/unlink",
      async ({ request, set, body, status }) => {
        const result = await access.admin({ request, set }, ({ username }) =>
          confirm
            .check(username, body.password)
            .pipe(
              Effect.andThen(Oidc.use((oidc) => oidc.unlink(username))),
              Effect.as({ unlinked: true as const }),
            ),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: t.Object({ password }) },
    );
