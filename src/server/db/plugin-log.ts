import { and, desc, eq, lte } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Effect } from "effect";

import { PLUGIN_LIMITS } from "../../domain/Plugin.ts";
import type { PluginLog } from "../ports/PluginLog.ts";
import { bestEffort } from "./best-effort.ts";
import { jobs, pluginLog } from "./schema.ts";

/** {@link PluginLog} on SQLite. A write that fails is skipped: no download depends on it. */
export const makePluginLog = (db: BunSQLiteDatabase): PluginLog["Service"] => ({
  add: (run) =>
    bestEffort("write a plugin's log", () =>
      db.transaction((tx) => {
        tx.insert(pluginLog).values(run).run();
        const mine = eq(pluginLog.pluginId, run.pluginId);
        // The newest run past the ones kept, if there is one: it and all before it go.
        const [last] = tx
          .select({ id: pluginLog.id })
          .from(pluginLog)
          .where(mine)
          .orderBy(desc(pluginLog.id))
          .limit(1)
          .offset(PLUGIN_LIMITS.loggedRuns)
          .all();
        if (last === undefined) return;
        tx.delete(pluginLog)
          .where(and(mine, lte(pluginLog.id, last.id)))
          .run();
      }),
    ).pipe(Effect.asVoid),

  list: (pluginId) =>
    Effect.sync(() =>
      db
        .select({
          id: pluginLog.id,
          at: pluginLog.at,
          site: pluginLog.site,
          jobId: pluginLog.jobId,
          jobName: jobs.fileName,
          milliseconds: pluginLog.milliseconds,
          error: pluginLog.error,
          said: pluginLog.said,
        })
        .from(pluginLog)
        .leftJoin(jobs, eq(jobs.id, pluginLog.jobId))
        .where(eq(pluginLog.pluginId, pluginId))
        .orderBy(desc(pluginLog.id))
        .all(),
    ),

  clear: (pluginId) =>
    bestEffort("delete a plugin's log", () => {
      db.delete(pluginLog).where(eq(pluginLog.pluginId, pluginId)).run();
    }).pipe(Effect.asVoid),
});
