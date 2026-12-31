import { expect, test } from "bun:test";
import { Effect, type Layer, type Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { DEFAULT_SETTINGS } from "../../../domain/Settings.ts";
import { Settings } from "../../../server/ports/Settings.ts";
import { eventually, testServer } from "../../testing.ts";
import { UploadEvents, UploadForm } from "./UploadForm.ts";

const role = HtmlLocator.role;
const save = role("button", { name: "Save" });
const ratio = role("textbox", { name: "Ratio" });
const speed = role("textbox", { name: "Speed" });
const peers = role("textbox", { name: "Most peers for each torrent" });
const status = role("status");
const mount = HtmlPlay.make(UploadForm, {});

/** Runs `program` with the form over the real app in memory, signed in and loaded. */
const play = <E>(
  program: (
    server: ReturnType<typeof testServer>,
    page: Effect.Success<typeof mount>,
  ) => Effect.Effect<void, E, Layer.Success<ReturnType<typeof testServer>["layer"]> | Scope.Scope>,
) => {
  const server = testServer();
  return Effect.runPromise(
    Effect.gen(function* () {
      yield* Effect.promise(() => server.signIn());
      const page = yield* mount;
      yield* eventually(page.expect(save).toHaveAttribute("disabled", false));
      yield* program(server, page);
    }).pipe(Effect.provide(server.layer), Effect.scoped),
  );
};
const stored = (server: ReturnType<typeof testServer>) =>
  Effect.promise(() => server.runtime.runPromise(Settings.use((settings) => settings.get)));

test("a torrent stops when it is finished, unless a ratio is chosen and saved", () =>
  play((server, page) =>
    Effect.gen(function* () {
      yield* page.expect(role("radio", { name: "Stop" })).toBeChecked();
      // Typing a ratio chooses it, as does typing a limit.
      yield* page.type(ratio, "1,5");
      yield* page.type(speed, "2");
      yield* page.type(peers, "80");
      yield* page.click(save);
      yield* eventually(
        page
          .expect(status)
          .toHaveText(
            "Saved. Finished torrents are uploaded to a ratio of 1.5; at most 2 MiB/s for all together.",
          ),
      );
      expect(yield* stored(server)).toEqual({
        ...DEFAULT_SETTINGS,
        uploadRatio: 1.5,
        uploadSpeedLimit: 2 * 1024 ** 2,
        mostPeers: 80,
      });
      yield* page.click(role("radio", { name: "Stop" }));
      yield* page.click(role("radio", { name: "Off" }));
      yield* page.click(save);
      yield* eventually(page.expect(status).toHaveText(/Torrents stop when they are finished; no/));
      expect(yield* stored(server)).toEqual({ ...DEFAULT_SETTINGS, mostPeers: 80 });
    }),
  ));

test("a wrong number is told, focused, and not sent", () =>
  play((server, page) =>
    Effect.gen(function* () {
      yield* page.type(ratio, "0");
      yield* page.type(peers, "2.5");
      yield* page.click(save);
      yield* page.expect(Locator.text("Enter a number from 0.1 to 100, such as 1.5.")).toExist();
      yield* page.expect(Locator.text("Enter a whole number from 1 to 1000.")).toExist();
      yield* page.expect(ratio).toBeFocused();
      expect(server.requests.some((one) => one.startsWith("PATCH"))).toBe(false);
      // A field that is not in use is not wrong.
      yield* page.click(role("radio", { name: "Stop" }));
      yield* page.expect(ratio).toHaveAttribute("aria-invalid", false);
      yield* page.type(peers, "25");
      yield* page.click(save);
      yield* eventually(page.expect(status).toHaveText(/^Saved/));
    }),
  ));

test("a save without a sign-in asks for one", () =>
  play((server, page) =>
    Effect.gen(function* () {
      yield* Effect.promise(() => server.expireSession());
      yield* page.click(save);
      yield* eventually(
        Effect.sync(() => expect(page.root.emitted).toContainEqual(UploadEvents.LostSession())),
      );
    }),
  ));
