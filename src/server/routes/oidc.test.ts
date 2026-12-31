import { afterEach, describe, expect, spyOn, test } from "bun:test";

import { Effect, Layer } from "effect";

import { OIDC_BUTTON_TEXT, OIDC_CALLBACK } from "../../domain/Oidc.ts";
import { createApp } from "../app.ts";
import { type Storage, storageContext } from "../db/index.ts";
import { testProvider, TEST_CLIENT, type TestPerson } from "../oidc/provider.testing.ts";
import { Admins } from "../ports/Admins.ts";
import { TICKET_LIFETIME_MS } from "../ports/Oidc.ts";
import { OidcStore } from "../ports/OidcStore.ts";
import {
  call,
  memoryDatabase,
  signIn,
  TEST_ADMIN,
  TEST_KEY,
  TEST_ORIGIN,
  TEST_OTHER_KEY,
  testRuntime,
} from "../testing.ts";
import { SESSION_COOKIE } from "./access.ts";
import { OIDC_COOKIE } from "./oidc.ts";

const password: string = TEST_ADMIN.password;
const OWNER: TestPerson = { sub: "person-1", email: "owner@example.org" };
/** A second admin, for what one admin must not do to another. */
const SECOND = { username: "second", password: "another long password" };

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** The app with a provider beside it, and the owner signed in. */
const world = async (storage?: Layer.Layer<Storage>) => {
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  cleanups.push(() => warned.mockRestore());
  const provider = await testProvider();
  cleanups.push(provider.stop);
  const runtime = testRuntime(storage);
  cleanups.push(() => runtime.dispose());
  const app = createApp(runtime);
  const cookie = await signIn(app);

  const send = (method: string, path: string, body?: object, as = cookie) =>
    call(app, path, { method, cookie: as, origin: TEST_ORIGIN, ...(body ? { body } : {}) });
  const settings = {
    password,
    enabled: true,
    issuer: provider.issuer,
    clientId: TEST_CLIENT.id as string,
    clientSecret: TEST_CLIENT.secret as string,
    buttonText: "",
  };
  const save = (change: Partial<typeof settings> = {}) =>
    send("PUT", "/api/settings/oidc", { ...settings, ...change });

  /** Begins at `path`: where to go, and the ticket the browser holds. */
  const begin = async (path: string, body?: object, as?: string) => {
    const response = await send("POST", path, body, as);
    if (response.status !== 200) throw new Error(`Not begun: ${response.status}`);
    const { url } = (await response.json()) as { url: string };
    const set = response.headers.get("set-cookie") ?? "";
    return { url, set, ticket: new Bun.CookieMap(set).get(OIDC_COOKIE) ?? "" };
  };
  /** Comes back from the provider, as the browser does: no session cookie, as it is Strict. */
  const back = async (address: string, ticket: string | null) => {
    const { pathname, search } = new URL(address);
    expect(pathname).toBe(OIDC_CALLBACK);
    const response = await call(app, `${pathname}${search}`, {
      ...(ticket === null ? {} : { cookie: `${OIDC_COOKIE}=${ticket}` }),
    });
    expect(response.status).toBe(303);
    const cookies = response.headers.getSetCookie();
    const session = cookies
      .map((one) => new Bun.CookieMap(one).get(SESSION_COOKIE))
      .find((one) => one !== null && one !== undefined);
    return {
      to: response.headers.get("location"),
      cookies,
      session: session === undefined ? null : `${SESSION_COOKIE}=${session}`,
    };
  };
  const link = async (person = OWNER, as?: string, pass: string = password) => {
    const { url, ticket } = await begin("/api/profile/oidc", { password: pass }, as);
    return back(provider.approve(url, person), ticket);
  };
  const enter = async (person = OWNER) => {
    const { url, ticket } = await begin("/api/oidc/sign-in", undefined, "");
    return back(provider.approve(url, person), ticket);
  };
  const addSecond = async () => {
    await runtime.runPromise(
      Admins.use((admins) => admins.set(SECOND.username, SECOND.password)).pipe(Effect.orDie),
    );
    return signIn(app, SECOND);
  };
  const ways = async () => (await call(app, "/api/auth")).json();
  return {
    app,
    runtime,
    provider,
    warned,
    cookie,
    send,
    save,
    begin,
    back,
    link,
    enter,
    addSecond,
    ways,
  };
};

const only = (on: boolean, pass: string = password) => ({ password: pass, only: on });

describe("the settings", () => {
  test("are saved with the default button text, and never answer the secret", async () => {
    const { save, send, ways } = await world();
    const saved = await save();
    expect(saved.status).toBe(200);
    const text = await saved.text();
    expect(text).not.toContain(TEST_CLIENT.secret);
    expect(JSON.parse(text)).toMatchObject({
      enabled: true,
      hasSecret: true,
      buttonText: OIDC_BUTTON_TEXT,
      worked: false,
      linked: false,
      only: false,
    });
    expect(await ways()).toEqual({
      adminConfigured: true,
      passwords: true,
      oidc: OIDC_BUTTON_TEXT,
    });
    // Without a secret in the body the stored one stays.
    const renamed = await send("PUT", "/api/settings/oidc", {
      password,
      enabled: true,
      issuer: (JSON.parse(text) as { issuer: string }).issuer,
      clientId: TEST_CLIENT.id,
      buttonText: "Company account",
    });
    expect(await renamed.json()).toMatchObject({ hasSecret: true, buttonText: "Company account" });
  });

  test("need the admin's password, and a wrong one changes nothing", async () => {
    const { save, send, ways, begin } = await world();
    const wrong = await save({ password: "not the password" });
    expect(wrong.status).toBe(403);
    expect(await wrong.json()).toMatchObject({ error: "WrongPassword" });
    expect(await ways()).toMatchObject({ oidc: null });
    await save();
    expect((await send("PUT", "/api/settings/oidc/only", only(true, "nope"))).status).toBe(403);
    await expect(begin("/api/profile/oidc", { password: "nope" })).rejects.toThrow("403");
    expect((await send("POST", "/api/profile/oidc/unlink", { password: "nope" })).status).toBe(403);
  });

  test("wait after too many wrong passwords, without making the sign-in wait", async () => {
    const { save, app } = await world();
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await save({ password: "wrong" })).status);
    expect(statuses.at(-1)).toBe(429);
    expect(await signIn(app)).toContain(SESSION_COOKIE);
  });

  test("take the address of the configuration, and a slash too many", async () => {
    const { save, provider } = await world();
    const pasted = await save({ issuer: `${provider.issuer}/.well-known/openid-configuration` });
    expect(await pasted.json()).toMatchObject({ issuer: provider.issuer });
    const slashed = await save({ issuer: `${provider.issuer}/` });
    expect(await slashed.json()).toMatchObject({ issuer: provider.issuer });
  });

  test("take an http address in capitals", async () => {
    const { save, provider } = await world();
    const saved = await save({ issuer: provider.issuer.replace("http://", "HTTP://") });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ enabled: true, issuer: provider.issuer });
  });

  test("refuse a provider that does not answer, and texts that are no address", async () => {
    const { save, provider, ways } = await world();
    provider.state.down = true;
    const down = await save();
    expect(down.status).toBe(502);
    expect(await down.json()).toMatchObject({ error: "OidcUnavailable" });
    for (const issuer of ["", "auth.example.org", "ftp://auth.example.org"]) {
      expect((await save({ issuer })).status).toBe(422);
    }
    expect((await save({ clientId: " " })).status).toBe(422);
    expect(await ways()).toMatchObject({ oidc: null });
    // Off, they are kept as they are typed so far.
    expect((await save({ enabled: false, clientId: "" })).status).toBe(200);
  });

  test("are for the admin's session: no key, no other site", async () => {
    const { app, cookie } = await world();
    for (const [method, path] of [
      ["GET", "/api/settings/oidc"],
      ["PUT", "/api/settings/oidc"],
      ["PUT", "/api/settings/oidc/only"],
      ["POST", "/api/profile/oidc"],
      ["POST", "/api/profile/oidc/unlink"],
      ["GET", "/api/profile"],
      ["PATCH", "/api/profile"],
      ["POST", "/api/profile/password"],
      ["GET", "/api/profile/avatar"],
      ["PUT", "/api/profile/avatar"],
      ["DELETE", "/api/profile/avatar"],
    ] as const) {
      expect((await call(app, path, { method, key: TEST_KEY })).status).toBe(401);
      if (method === "GET") continue;
      const foreign = await call(app, path, { method, cookie, origin: "http://evil.example" });
      expect(foreign.status).toBe(403);
    }
    const foreign = await call(app, "/api/oidc/sign-in", {
      method: "POST",
      origin: "http://evil.example",
    });
    expect(foreign.status).toBe(403);
  });
});

describe("linking and signing in", () => {
  test("a linked account signs in; its ticket is Lax and for this path only", async () => {
    const { app, save, link, enter, send, begin } = await world();
    await save();
    expect(await link()).toMatchObject({ to: "/profile?oidc=linked", session: null });
    expect(await (await send("GET", "/api/profile")).json()).toMatchObject({
      username: "owner",
      link: { label: "owner@example.org", current: true },
      oidc: OIDC_BUTTON_TEXT,
    });
    const { set } = await begin("/api/oidc/sign-in", undefined, "");
    expect(set).toContain("HttpOnly");
    expect(set).toContain("SameSite=Lax");
    expect(set).toContain("Path=/api/oidc");

    const entered = await enter();
    expect(entered.to).toBe("/");
    expect(entered.cookies.some((one) => one.startsWith(`${OIDC_COOKIE}=;`))).toBe(true);
    const me = await call(app, "/api/me", { cookie: entered.session ?? "" });
    expect(await me.json()).toEqual({ kind: "admin", username: "owner" });
  });

  test("an account nobody linked signs nobody in", async () => {
    const { save, enter } = await world();
    await save();
    expect(await enter()).toMatchObject({ to: "/sign-in?problem=not-linked", session: null });
  });

  test("one account at the provider is for one admin", async () => {
    const { save, link, addSecond } = await world();
    await save();
    await link();
    const second = await addSecond();
    expect((await link(OWNER, second, SECOND.password)).to).toBe("/profile?oidc=taken");
  });

  test("the way back needs this browser's ticket, its state and its nonce", async () => {
    const { save, begin, back, provider, link } = await world();
    await save();
    await link();
    const first = await begin("/api/oidc/sign-in", undefined, "");
    const second = await begin("/api/oidc/sign-in", undefined, "");
    const answer = provider.approve(first.url, OWNER);
    expect(await back(answer, null)).toMatchObject({
      to: "/sign-in?problem=expired",
      session: null,
    });
    expect((await back(answer, "nonsense")).to).toBe("/sign-in?problem=expired");
    expect(await back(answer, second.ticket)).toMatchObject({
      to: "/sign-in?problem=failed",
      session: null,
    });
    provider.state.nonce = "replayed";
    expect(await back(answer, first.ticket)).toMatchObject({
      to: "/sign-in?problem=failed",
      session: null,
    });
  });

  test("a ticket is good for ten minutes", async () => {
    const { save, begin, back, provider, link } = await world();
    await save();
    await link();
    const { url, ticket } = await begin("/api/oidc/sign-in", undefined, "");
    const later = Date.now() + TICKET_LIFETIME_MS + 1;
    const clock = spyOn(Date, "now").mockImplementation(() => later);
    cleanups.push(() => clock.mockRestore());
    expect((await back(provider.approve(url, OWNER), ticket)).to).toBe("/sign-in?problem=expired");
  });

  test("a person may turn it down, and a wrong secret says so only in the log", async () => {
    const { save, begin, back, provider, link, warned } = await world();
    await save();
    const { url, ticket } = await begin("/api/oidc/sign-in", undefined, "");
    expect((await back(provider.deny(url), ticket)).to).toBe("/sign-in?problem=cancelled");
    await save({ clientSecret: "a-wrong-secret" });
    expect((await link()).to).toBe("/profile?oidc=failed");
    const log = Bun.inspect(warned.mock.calls);
    expect(log).toContain("invalid_client");
    expect(log).not.toContain("a-wrong-secret");
  });

  test("a session that ended meanwhile links nothing", async () => {
    const { save, begin, back, provider, send } = await world();
    await save();
    const { url, ticket } = await begin("/api/profile/oidc", { password });
    await send("POST", "/api/logout");
    expect((await back(provider.approve(url, OWNER), ticket)).to).toBe("/profile?oidc=expired");
  });

  test("a password reset from the command line takes the link away", async () => {
    const { save, link, enter, send, runtime } = await world();
    await save();
    await link();
    await send("PUT", "/api/settings/oidc/only", only(true));
    await runtime.runPromise(
      Admins.use((admins) => admins.set(TEST_ADMIN.username, "after a leak")).pipe(Effect.orDie),
    );
    expect(await enter()).toMatchObject({ to: "/sign-in?problem=not-linked", session: null });
  });

  test("a session renewed on the way keeps its cookie beside the ticket", async () => {
    const database = memoryDatabase();
    const { save, send } = await world(Layer.succeedContext(storageContext(database)));
    await save();
    database.run("UPDATE sessions SET expires_at = ?", [
      new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    ]);
    const cookies = (await send("POST", "/api/profile/oidc", { password })).headers.getSetCookie();
    expect(cookies.map((one) => one.split("=")[0]).sort()).toEqual([OIDC_COOKIE, SESSION_COOKIE]);
  });

  test("is refused while off, also for one that had begun", async () => {
    const { save, begin, back, provider } = await world();
    await expect(begin("/api/oidc/sign-in", undefined, "")).rejects.toThrow("409");
    await save();
    const { url, ticket } = await begin("/api/oidc/sign-in", undefined, "");
    await save({ enabled: false });
    expect((await back(provider.approve(url, OWNER), ticket)).to).toBe("/sign-in?problem=off");
  });

  test("asks the provider for its configuration once, however many begin", async () => {
    const { save, begin, provider } = await world();
    await save();
    const before = provider.state.discoveries;
    await Promise.all(Array.from({ length: 5 }, () => begin("/api/oidc/sign-in", undefined, "")));
    expect(provider.state.discoveries - before).toBe(1);
  });
});

describe("OIDC only", () => {
  test("needs a link of the admin that has worked", async () => {
    const { save, send, link } = await world();
    expect((await send("PUT", "/api/settings/oidc/only", only(true))).status).toBe(422);
    await save();
    expect((await send("PUT", "/api/settings/oidc/only", only(true))).status).toBe(422);
    await link();
    const on = await send("PUT", "/api/settings/oidc/only", only(true));
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ only: true, linked: true, othersUnlinked: 0 });
  });

  test("needs that link to have been used with the client as it is now", async () => {
    const { save, send, link, enter, provider, runtime, cookie } = await world();
    await save();
    await link();
    // Linked with a client that was replaced: another admin's link made the new one work.
    await runtime.runPromise(
      Effect.gen(function* () {
        const admins = yield* Admins;
        const { sessionId } = yield* admins.check(cookie.split("=")[1] ?? "");
        yield* admins.link(sessionId, {
          issuer: provider.issuer,
          clientId: "an earlier client",
          subject: OWNER.sub,
          label: "",
        });
      }).pipe(Effect.orDie),
    );
    expect((await send("PUT", "/api/settings/oidc/only", only(true))).status).toBe(422);
    expect(await (await send("GET", "/api/profile")).json()).toMatchObject({
      link: { current: false },
    });
    // A sign-in proves that the provider knows them by the same id still.
    expect((await enter()).session).not.toBeNull();
    expect((await send("PUT", "/api/settings/oidc/only", only(true))).status).toBe(200);
  });

  test("does not come back by itself with a link, once its last linked admin is gone", async () => {
    const { save, link, addSecond, send, ways, runtime } = await world();
    await save();
    await link();
    const second = await addSecond();
    await send("PUT", "/api/settings/oidc/only", only(true));
    await runtime.runPromise(
      Admins.use((admins) => admins.remove(TEST_ADMIN.username)).pipe(Effect.orDie),
    );
    expect(await ways()).toMatchObject({ passwords: true });
    expect((await link(OWNER, second, SECOND.password)).to).toBe("/profile?oidc=linked");
    expect(await ways()).toMatchObject({ passwords: true });
  });

  test("refuses passwords, keeps the sessions there are, and leaves the API keys alone", async () => {
    const { app, save, send, link, enter, ways, cookie } = await world();
    await save();
    await link();
    await send("PUT", "/api/settings/oidc/only", only(true));
    expect(await ways()).toMatchObject({ passwords: false, oidc: OIDC_BUTTON_TEXT });
    const login = await call(app, "/api/login", {
      method: "POST",
      origin: TEST_ORIGIN,
      body: TEST_ADMIN,
    });
    expect(login.status).toBe(403);
    expect(await login.json()).toMatchObject({ error: "PasswordsOff" });
    expect((await call(app, "/api/me", { cookie })).status).toBe(200);
    expect((await enter()).session).not.toBeNull();
    for (const key of [TEST_KEY, TEST_OTHER_KEY]) {
      expect(await (await call(app, "/api/me", { key })).json()).toMatchObject({ kind: "key" });
      expect((await call(app, "/api/jobs", { key })).status).toBe(200);
    }
    // The link is the way in now.
    const unlinked = await send("POST", "/api/profile/oidc/unlink", { password });
    expect(unlinked.status).toBe(409);
    expect((await send("PUT", "/api/settings/oidc/only", only(false))).status).toBe(200);
    expect((await send("POST", "/api/profile/oidc/unlink", { password })).status).toBe(200);
    expect(await signIn(app)).toContain(SESSION_COOKIE);
  });

  test("counts the admins it would keep out", async () => {
    const { save, link, addSecond, send } = await world();
    await addSecond();
    await save();
    await link();
    expect(await (await send("GET", "/api/settings/oidc")).json()).toMatchObject({
      linked: true,
      othersUnlinked: 1,
    });
  });

  test("ends when the connection changes or OIDC goes off, and not with the button", async () => {
    const { save, send, link, ways } = await world();
    await save();
    await link();
    await send("PUT", "/api/settings/oidc/only", only(true));
    await save({ buttonText: "Another text" });
    expect(await ways()).toMatchObject({ passwords: false });
    expect(await (await save({ clientSecret: "changed" })).json()).toMatchObject({
      only: false,
      worked: false,
    });
    expect(await ways()).toMatchObject({ passwords: true });
    await save();
    await link();
    await send("PUT", "/api/settings/oidc/only", only(true));
    await save({ enabled: false });
    expect(await ways()).toMatchObject({ passwords: true, oidc: null });
    await save();
    expect(await ways()).toMatchObject({ passwords: true });
  });

  test("gives way when the secret can't be read, or the command line says so", async () => {
    const { save, send, link, ways, runtime } = await world();
    await save();
    await link();
    await send("PUT", "/api/settings/oidc/only", only(true));
    const store = (change: Parameters<OidcStore["Service"]["set"]>[0]) =>
      runtime.runPromise(OidcStore.use((oidc) => oidc.set(change)));
    await store({ only: false });
    expect(await ways()).toMatchObject({ passwords: true });
    await store({ only: true });
    expect(await ways()).toMatchObject({ passwords: false });
    await store({ clientSecret: Buffer.from("not sealed by this server") });
    expect(await ways()).toMatchObject({ passwords: true, oidc: null });
    expect(await (await send("GET", "/api/settings/oidc")).json()).toMatchObject({
      secretLost: true,
    });
  });
});
