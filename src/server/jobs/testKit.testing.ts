import { Cause, Effect, Layer, ManagedRuntime, Option, Queue, Stream } from "effect";

import type { Peer } from "../../domain/Torrent.ts";
import { DEFAULT_CAPTURE_RULES } from "../../domain/captureMatch.ts";
import { BUILT_IN_CATEGORIES, type Category } from "../../domain/Category.ts";
import {
  type Cookie,
  type CreateJob,
  type Job,
  type JobCreator,
  type JobLogEntry,
  JobNotFound,
  type JobSpeed,
  LIMITS,
  type UrlRefused,
} from "../../domain/Job.ts";
import {
  DownloadEngine,
  EngineError,
  type EngineProgress,
  type EngineRequest,
  type Note,
  ResumableFailure,
} from "../ports/DownloadEngine.ts";
import {
  type LookupBusy,
  LookupFailed,
  type Resolved,
  type ResolveRequest,
} from "../../domain/Resolve.ts";
import {
  DEFAULT_SETTINGS,
  type ServerSettings,
  type SettingsChange,
} from "../../domain/Settings.ts";
import type { EjsEngine } from "../../domain/Tools.ts";
import { Categories } from "../ports/Categories.ts";
import { type JobRecord, JobRepository, type StoredTorrent } from "../ports/JobRepository.ts";
import { Metainfos } from "../ports/Metainfos.ts";
import { Jobs } from "../ports/Jobs.ts";
import { PageLookup } from "../ports/PageLookup.ts";
import { Settings } from "../ports/Settings.ts";
import {
  type TorrentLimits,
  type UploadEnded,
  type UploadLost,
  type UploadProgress,
  Uploads,
} from "../ports/Uploads.ts";

/** Who adds the jobs of tests that do not care. */
export const CREATOR: JobCreator = { createdBy: "test", createdByKeyId: null };

/** An engine whose downloads the test drives by hand. */
export const fakeEngine = () => {
  const running = new Map<
    string,
    Queue.Queue<EngineProgress, EngineError | ResumableFailure | Cause.Done>
  >();
  const started: EngineRequest[] = [];
  const notes = new Map<string, Note>();
  const discarded: string[] = [];
  /** Bytes each job last reported, which a publish reports again. */
  const done = new Map<string, number>();
  /** The name each job last reported, which a publish gives its file. */
  const names = new Map<string, string>();
  /** Jobs whose transfer finished and was not discarded since. */
  const complete = new Set<string>();
  /** Lets a test hold a publish open, or make it or `discard` fail. */
  const control = {
    publishing: false,
    publishFails: false,
    completedFails: false,
    /** What a torrent has of each of its files. */
    arrived: [] as ReadonlyArray<number>,
    publishGate: Promise.resolve(),
    discardFails: false,
    onDiscard: (_jobId: string): void => {},
  };
  /** Uploads that run, the jobs whose kept files were deleted, and the bounds last set. */
  const uploads = {
    running: new Map<string, Queue.Queue<UploadProgress, UploadEnded | UploadLost | Cause.Done>>(),
    started: [] as Array<string>,
    dropped: [] as Array<string>,
    limits: null as TorrentLimits | null,
    /** Who each job exchanges data with. */
    peers: new Map<string, ReadonlyArray<Peer>>(),
    sends: (id: string, sentBytes: number, speedBps = 100) => {
      const queue = uploads.running.get(id);
      if (!queue) throw new Error(`Not uploading: ${id}`);
      Queue.offerUnsafe(queue, { sentBytes, speedBps });
    },
    fail: (id: string, error: UploadEnded | UploadLost) => {
      const queue = uploads.running.get(id);
      if (!queue) throw new Error(`Not uploading: ${id}`);
      Queue.failCauseUnsafe(queue, Cause.fail(error));
    },
  };
  const uploadsLayer = Layer.succeed(Uploads, {
    upload: ({ jobId }) =>
      Stream.callback<UploadProgress, UploadEnded | UploadLost>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            uploads.started.push(jobId);
            uploads.running.set(jobId, queue);
          }),
          () => Effect.sync(() => void uploads.running.delete(jobId)),
        ),
      ),
    drop: ({ jobId }) => Effect.sync(() => void uploads.dropped.push(jobId)),
    peers: (id) => Effect.sync(() => uploads.peers.get(id) ?? []),
    limit: (limits) => Effect.sync(() => void (uploads.limits = limits)),
  });
  const engineLayer = Layer.succeed(DownloadEngine, {
    download: (job, note) =>
      Stream.callback<EngineProgress, EngineError | ResumableFailure>((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            started.push(job);
            notes.set(job.jobId, note);
            running.set(job.jobId, queue);
          }),
          () => Effect.sync(() => void running.delete(job.jobId)),
        ),
      ),
    completed: (job) =>
      Effect.sync(() => {
        if (control.completedFails) throw new Error("Permission denied");
        return complete.has(job.jobId);
      }),
    publish: (job, folderFor) =>
      Effect.gen(function* () {
        control.publishing = true;
        yield* Effect.promise(() => control.publishGate);
        if (control.publishFails) return yield* new EngineError({ reason: "Disk is read only" });
        const fileName = names.get(job.jobId) ?? job.fileName ?? "download";
        const sizeBytes = done.get(job.jobId) ?? 0;
        return { fileName, folder: folderFor(fileName), sizeBytes };
      }),
    arrived: () => Effect.sync(() => control.arrived),
    discard: (job) =>
      Effect.sync(() => {
        control.onDiscard(job.jobId);
        if (control.discardFails) throw new Error("Permission denied");
        discarded.push(job.jobId);
        complete.delete(job.jobId);
      }),
  });
  const queueOf = (id: string) => {
    const queue = running.get(id);
    if (!queue) throw new Error(`Not running: ${id}`);
    return queue;
  };
  return {
    layer: Layer.merge(engineLayer, uploadsLayer),
    uploads,
    running,
    started,
    discarded,
    control,
    progress: (id: string, progress: EngineProgress) => {
      done.set(id, progress.doneBytes);
      if (progress.fileName !== null) names.set(id, progress.fileName);
      return Queue.offerUnsafe(queueOf(id), progress);
    },
    /** Adds to the job's log, as the engine that runs it does. */
    note: (id: string, ...entry: Parameters<Note>) => notes.get(id)?.(...entry),
    complete: (id: string) => {
      complete.add(id);
      return Queue.endUnsafe(queueOf(id));
    },
    fail: (id: string, reason: string) =>
      Queue.failCauseUnsafe(queueOf(id), Cause.fail(new EngineError({ reason }))),
    /** Fails as an engine does that keeps what it has, such as a failed merge. */
    failKeeping: (id: string, reason: string) =>
      Queue.failCauseUnsafe(queueOf(id), Cause.fail(new ResumableFailure({ reason }))),
  };
};

/** What {@link fakeLookup} answers for a page of a streaming site. */
export const TEST_PAGE: Resolved = {
  engine: "ytdlp",
  title: "A concert",
  uploader: "The Band",
  durationSeconds: 245,
  thumbnail: "https://i.example/concert.jpg",
  heights: [2160, 1440, 1080, 720, 480],
  qualities: [
    { height: 2160, bytes: 1_800_000_000, container: "mkv" },
    { height: 1440, bytes: 900_000_000, container: "mkv" },
    { height: 1080, bytes: 420_000_000, container: "mp4" },
    { height: 720, bytes: 210_000_000, container: "mp4" },
    { height: 480, bytes: null, container: "mp4" },
  ],
  hasAudio: true,
  audio: { bytes: 4_000_000, ext: "m4a" },
  subtitles: [
    { lang: "en", name: "English", auto: false },
    { lang: "de", name: "German", auto: true },
  ],
  suggestedName: "A concert.webm",
  file: null,
};

/** What {@link fakeLookup} answers for a direct file, when asked to inspect it. */
export const TEST_FILE: Resolved = {
  engine: "aria2",
  title: "",
  uploader: null,
  durationSeconds: null,
  thumbnail: null,
  heights: [],
  qualities: [],
  hasAudio: false,
  audio: null,
  subtitles: [],
  suggestedName: "file.bin",
  file: {
    host: "files.example",
    sizeBytes: 5_000_000,
    contentType: "application/octet-stream",
    resumable: true,
  },
};

/**
 * A lookup that runs nothing: an address with `/watch` is {@link TEST_PAGE},
 * one with `/unknown` is unknown to yt-dlp, one with `/broken` fails, and
 * any other is a direct file, a torrent's for one that ends in `.torrent`. `answer` replaces that rule.
 */
export const fakeLookup = (
  answer?: (
    request: ResolveRequest,
  ) => Effect.Effect<Resolved, LookupFailed | LookupBusy | UrlRefused>,
) => {
  const asked: Array<ResolveRequest> = [];
  const byAddress = (request: ResolveRequest): Effect.Effect<Resolved, LookupFailed> => {
    if (request.url.includes("/watch")) return Effect.succeed(TEST_PAGE);
    if (request.url.includes("/unknown")) {
      return Effect.fail(new LookupFailed({ kind: "unsupported", reason: "Unsupported URL" }));
    }
    if (request.url.includes("/broken")) {
      return Effect.fail(new LookupFailed({ kind: "failed", reason: "HTTP Error 403: Forbidden" }));
    }
    return Effect.succeed(
      request.url.endsWith(".torrent")
        ? { ...TEST_FILE, suggestedName: "series.torrent" }
        : { ...TEST_FILE, title: "file", file: null },
    );
  };
  const ask = (request: ResolveRequest) =>
    Effect.suspend(() => {
      asked.push(request);
      return (answer ?? byAddress)(request);
    });
  const layer = Layer.succeed(PageLookup, {
    // As if a plugin were for this host.
    claims: (url) => new URL(url).hostname === "player.example",
    // A job's lookup is never refused as busy; an `answer` that is one is a test's mistake.
    resolve: (request) => ask(request).pipe(Effect.catchTag("LookupBusy", Effect.die)),
    // A file is probed, and an address yt-dlp does not know is a file too.
    inspect: (request) =>
      ask(request).pipe(
        Effect.map((found) =>
          found.engine === "aria2" && found.file === null
            ? { ...TEST_FILE, suggestedName: found.suggestedName }
            : found,
        ),
        Effect.catchTag("LookupFailed", (failure) =>
          failure.kind === "unsupported" || failure.kind === "unavailable"
            ? Effect.succeed({ ...TEST_FILE, suggestedName: "" })
            : Effect.fail(failure),
        ),
      ),
  });
  return { layer, asked };
};

/** Peers a test makes up: `send` gives the `.torrent` file to all who asked for one and will ask. */
export const fakeMetainfos = () => {
  const asked: Array<string> = [];
  const found = Promise.withResolvers<Uint8Array>();
  /** Web addresses torrent files were downloaded from. */
  const downloaded: Array<string> = [];
  const layer = Layer.succeed(Metainfos, {
    download: ({ url }) =>
      Effect.suspend(() => {
        downloaded.push(url);
        return Effect.promise(() => found.promise);
      }),
    fetch: (link) =>
      Effect.suspend(() => {
        asked.push(link);
        return Effect.promise(() => found.promise);
      }),
  });
  return { layer, asked, downloaded, send: (metainfo: Uint8Array) => found.resolve(metainfo) };
};

/** A job repository in memory. `records` outlives a runtime, like a database. */
export const memoryRepository = () => {
  const records = new Map<string, JobRecord>();
  const logs = new Map<string, ReadonlyArray<JobLogEntry>>();
  const speeds = new Map<string, JobSpeed>();
  const torrents = new Map<string, StoredTorrent>();
  let entries = 0;
  /**
   * After `skip` good calls of `list`, the next `fail` ones die, and so do the
   * next `updates` calls of `update`, the next `removes` calls of `remove` and
   * the next `finds` calls of `find`, the next `logs` calls of `appendLog` and
   * the next `speeds` calls of `saveSpeed`.
   */
  const faults = { skip: 0, fail: 0, updates: 0, removes: 0, finds: 0, logs: 0, speeds: 0 };
  /** How often `find` was called. */
  const calls = { find: 0 };
  const layer = Layer.succeed(JobRepository, {
    insert: (record, torrent) =>
      Effect.sync(() => {
        records.set(record.id, record);
        if (torrent !== undefined) torrents.set(record.id, torrent);
      }),
    torrent: (id) => Effect.sync(() => Option.fromUndefinedOr(torrents.get(id))),
    updateTorrent: (id, patch) =>
      Effect.sync(() => {
        const torrent = torrents.get(id);
        if (torrent !== undefined) torrents.set(id, { ...torrent, ...patch });
      }),
    jobsOfTorrent: (infoHash) =>
      Effect.sync(() =>
        [...torrents].flatMap(([id, torrent]) => (torrent.infoHash === infoHash ? [id] : [])),
      ),
    find: (id) =>
      Effect.sync(() => {
        calls.find += 1;
        if (faults.finds > 0) {
          faults.finds -= 1;
          throw new Error("Storage is unavailable");
        }
        return Option.fromUndefinedOr(records.get(id));
      }),
    list: Effect.sync(() => {
      if (faults.skip > 0) faults.skip -= 1;
      else if (faults.fail > 0) {
        faults.fail -= 1;
        throw new Error("Storage is unavailable");
      }
      return [...records.values()].map(({ cookies, ...record }) => ({
        ...record,
        hasCookies: cookies !== null,
      }));
    }),
    update: (id, patch) =>
      Effect.suspend(() => {
        if (faults.updates > 0) {
          faults.updates -= 1;
          return Effect.die(new Error("Storage is unavailable"));
        }
        const record = records.get(id);
        if (!record) return Effect.fail(new JobNotFound({ id }));
        const next = { ...record, ...patch };
        records.set(id, next);
        return Effect.succeed(next);
      }),
    reorder: (places) =>
      Effect.sync(() => {
        for (const { id, queuePosition } of places) {
          const record = records.get(id);
          if (record) records.set(id, { ...record, queuePosition });
        }
      }),
    appendLog: (id, entry) =>
      Effect.sync(() => {
        if (faults.logs > 0) {
          faults.logs -= 1;
          throw new Error("Storage is unavailable");
        }
        if (!records.has(id)) throw new Error("No such job");
        logs.set(
          id,
          [...(logs.get(id) ?? []), { ...entry, id: ++entries }].slice(-LIMITS.logEntries),
        );
      }),
    log: (id) => Effect.sync(() => logs.get(id) ?? []),
    saveSpeed: (id, speed) =>
      Effect.sync(() => {
        if (faults.speeds > 0) {
          faults.speeds -= 1;
          throw new Error("Storage is unavailable");
        }
        speeds.set(id, speed);
      }),
    speed: (id) => Effect.sync(() => Option.fromUndefinedOr(speeds.get(id))),
    remove: (id) =>
      Effect.suspend(() => {
        if (faults.removes > 0) {
          faults.removes -= 1;
          return Effect.die(new Error("Storage is unavailable"));
        }
        logs.delete(id);
        speeds.delete(id);
        torrents.delete(id);
        return Effect.succeed(records.delete(id));
      }),
  });
  return { records, speeds, torrents, faults, calls, layer };
};

/**
 * Settings in memory. `control.fails` makes reading them throw inside
 * `Effect.sync`, a defect, as the SQLite store does on a read or decode error.
 */
export const memorySettings = (initial: SettingsChange = {}) => {
  const control: { current: ServerSettings; fails: boolean; ejsEngine: EjsEngine } = {
    current: { ...DEFAULT_SETTINGS, ...initial },
    fails: false,
    ejsEngine: "quickjs",
  };
  const layer = Layer.succeed(Settings, {
    get: Effect.sync(() => {
      if (control.fails) throw new Error("Storage is unavailable");
      return control.current;
    }),
    set: (change) => Effect.sync(() => (control.current = { ...control.current, ...change })),
    ejsEngine: Effect.sync(() => {
      if (control.fails) throw new Error("Storage is unavailable");
      return control.ejsEngine;
    }),
    setEjsEngine: (engine) => Effect.sync(() => (control.ejsEngine = engine)),
    captureRules: Effect.succeed(DEFAULT_CAPTURE_RULES),
    setCaptureRules: () => Effect.die(new Error("The job core has no use for capture rules")),
  });
  return { control, layer };
};

/** The categories a new server has, in memory; `current` replaces them. Only reading works. */
export const memoryCategories = (current: ReadonlyArray<Category> = BUILT_IN_CATEGORIES) => {
  const control = { current };
  const unused = () => Effect.die(new Error("The job core only reads the categories"));
  const layer = Layer.succeed(Categories, {
    list: Effect.sync(() => control.current),
    create: unused,
    update: unused,
    remove: unused,
  });
  return { control, layer };
};

/** A job core running for one test, with `await` helpers. */
export const startJobs = (layer: Layer.Layer<Jobs>) => {
  const runtime = ManagedRuntime.make(layer);
  // Build now, as the server does, so queued jobs resume without a first call.
  runtime.runFork(Effect.void);
  const run = <A, E>(use: (jobs: Jobs["Service"]) => Effect.Effect<A, E>) =>
    runtime.runPromise(Jobs.pipe(Effect.flatMap(use)));
  return {
    run,
    /** Waits for the first state of the job that matches. */
    until: async (id: string, matches: (job: Job) => boolean): Promise<Job> => {
      const found = await run((jobs) =>
        jobs
          .watch(id)
          .pipe(
            Stream.filter(matches),
            Stream.take(1),
            Stream.runCollect,
            Effect.timeout("30 seconds"),
          ),
      );
      const [job] = found;
      if (!job) throw new Error("The job finished without reaching the expected state");
      return job;
    },
    dispose: () => runtime.dispose(),
  };
};

/** A job request with nothing optional set. */
export const request = (url: string, extra: Partial<CreateJob> = {}): CreateJob => ({
  url,
  cookies: [],
  ...extra,
});

/** A session cookie, host only unless said otherwise. */
export const cookie = (
  domain: string,
  name: string,
  value: string,
  extra: Partial<Cookie> = {},
): Cookie => ({
  domain,
  name,
  value,
  path: "/",
  secure: false,
  httpOnly: true,
  hostOnly: true,
  ...extra,
});

/** Polls until `ready` is true. */
export const eventually = async (ready: () => boolean, timeoutMs = 10_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await Bun.sleep(10);
  }
};
