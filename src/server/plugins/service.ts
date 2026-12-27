/** The {@link Plugins} service over the plugins folder and GitHub. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { Effect, Layer, Option, Schema } from "effect";

import builtInMarket from "../../../market/plugins.json";
import {
  type MarketPlugin,
  MarketFile,
  matchesHost,
  PLUGIN_LIMITS,
  PluginBusy,
  PluginInfo,
  PluginNotFound,
  type PluginPackage,
  type PluginRelease,
  PluginRefused,
  PluginUnavailable,
  sharedHost,
  SOURCE,
  TAG,
} from "../../domain/Plugin.ts";
import { PluginLog } from "../ports/PluginLog.ts";
import { Plugins } from "../ports/Plugins.ts";
import { UpdateProblem } from "../tools/github.ts";
import { PluginFolder, shownPlugin, type StoredPlugin } from "./folder.ts";
import {
  digestOf,
  NotAPlugin,
  PLUGIN_HOSTS,
  type PluginHosts,
  PluginReleases,
  readAddress,
} from "./release.ts";
import { askPlugin, PluginProblem } from "./run.ts";

/** Settings of the plugins. */
export interface PluginsOptions {
  /** The plugins folder; made when the first one is installed. */
  readonly folder: string;
  readonly hosts?: PluginHosts;
  /** How long the market's list is kept before GitHub is asked again. */
  readonly marketMillis?: number;
}

/** How many releases that were shown are remembered until they are installed. */
const REMEMBERED = 50;

const decodeInfo = Schema.decodeUnknownOption(PluginInfo);

/** The list Hoard came with, for when GitHub cannot be asked. */
const BUILT_IN = Schema.decodeSync(MarketFile)(builtInMarket).plugins;

/** Runs a step, with its failure as one of the two a client is told. */
const attempt = <A>(
  run: () => Promise<A> | A,
): Effect.Effect<A, PluginRefused | PluginUnavailable> =>
  Effect.tryPromise({
    try: async () => run(),
    catch: (error) => {
      if (error instanceof NotAPlugin) return new PluginRefused({ reason: error.message });
      if (error instanceof UpdateProblem) return new PluginUnavailable({ reason: error.message });
      return new PluginUnavailable({
        reason: "The plugin could not be stored. Is the plugins folder writable, with space left?",
      });
    },
  });

/** {@link attempt} for a step that only touches the disk. */
const store = <A>(run: () => A): Effect.Effect<A, PluginUnavailable> =>
  attempt(run).pipe(
    Effect.catchTag("PluginRefused", ({ reason }) =>
      Effect.fail(new PluginUnavailable({ reason })),
    ),
  );

const same = (one: ReadonlyArray<string>, other: ReadonlyArray<string>): boolean =>
  one.length === other.length && one.every((entry, at) => entry === other[at]);

/** Runs a new plugin once, to see that it works and is what its `package.json` says. */
const checkRuns = async (script: string, { version, hoard }: PluginPackage): Promise<void> => {
  let answer: unknown;
  try {
    answer = await askPlugin({
      script,
      method: "info",
      params: {},
      proxyUrl: null,
      timeoutMs: PLUGIN_LIMITS.infoSeconds * 1000,
    });
  } catch (error) {
    if (!(error instanceof PluginProblem)) throw error;
    throw new NotAPlugin(
      `The plugin does not run here, so it was not installed. ${error.message}.`,
    );
  }
  const info = Option.getOrNull(decodeInfo(answer));
  if (
    info === null ||
    info.id !== hoard.id ||
    info.name !== hoard.name ||
    info.version !== version ||
    !same(info.match, hoard.match)
  ) {
    throw new NotAPlugin(
      "The plugin's program and its package.json disagree, so it was not installed.",
    );
  }
};

/**
 * The plugins of `options.folder`. They are read once, as the Layer is built,
 * without running any; what is in use then changes only through the service.
 */
export const pluginsLayer = ({
  folder: root,
  hosts = PLUGIN_HOSTS,
  marketMillis = 10 * 60_000,
}: PluginsOptions): Layer.Layer<Plugins, never, PluginLog> =>
  Layer.effect(
    Plugins,
    Effect.map(PluginLog, (log) => {
      const folder = new PluginFolder(root);
      const releases = new PluginReleases(hosts);
      const installed = new Map<string, StoredPlugin>();
      for (const plugin of folder.load()) {
        const { id, match } = plugin.found.hoard;
        const rival = [...installed.values()].find((one) =>
          sharedHost(match, one.found.hoard.match),
        );
        if (rival === undefined) installed.set(id, plugin);
        else
          console.warn(
            `The plugin ${id} is not used: ${rival.found.hoard.id} is for its sites too`,
          );
      }

      /** When each was removed last. What was asked of it before belongs to no later install. */
      const removedAt = new Map<string, number>();
      let changing = false;
      /** Runs one change at a time. */
      const alone = <A, E>(change: Effect.Effect<A, E>): Effect.Effect<A, E | PluginBusy> =>
        Effect.acquireUseRelease(
          Effect.suspend(() => {
            if (changing) return Effect.fail(new PluginBusy());
            changing = true;
            return Effect.void;
          }),
          () => change,
          () => Effect.sync(() => void (changing = false)),
        );

      const find = (id: string): Effect.Effect<StoredPlugin, PluginNotFound> =>
        Effect.suspend(() => {
          const plugin = installed.get(id);
          return plugin === undefined
            ? Effect.fail(new PluginNotFound({ id }))
            : Effect.succeed(plugin);
        });

      /** Refuses a plugin that would take another's place: its name, or a site of its. */
      const checkRoom = (source: string | null, { hoard: { id, match } }: PluginPackage) => {
        const holder = installed.get(id);
        if (
          holder !== undefined &&
          holder.record.source !== null &&
          holder.record.source !== source
        ) {
          throw new NotAPlugin(
            `${holder.record.source} is installed under the same name (${id}). Remove it first.`,
          );
        }
        for (const other of installed.values()) {
          if (other.found.hoard.id === id) continue;
          const host = sharedHost(match, other.found.hoard.match);
          if (host !== null) {
            throw new NotAPlugin(
              `${other.found.hoard.name} is already used for ${host}. Remove it first.`,
            );
          }
        }
      };

      /** What was new in the releases shown last, by digest, to keep with the one that is installed. */
      const shownReleases = new Map<string, PluginRelease>();

      const remember = (digest: string, release: PluginRelease | undefined): void => {
        shownReleases.delete(digest);
        if (release === undefined) return;
        shownReleases.set(digest, release);
        for (const oldest of shownReleases.keys()) {
          if (shownReleases.size <= REMEMBERED) break;
          shownReleases.delete(oldest);
        }
      };

      /** Downloads, checks and puts in place a release's files. */
      const install = async (
        source: string,
        tag: string,
        digest: string,
      ): Promise<StoredPlugin> => {
        const found = await releases.at(source, tag);
        checkRoom(source, found);
        const staged = folder.stage();
        try {
          const script = join(staged, "plugin.js");
          const sha256 = await releases.script(source, tag, script);
          // Before it runs: it must be the program shown too, when GitHub said which that was.
          if (digest !== digestOf(found, sha256) && digest !== digestOf(found, null)) {
            throw new NotAPlugin("This release has changed since it was shown. Look at it again.");
          }
          const release = shownReleases.get(digest);
          writeFileSync(join(staged, "package.json"), JSON.stringify(found, null, 2));
          await checkRuns(script, found);
          const plugin: StoredPlugin = {
            found,
            record: {
              source,
              tag,
              sha256,
              installedAt: new Date().toISOString(),
              // An update leaves a plugin that was turned off, off.
              enabled: installed.get(found.hoard.id)?.record.enabled ?? true,
              ...(release === undefined ? {} : { release }),
            },
          };
          folder.place(staged, plugin);
          installed.set(found.hoard.id, plugin);
          return plugin;
        } finally {
          folder.drop(staged);
        }
      };

      let market: { readonly plugins: ReadonlyArray<MarketPlugin>; readonly until: number } | null =
        null;

      return {
        list: Effect.sync(() =>
          [...installed.values()].map(shownPlugin).toSorted((a, b) => a.name.localeCompare(b.name)),
        ),

        sites: Effect.sync(() => ({
          match: [...installed.values()]
            .filter(({ record }) => record.enabled)
            .flatMap(({ found }) => found.hoard.match),
        })),

        market: (fresh = false) =>
          Effect.suspend(() => {
            if (!fresh && market !== null && market.until > Date.now()) {
              return Effect.succeed({ plugins: market.plugins, current: true });
            }
            return Effect.tryPromise(() => releases.market()).pipe(
              Effect.map((plugins) => {
                market = { plugins, until: Date.now() + marketMillis };
                return { plugins, current: true };
              }),
              // The last one read is newer than the one Hoard came with.
              Effect.orElseSucceed(() => ({
                plugins: market?.plugins ?? BUILT_IN,
                current: false,
              })),
            );
          }),

        claim: (url) => {
          const host = URL.parse(url)?.hostname;
          if (host === undefined) return null;
          for (const { found, record } of installed.values()) {
            if (record.enabled && matchesHost(found.hoard.match, host)) {
              return {
                id: found.hoard.id,
                name: found.hoard.name,
                script: folder.script(found.hoard.id),
              };
            }
          }
          return null;
        },

        // A run that ends after its plugin was removed leaves nothing behind.
        record: (run) => {
          if (!installed.has(run.pluginId)) return;
          if (Date.parse(run.at) < (removedAt.get(run.pluginId) ?? 0)) return;
          Effect.runSync(log.add(run));
        },

        log: (id) => find(id).pipe(Effect.andThen(log.list(id))),

        preview: (address) =>
          Effect.gen(function* () {
            const read = readAddress(address);
            if (read === null) {
              return yield* new PluginRefused({
                reason: "That is not a GitHub repository, such as https://github.com/owner/plugin.",
              });
            }
            const { source } = read;
            const { tag, found } = yield* attempt(async () =>
              read.tag === null
                ? await releases.newest(source)
                : { tag: read.tag, found: await releases.at(source, read.tag) },
            );
            yield* attempt(() => checkRoom(source, found));
            const { id, name, match } = found.hoard;
            const now = installed.get(id)?.found ?? null;
            // The plugin can be installed without it, as when GitHub's limit was reached.
            const page = yield* Effect.tryPromise(() =>
              releases.news(source, tag, now?.version ?? null),
            ).pipe(Effect.orElseSucceed(() => null));
            const digest = digestOf(found, page?.program ?? null);
            remember(
              digest,
              page?.news.find(({ version }) => version === found.version),
            );
            return {
              source,
              tag,
              latest: read.tag === null,
              id,
              name,
              version: found.version,
              description: found.description ?? null,
              digest,
              match,
              installed: now?.version ?? null,
              added: match.filter((host) => now?.hoard.match.includes(host) !== true),
              news: page?.news ?? null,
            };
          }),

        install: (source, tag, digest) =>
          !SOURCE.test(source) || !TAG.test(tag)
            ? Effect.fail(
                new PluginRefused({ reason: "That is not a repository and its release." }),
              )
            : // Left alone once it started: a page that is closed must not leave half an install.
              alone(attempt(() => install(source, tag, digest)).pipe(Effect.map(shownPlugin))).pipe(
                Effect.uninterruptible,
              ),

        setEnabled: (id, enabled) =>
          alone(
            Effect.gen(function* () {
              const plugin = yield* find(id);
              const next = { ...plugin, record: { ...plugin.record, enabled } };
              yield* store(() => folder.write(id, next.record));
              installed.set(id, next);
              return shownPlugin(next);
            }),
          ),

        remove: (id) =>
          alone(
            Effect.gen(function* () {
              yield* find(id);
              // First, so a removal that could not delete it can be asked for again.
              if (!(yield* log.clear(id))) {
                return yield* new PluginUnavailable({
                  reason:
                    "The plugin's log could not be deleted, so it was not removed. Try again.",
                });
              }
              yield* store(() => folder.remove(id));
              installed.delete(id);
              removedAt.set(id, Date.now());
              // One more run may have ended while its folder was being deleted.
              yield* log.clear(id);
            }),
          ),
      };
    }),
  );
