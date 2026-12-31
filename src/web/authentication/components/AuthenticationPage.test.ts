import { describe, expect, test } from "bun:test";
import { Effect, type Layer, Redacted, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { testProvider, TEST_CLIENT } from "../../../server/oidc/provider.testing.ts";
import { Admins } from "../../../server/ports/Admins.ts";
import { OidcStore } from "../../../server/ports/OidcStore.ts";
import { TEST_ADMIN } from "../../../server/testing.ts";
import { eventually, testServer } from "../../testing.ts";
import { AuthenticationPage } from "./AuthenticationPage.ts";
import { draftErrors } from "./model.ts";

const role = HtmlLocator.role;
const save = role("button", { name: "Save" });
const issuer = role("textbox", { name: "Issuer address" });
const clientId = role("textbox", { name: "Client ID" });
const clientSecret = HtmlLocator.label("Client secret");
const password = HtmlLocator.label("Your password");
const dialog = role("dialog");
const mount = HtmlPlay.make(AuthenticationPage, { username: TEST_ADMIN.username });

type Page = Effect.Success<typeof mount>;

/** Runs `program` with the page over the real app in memory, signed in, and a provider beside it. */
const play = <E>(
  program: (
    server: ReturnType<typeof testServer>,
    page: Page,
    provider: Awaited<ReturnType<typeof testProvider>>,
  ) => Effect.Effect<void, E, Layer.Success<ReturnType<typeof testServer>["layer"]> | Scope.Scope>,
) => {
  const server = testServer();
  return Effect.runPromise(
    Effect.gen(function* () {
      const provider = yield* Effect.acquireRelease(
        Effect.promise(() => testProvider()),
        (one) => Effect.promise(() => one.stop()),
      );
      yield* Effect.promise(() => server.signIn());
      const page = yield* mount;
      yield* eventually(page.expect(save).toExist());
      yield* program(server, page, provider);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

/** Answers the question with the password. */
const confirm = (page: Page, button: string, secret: string = TEST_ADMIN.password) =>
  Effect.gen(function* () {
    yield* page.type(password, secret);
    yield* page.click(Locator.inside(dialog, role("button", { name: button })));
  });

/** Fills in the provider, turns it on and saves it. */
const turnOn = (page: Page, address: string) =>
  Effect.gen(function* () {
    yield* page.click(role("switch", { name: "Login with OIDC" }));
    yield* page.type(issuer, address);
    yield* page.type(clientId, TEST_CLIENT.id);
    yield* page.type(clientSecret, TEST_CLIENT.secret);
    yield* page.click(save);
    yield* confirm(page, "Save");
    yield* eventually(page.expect(Locator.text("Saved. The sign-in page shows")).toExist());
  });

test("shows the redirect address, and the usual button text", () =>
  play((_, page) =>
    Effect.gen(function* () {
      yield* eventually(page.expect(Locator.text("http://localhost/api/oidc/callback")).toExist());
      yield* page
        .expect(role("textbox", { name: "Text of the sign-in button" }))
        .toHaveValue("Login With OIDC");
      yield* page.expect(role("heading", { name: "Login with OIDC only" })).toBeAbsent();
    }),
  ));

test("asks for the password before it saves, and keeps the form when it is wrong", () =>
  play((server, page, provider) =>
    Effect.gen(function* () {
      yield* page.click(role("switch", { name: "Login with OIDC" }));
      yield* page.click(save);
      yield* page.expect(Locator.text("Enter the client ID")).toExist();
      yield* page.expect(issuer).toBeFocused();
      yield* page.type(issuer, provider.issuer);
      yield* page.type(clientId, TEST_CLIENT.id);
      yield* page.click(save);
      expect(server.requests.some((one) => one.startsWith("PUT"))).toBe(false);
      yield* confirm(page, "Save", "wrong");
      yield* eventually(page.expect(Locator.text("not your password")).toExist());
      yield* page.expect(password).toHaveValue("");
      yield* confirm(page, "Save");
      yield* eventually(page.expect(Locator.text("Saved. The sign-in page shows")).toExist());
      yield* page.expect(clientId).toHaveValue(TEST_CLIENT.id);
    }),
  ));

test("a provider that does not answer is told in the form, not in the question", () =>
  play((_, page, provider) =>
    Effect.gen(function* () {
      provider.state.down = true;
      yield* page.click(role("switch", { name: "Login with OIDC" }));
      yield* page.type(issuer, provider.issuer);
      yield* page.type(clientId, TEST_CLIENT.id);
      yield* page.click(save);
      yield* confirm(page, "Save");
      yield* eventually(page.expect(Locator.text("did not answer as an OIDC provider")).toExist());
      yield* page.expect(issuer).toHaveValue(provider.issuer);
    }),
  ));

test("offers OIDC only once the admin is linked, and turns it on and off", () =>
  play((server, page, provider) =>
    Effect.gen(function* () {
      const heading = role("heading", { name: "Login with OIDC only" });
      yield* turnOn(page, provider.issuer);
      yield* page.expect(clientSecret).toHaveValue("");
      yield* eventually(page.expect(Locator.text("Not linked yet")).toExist());
      yield* page.expect(heading).toBeAbsent();
      // What coming back from the provider does.
      yield* Effect.promise(() =>
        server.runtime.runPromise(
          Effect.gen(function* () {
            const admins = yield* Admins;
            yield* admins.link(1, {
              issuer: provider.issuer,
              clientId: TEST_CLIENT.id,
              subject: "s",
              label: "me",
            });
            yield* admins.set("second", "another long password");
            yield* OidcStore.use((oidc) => oidc.set({ worked: true }));
          }).pipe(Effect.orDie),
        ),
      );
      yield* page.click(save);
      yield* confirm(page, "Save");
      yield* eventually(page.expect(heading).toExist());
      yield* page.expect(Locator.text("1 other admin has not linked an account")).toExist();

      yield* page.click(role("button", { name: "Turn passwords off" }));
      yield* confirm(page, "Turn passwords off");
      yield* eventually(page.expect(Locator.text("Passwords are off.")).toExist());
      yield* page.click(role("button", { name: "Allow passwords again" }));
      yield* confirm(page, "Allow passwords");
      yield* eventually(page.expect(Locator.text("Passwords are allowed again.")).toExist());
    }),
  ));

describe("draftErrors", () => {
  const draft = {
    enabled: true,
    issuer: "https://auth.example.org",
    clientId: "hoard",
    clientSecret: Redacted.make(""),
    dropSecret: false,
    buttonText: "",
  };

  test("asks for nothing while OIDC is off", () => {
    expect(draftErrors({ ...draft, enabled: false, issuer: "", clientId: "" })).toEqual({
      issuer: null,
      clientId: null,
    });
    expect(draftErrors({ ...draft, enabled: false, issuer: "nonsense" }).issuer).not.toBeNull();
  });

  test("takes HTTP and HTTPS", () => {
    for (const address of ["http://auth.lan:9000/app/", "https://auth.example.org"]) {
      expect(draftErrors({ ...draft, issuer: address }).issuer).toBeNull();
    }
    expect(draftErrors({ ...draft, issuer: "auth.example.org" }).issuer).not.toBeNull();
  });
});
