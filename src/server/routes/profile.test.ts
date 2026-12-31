import { afterEach, describe, expect, test } from "bun:test";

import { Layer } from "effect";

import { PROFILE } from "../../domain/Profile.ts";
import { createApp } from "../app.ts";
import { type Storage, storageContext } from "../db/index.ts";
import { call, memoryDatabase, signIn, TEST_ADMIN, TEST_ORIGIN, testRuntime } from "../testing.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const world = async (storage?: Layer.Layer<Storage>) => {
  const runtime = testRuntime(storage);
  cleanups.push(() => runtime.dispose());
  const app = createApp(runtime);
  const cookie = await signIn(app);
  const send = (method: string, path: string, body?: object, as = cookie) =>
    call(app, `/api/profile${path}`, {
      method,
      cookie: as,
      origin: TEST_ORIGIN,
      ...(body ? { body } : {}),
    });
  return { app, cookie, send };
};

/** The least that begins as each kind of picture. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = Buffer.from("RIFF\x04\x00\x00\x00WEBPVP8 ", "latin1");

describe("the profile", () => {
  test("starts with the username alone, and keeps a name and an email", async () => {
    const { send } = await world();
    expect(await (await send("GET", "")).json()).toMatchObject({
      username: TEST_ADMIN.username,
      displayName: null,
      email: null,
      avatar: null,
      oidc: null,
      link: null,
      passwords: true,
    });
    const named = await send("PATCH", "", { displayName: " 山田 Taro ", email: "a@example.org" });
    expect(await named.json()).toMatchObject({ displayName: "山田 Taro", email: "a@example.org" });
    const emptied = await send("PATCH", "", { displayName: "", email: " " });
    expect(await emptied.json()).toMatchObject({ displayName: null, email: null });
  });

  test("refuses a name too long and what is no email", async () => {
    const { send } = await world();
    for (const body of [
      { displayName: "x".repeat(PROFILE.nameLength + 1), email: "" },
      { displayName: "two\nlines", email: "" },
      { displayName: "", email: "nobody" },
    ]) {
      const refused = await send("PATCH", "", body);
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({ error: "ProfileRefused" });
    }
  });
});

describe("the password", () => {
  const next = "a brand new password";

  test("changes given the current one, and ends the other sessions", async () => {
    const { app, cookie, send } = await world();
    const other = await signIn(app);
    const changed = await send("POST", "/password", { current: TEST_ADMIN.password, next });
    expect(changed.status).toBe(200);
    expect((await call(app, "/api/me", { cookie })).status).toBe(200);
    expect((await call(app, "/api/me", { cookie: other })).status).toBe(401);
    await expect(signIn(app)).rejects.toThrow("401");
    expect(await signIn(app, { username: TEST_ADMIN.username, password: next })).toContain("=");
  });

  test("stays with a wrong current one, which is no lost session", async () => {
    const { app, send } = await world();
    const refused = await send("POST", "/password", { current: "wrong", next });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: "WrongPassword" });
    const short = await send("POST", "/password", { current: TEST_ADMIN.password, next: "short" });
    expect(await short.json()).toMatchObject({ error: "InvalidPassword" });
    expect(await signIn(app)).toContain("=");
  });
});

describe("the picture", () => {
  const put = (picture: Uint8Array) => ({ picture: Buffer.from(picture).toString("base64") });

  test("is kept, answered as what it is, and removed", async () => {
    const { send } = await world();
    expect((await send("GET", "/avatar")).status).toBe(404);
    const first = (await (await send("PUT", "/avatar", put(PNG))).json()) as { avatar: string };
    expect(first.avatar).toMatch(/^[0-9a-f]{16}$/);
    const answered = await send("GET", "/avatar");
    expect(answered.headers.get("content-type")).toBe("image/png");
    expect(answered.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await answered.arrayBuffer())).toEqual(PNG);
    const second = (await (await send("PUT", "/avatar", put(WEBP))).json()) as { avatar: string };
    expect(second.avatar).not.toBe(first.avatar);
    expect((await send("GET", "/avatar")).headers.get("content-type")).toBe("image/webp");
    expect(await (await send("DELETE", "/avatar")).json()).toMatchObject({ avatar: null });
  });

  test("is kept by the browser only under the address of that very picture", async () => {
    const { send } = await world();
    const { avatar } = (await (await send("PUT", "/avatar", put(PNG))).json()) as {
      avatar: string;
    };
    const caching = async (query: string) =>
      (await send("GET", `/avatar${query}`)).headers.get("cache-control");
    expect(await caching(`?v=${avatar}`)).toBe("private, max-age=31536000, immutable");
    await send("PUT", "/avatar", put(WEBP));
    expect(await caching(`?v=${avatar}`)).toBe("no-store");
    expect(await caching("")).toBe("no-store");
  });

  test("brings the cookie of a session it renewed", async () => {
    const database = memoryDatabase();
    const { send } = await world(Layer.succeedContext(storageContext(database)));
    await send("PUT", "/avatar", put(PNG));
    database.run("UPDATE sessions SET expires_at = ?", [
      new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    ]);
    const answered = await send("GET", "/avatar");
    expect(answered.headers.get("set-cookie")).toContain("hoard_session=");
    expect(answered.headers.get("content-type")).toBe("image/png");
  });

  test("is not a page, an SVG, or too large", async () => {
    const { send } = await world();
    for (const picture of [
      Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>"),
      Buffer.from("<html>"),
      Buffer.alloc(0),
      Buffer.concat([PNG, Buffer.alloc(PROFILE.avatarBytes)]),
    ]) {
      expect((await send("PUT", "/avatar", put(picture))).status).toBe(422);
    }
    expect((await send("GET", "/avatar")).status).toBe(404);
  });
});
