import { describe, expect, test } from "bun:test";
import { Effect, type Layer, Redacted, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { testProvider, TEST_CLIENT } from "../../../server/oidc/provider.testing.ts";
import { Admins } from "../../../server/ports/Admins.ts";
import { Oidc } from "../../../server/ports/Oidc.ts";
import { TEST_ADMIN } from "../../../server/testing.ts";
import { eventually, testServer } from "../../testing.ts";
import { PasswordValidation } from "./PasswordChange.ts";
import { ProfilePage } from "./ProfilePage.ts";

const role = HtmlLocator.role;
const save = role("button", { name: "Save" });
const mount = (outcome: string | null) =>
  HtmlPlay.make(ProfilePage, { username: TEST_ADMIN.username, outcome });

/** Runs `program` with the page over the real app in memory, signed in; `oidc` turns a provider on. */
const play = <E>(
  setup: { readonly outcome?: string; readonly oidc?: boolean; readonly linked?: boolean },
  program: (
    server: ReturnType<typeof testServer>,
    page: Effect.Success<ReturnType<typeof mount>>,
  ) => Effect.Effect<void, E, Layer.Success<ReturnType<typeof testServer>["layer"]> | Scope.Scope>,
) => {
  const server = testServer();
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      if (setup.oidc) {
        const provider = yield* Effect.acquireRelease(
          Effect.promise(() => testProvider()),
          (one) => Effect.promise(() => one.stop()),
        );
        yield* Effect.promise(() =>
          server.runtime.runPromise(
            Oidc.use((oidc) =>
              oidc.save(TEST_ADMIN.username, {
                enabled: true,
                issuer: provider.issuer,
                clientId: TEST_CLIENT.id,
                clientSecret: TEST_CLIENT.secret,
                buttonText: "",
              }),
            ),
          ),
        );
        if (setup.linked) {
          yield* Effect.promise(() =>
            server.runtime.runPromise(
              Admins.use((admins) =>
                admins.link(1, {
                  issuer: provider.issuer,
                  clientId: TEST_CLIENT.id,
                  subject: "s",
                  label: "me@example.org",
                }),
              ),
            ),
          );
        }
      }
      const page = yield* mount(setup.outcome ?? null);
      yield* eventually(page.expect(save).toExist());
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

describe("who the admin is", () => {
  test("says Admin, and keeps a name and an email", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.expect(Locator.text("Admin")).toExist();
        yield* page.type(role("textbox", { name: "Display name" }), "Taro");
        yield* page.type(role("textbox", { name: "Email" }), "nobody");
        yield* page.click(save);
        yield* page
          .expect(Locator.text("Enter an email address, such as name@example.org"))
          .toExist();
        yield* page.type(role("textbox", { name: "Email" }), "taro@example.org");
        yield* page.click(save);
        yield* eventually(page.expect(Locator.text("Saved.")).toExist());
        yield* eventually(page.expect(Locator.text("Taro")).toExist());
      }),
    ));

  test("stores a picture and removes it; what is none is refused", () =>
    play({}, (server, page) =>
      Effect.gen(function* () {
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
        yield* page.change(HtmlLocator.label("Upload picture"), {
          files: [new File([png], "me.png", { type: "image/png" })],
        });
        yield* eventually(page.expect(Locator.text("Your picture is saved.")).toExist());
        yield* eventually(page.expect(HtmlLocator.label("Change picture")).toExist());
        yield* page.change(HtmlLocator.label("Change picture"), {
          files: [new File(["<svg/>"], "me.svg", { type: "image/svg+xml" })],
        });
        yield* eventually(page.expect(Locator.text("must be a PNG, JPEG or WebP")).toExist());
        yield* page.click(role("button", { name: "Remove picture" }));
        yield* eventually(page.expect(HtmlLocator.label("Upload picture")).toExist());
        expect(server.requests).toContain("DELETE /api/profile/avatar");
      }),
    ));
});

describe("the password", () => {
  test("is changed in a dialog, once the current one is right", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        const current = HtmlLocator.label("Current password");
        const next = "a brand new password";
        yield* page.click(role("button", { name: "Change password" }));
        yield* page.type(current, "wrong");
        yield* page.type(HtmlLocator.label("New password"), next);
        yield* page.type(HtmlLocator.label("Repeat the new password"), next);
        yield* page.click(role("button", { name: "Save password" }));
        yield* eventually(page.expect(Locator.text("not your password")).toExist());
        yield* page.type(current, TEST_ADMIN.password);
        yield* page.click(role("button", { name: "Save password" }));
        yield* eventually(page.expect(Locator.text("Your password is changed.")).toExist());
        yield* page.expect(current).toHaveValue("");
      }),
    ));

  test("must be typed twice the same", () => {
    const secret = (text: string) => Redacted.make(text);
    const { fields } = PasswordValidation.validate(
      PasswordValidation.submit(
        PasswordValidation.init({
          current: secret("x"),
          next: secret("a brand new password"),
          confirm: secret("another password"),
        }),
      ),
    );
    expect(fields.confirm).toMatchObject({ errors: ["The passwords do not match"] });
  });
});

describe("the OIDC account", () => {
  const link = role("button", { name: "Link account" });
  const password = HtmlLocator.label("Your password");

  test("can't be linked while OIDC is off", () =>
    play({}, (_, page) =>
      Effect.gen(function* () {
        yield* page.expect(link).toBeAbsent();
        yield* page
          .expect(role("link", { name: "Authentication settings" }))
          .toHaveAttribute("href", "/settings/authentication");
      }),
    ));

  test("asks for the password, then leaves for the provider", () =>
    play({ oidc: true }, (server, page) =>
      Effect.gen(function* () {
        const go = role("button", { name: "Go to the provider" });
        yield* page.click(link);
        yield* page.click(go);
        yield* page.expect(Locator.text("Enter your password")).toExist();
        yield* page.type(password, "wrong");
        yield* page.click(go);
        yield* eventually(page.expect(Locator.text("not your password")).toExist());
        expect(server.state.left).toEqual([]);
        yield* page.type(password, TEST_ADMIN.password);
        yield* page.click(go);
        yield* eventually(Effect.sync(() => expect(server.state.left).toHaveLength(1)));
        const [left = ""] = server.state.left;
        expect(new URL(left).searchParams.get("redirect_uri")).toBe(
          "http://localhost/api/oidc/callback",
        );
      }),
    ));

  test("is unlinked with the password", () =>
    play({ oidc: true, linked: true }, (_, page) =>
      Effect.gen(function* () {
        yield* page.expect(Locator.text("Linked as me@example.org")).toExist();
        yield* page.expect(link).toBeAbsent();
        yield* page.click(role("button", { name: "Unlink" }));
        yield* page.type(password, TEST_ADMIN.password);
        yield* page.click(Locator.inside(role("dialog"), role("button", { name: "Unlink" })));
        yield* eventually(page.expect(Locator.text("Unlinked.")).toExist());
        yield* eventually(page.expect(link).toExist());
      }),
    ));

  test("says what a link came to", async () => {
    await play({ outcome: "linked" }, (_, page) =>
      page.expect(Locator.text("Linked. You can sign in with OIDC now.")).toExist(),
    );
    await play({ outcome: "taken" }, (_, page) =>
      page.expect(Locator.text("Another admin has linked that account")).toExist(),
    );
  });
});
