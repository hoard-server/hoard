/** Commands every extension page shares: opening the settings and the dashboard. */
import { Effect, Option, Schema } from "effect";
import { Command } from "effect/ui";

import { ExtensionPage, SettingsStore } from "./Browser.ts";
import { dashboardUrl } from "./url.ts";

/** Opens the options page. */
export class OpenSettings extends Command.Service<OpenSettings>()("extension/OpenSettings", {}) {
  /** Runs over {@link ExtensionPage}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const page = yield* ExtensionPage;
      return () => Effect.ignore(page.openSettings);
    }),
  );
}

/**
 * Opens the saved server's dashboard in a new tab, at a download when one is
 * named. With no server saved there is nothing to open, so the settings open
 * instead, where one is set.
 */
export class OpenDashboard extends Command.Service<OpenDashboard>()("extension/OpenDashboard", {
  args: { download: Schema.optionalKey(Schema.String) },
}) {
  /** Runs over the saved settings and {@link ExtensionPage}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const page = yield* ExtensionPage;
      const store = yield* SettingsStore;
      return ({ download }) =>
        store.load.pipe(
          Effect.map(Option.flatMapNullishOr(({ server }) => dashboardUrl(server))),
          Effect.map(
            Option.map((url) =>
              download === undefined ? url : `${url}?${new URLSearchParams({ download })}`,
            ),
          ),
          Effect.flatMap(
            Option.match({
              onNone: () => page.openSettings,
              onSome: (url) => page.openTab(url),
            }),
          ),
          Effect.ignore,
        );
    }),
  );
}
