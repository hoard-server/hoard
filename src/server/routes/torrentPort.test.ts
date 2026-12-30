import { expect, test } from "bun:test";

import { createApp } from "../app.ts";
import {
  call,
  type PeerPortState,
  signIn,
  TEST_KEY,
  TEST_ORIGIN,
  testRuntime,
} from "../testing.ts";

const CHECK = "/api/torrents/port/check";

test("only the admin is told of the port of torrents, and can have it checked", async () => {
  const now: PeerPortState = { state: "taken", reachable: false };
  const app = createApp(testRuntime(undefined, undefined, undefined, now));
  const admin = { cookie: await signIn(app), origin: TEST_ORIGIN };
  expect((await call(app, "/api/torrents/port", { key: TEST_KEY })).status).toBe(401);
  expect((await call(app, CHECK, { method: "POST", key: TEST_KEY })).status).toBe(401);
  const port = await call(app, "/api/torrents/port", admin);
  expect(await port.json()).toEqual({ port: 52413, state: "taken" });

  const check = () => call(app, CHECK, { method: "POST", ...admin });
  expect(await (await check()).json()).toEqual({ reachable: false });
  now.reachable = "The site did not answer.";
  const failed = await check();
  expect(failed.status).toBe(502);
  expect(await failed.json()).toEqual({
    error: "PortCheckFailed",
    detail: "The site did not answer.",
  });
});
