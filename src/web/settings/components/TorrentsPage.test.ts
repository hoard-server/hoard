import { expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import type { PeerPortState } from "../../../server/testing.ts";
import { eventually, testServer } from "../../testing.ts";
import { SettingsEvents } from "./model.ts";
import { TorrentsPage } from "./TorrentsPage.ts";

const role = HtmlLocator.role;
const check = role("button", { name: "Check from the internet" });
/** What the check came to; the copy buttons have a status of their own. */
const status = Locator.inside(role("region", { name: "Incoming connections" }), role("status"));
const mount = HtmlPlay.make(TorrentsPage, {});

/** Runs `program` with the page over the real app in memory, signed in. */
const play = <E>(
  peerPort: PeerPortState,
  program: (
    server: ReturnType<typeof testServer>,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<ReturnType<typeof testServer>["layer"]> | Scope.Scope>,
) => {
  const server = testServer({ peerPort });
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      const page = yield* mount;
      yield* eventually(page.expect(Locator.attr("data-port")).toHaveText("Port 52413"));
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};

test("the port is checked from the internet only when asked, and each answer is told", () => {
  const now: PeerPortState = { state: "free", reachable: true };
  return play(now, (server, page) =>
    Effect.gen(function* () {
      const asked = () => server.requests.filter((one) => one.endsWith("/port/check")).length;
      yield* page.expect(Locator.text("Free, opens with the first torrent")).toExist();
      expect(asked()).toBe(0);
      yield* page.click(check);
      yield* eventually(
        page.expect(status).toHaveText("Port 52413 is reached from the internet, by TCP."),
      );
      now.reachable = false;
      yield* page.click(check);
      yield* eventually(page.expect(status).toHaveText(/Forward it on your router/));
      now.reachable = "The site did not answer.";
      yield* page.click(check);
      yield* eventually(page.expect(status).toHaveText("The site did not answer."));
      expect(asked()).toBe(3);
    }),
  );
});

test("a port Hoard can't use can be checked again, and the way to another one is told", () => {
  const now: PeerPortState = { state: "taken", reachable: true };
  return play(now, (server, page) =>
    Effect.gen(function* () {
      yield* page.expect(Locator.text("Hoard can't use it")).toExist();
      // The other program was stopped meanwhile.
      now.state = "free";
      yield* page.click(check);
      yield* eventually(page.expect(Locator.text("Free, opens with the first torrent")).toExist());
      yield* page.expect(status).toHaveText(/is reached from the internet/);
      yield* page.expect(Locator.text("TORRENT_PORT=52414")).toExist();
      yield* page.click(role("button", { name: "Copy command" }));
      yield* eventually(
        Effect.sync(() => expect(server.state.copied).toEqual(["docker compose up -d"])),
      );
    }),
  );
});

test("a check without a sign-in asks for one", () =>
  play({ state: "open", reachable: true }, (server, page) =>
    Effect.gen(function* () {
      yield* page.expect(Locator.text("Open, torrents use it")).toExist();
      yield* Effect.promise(() => server.expireSession());
      yield* page.click(check);
      yield* eventually(
        Effect.sync(() => expect(page.root.emitted).toContainEqual(SettingsEvents.LostSession())),
      );
    }),
  ));
