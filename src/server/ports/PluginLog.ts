import { Context, type Effect } from "effect";

import type { PluginRun } from "../../domain/Plugin.ts";

/** A run as it is stored: without its id, and with the plugin's. */
export interface NewPluginRun extends Omit<PluginRun, "id" | "jobName"> {
  readonly pluginId: string;
}

/** What came of asking each plugin, the newest `PLUGIN_LIMITS.loggedRuns` runs of each. */
export class PluginLog extends Context.Service<
  PluginLog,
  {
    add(run: NewPluginRun): Effect.Effect<void>;
    /** Newest first. */
    list(pluginId: string): Effect.Effect<ReadonlyArray<PluginRun>>;
    clear(pluginId: string): Effect.Effect<void>;
  }
>()("hoard/PluginLog") {}
