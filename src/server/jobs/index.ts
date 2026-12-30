import { Layer } from "effect";

import { enginesLayer } from "../engines/index.ts";
import type { YtdlpSource } from "../engines/ytdlp.ts";
import type { TorrentClientOptions } from "../torrents/aria2Rpc.ts";
import type { Categories } from "../ports/Categories.ts";
import type { JobRepository } from "../ports/JobRepository.ts";
import type { Jobs } from "../ports/Jobs.ts";
import type { ClaimPlugin, RecordPluginRun } from "../ports/Plugins.ts";
import type { PageLookup } from "../ports/PageLookup.ts";
import type { PeerPort } from "../ports/PeerPort.ts";
import type { Settings } from "../ports/Settings.ts";
import { hostGuardLayer, type Lookup } from "./hostGuard.ts";
import { jobCoreLayer } from "./service.ts";

/** The port peers connect to unless `TORRENT_PORT` says another; trackers refuse the usual 6881 at times. */
export const TORRENT_PORT = 52413;

/** Settings of the job core. */
export interface JobsConfig {
  /** Absolute folder all downloads stay inside. */
  readonly downloadDir: string;
  /** Secret that encrypts cookies at rest. */
  readonly secret: string;
  readonly aria2cPath: string;
  /** yt-dlp and the programs it runs, for streaming sites; asked at every spawn when an Effect. */
  readonly ytdlp: YtdlpSource;
  /** The port and the DHT of torrents; without it they use {@link TORRENT_PORT} and no DHT. */
  readonly torrents?: Omit<TorrentClientOptions, "aria2cPath">;
  /** Hosts allowed although they resolve to private addresses. */
  readonly allowedHosts: ReadonlyArray<string>;
  /** The plugin for an address; none are used when left out. */
  readonly claimPlugin?: ClaimPlugin;
  /** Keeps what came of asking one. */
  readonly recordPluginRun?: RecordPluginRun;
}

/** What tests replace. */
export interface JobsOverrides {
  readonly lookup?: Lookup;
  readonly retryWaitSeconds?: number;
}

/** {@link jobsLayer} with its name resolution and retry timing replaceable. */
export const jobsLayerWith = (
  config: JobsConfig,
  overrides: JobsOverrides,
): Layer.Layer<Jobs | PageLookup | PeerPort, never, JobRepository | Settings | Categories> => {
  const engines = enginesLayer(
    {
      aria2cPath: config.aria2cPath,
      ...(overrides.retryWaitSeconds === undefined
        ? {}
        : { retryWaitSeconds: overrides.retryWaitSeconds }),
    },
    config.ytdlp,
    config.torrents ?? { port: TORRENT_PORT, dhtFile: null },
    config.claimPlugin,
    config.recordPluginRun,
  ).pipe(Layer.provideMerge(hostGuardLayer(config.allowedHosts, overrides.lookup)));
  // The lookup serves the route too; the runtime's other services only the job core.
  return jobCoreLayer(config).pipe(Layer.provideMerge(engines));
};

/** The job core over the aria2 and yt-dlp engines, and the format lookup. */
export const jobsLayer = (
  config: JobsConfig,
): Layer.Layer<Jobs | PageLookup | PeerPort, never, JobRepository | Settings | Categories> =>
  jobsLayerWith(config, {});
