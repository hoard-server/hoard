import { mkdirSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { resolve } from "node:path";

import {
  Cause,
  Clock,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PubSub,
  Queue,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import { CategoryNotFound, detectCategory, OTHER } from "../../domain/Category.ts";
import {
  type Cookie,
  type CreateJob,
  type Engine,
  FileRefused,
  InvalidJobState,
  DEFAULT_MEDIA,
  isFinished,
  isRunning,
  type Job,
  JobNotFound,
  type JobState,
  LIMITS,
  type LogLevel,
  type Media,
  type RemovedFile,
  UrlRefused,
} from "../../domain/Job.ts";
import {
  DownloadEngine,
  EngineError,
  type EnginePhase,
  type EngineProgress,
  type EngineRequest,
  type Note,
  type PublishedFile,
  type TorrentRequest,
} from "../ports/DownloadEngine.ts";
import { Metainfos } from "../ports/Metainfos.ts";
import { Categories } from "../ports/Categories.ts";
import {
  type JobPatch,
  type JobRecord,
  JobRepository,
  type ListedJob,
  type StoredTorrent,
} from "../ports/JobRepository.ts";
import { Jobs, type TorrentSource } from "../ports/Jobs.ts";
import { Uploads } from "../ports/Uploads.ts";
import { PageLookup } from "../ports/PageLookup.ts";
import { Settings } from "../ports/Settings.ts";
import { type CookiesUnreadable, makeCookieCipher } from "./cookieCipher.ts";
import { sanitizeFileName } from "./fileName.ts";
import { HostGuard } from "./hostGuard.ts";
import {
  checkPublishedFile,
  deletePublishedFile,
  movePublishedFile,
  type StoredFile,
} from "./publishedFile.ts";
import {
  chosenFiles,
  mainFileName,
  sizeOf,
  TORRENT_LIMITS,
  TorrentExists,
  TorrentRefused,
  TorrentSilent,
} from "../../domain/Torrent.ts";
import { checkedChoice } from "../torrents/choice.ts";
import {
  BadTorrent,
  checkedTrackers,
  magnetLink,
  magnetTrackers,
  readMagnet,
  readTorrent,
  readTrackers,
} from "../torrents/metainfo.ts";
import { lastPlace, placesAfterMove, queueOf } from "../../domain/queue.ts";
import { checkAddress, originHeaders, originOnly } from "./requestChecks.ts";
import { makeUploadKeeper, makeUploadSpeeds } from "./uploads.ts";
import { NO_SPEED, SpeedHistory, SpeedSampler } from "./speedHistory.ts";

/** Settings of the job core itself. */
export interface JobCoreOptions {
  readonly downloadDir: string;
  readonly secret: string;
  /** First wait before a host that did not resolve is tried again. */
  readonly resolveRetryMillis?: number;
  /** Wait before scheduling is tried again after a storage error. */
  readonly storageRetryMillis?: number;
  /** How often a running download's speed is stored. */
  readonly speedStoreMillis?: number;
  /** How long a torrent keeps its place in the queue while nothing arrives. */
  readonly peersWaitMillis?: number;
  /** How long a look at a magnet link waits for its list of files. */
  readonly inspectMillis?: number;
  /** Wait before an upload is tried again after aria2 stopped. */
  readonly uploadRetryMillis?: number;
}

/** A host that did not resolve may resolve later, so starting retries it. */
class HostUnresolved extends Schema.TaggedError<HostUnresolved>()("HostUnresolved", {
  reason: Schema.String,
}) {}

/**
 * What was fetched is kept, and the job waits to be resumed: the bytes could
 * not be moved into the download folder, or the engine's `ResumableFailure`
 * (its processing failed, or a later attempt was refused or found the site down).
 */
class PublishFailed extends Schema.TaggedError<PublishFailed>()("PublishFailed", {
  reason: Schema.String,
}) {}

/** No more jobs can be added for now. */
class QueueFull extends Schema.TaggedError<QueueFull>()("QueueFull", {
  reason: Schema.String,
}) {}

/** A job whose engine is known: every job but an `auto` one that has not been looked up yet. */
type Settled<R extends JobRecord | ListedJob> = R & { readonly engine: Engine };

/** What is known of a job's file name: its own, else the last part of its address. */
const nameHint = ({ fileName, url }: Pick<Job, "fileName" | "url">): string | null =>
  fileName ?? new URL(url).pathname.split("/").at(-1) ?? null;

const isSettled = <R extends JobRecord | ListedJob>(record: R): record is Settled<R> =>
  record.engine !== "auto";

/** The state a job is in as it starts: what is not known yet has to be looked up before its transfer. */
const startState = ({ engine, sizeBytes }: JobRecord | ListedJob): JobState => {
  if (engine === "aria2") return "downloading";
  // A torrent's size is known once its list of files is.
  return engine === "torrent" && sizeBytes !== null ? "downloading" : "resolving";
};

/** Runs what reads a torrent; what is wrong with it is safe to show. */
const readingTorrent = <A>(read: () => A): Effect.Effect<A, TorrentRefused> =>
  Effect.suspend(() => {
    try {
      return Effect.succeed(read());
    } catch (error) {
      if (error instanceof BadTorrent) {
        return Effect.fail(new TorrentRefused({ reason: error.message }));
      }
      throw error;
    }
  });

/** A running job. */
interface Slot {
  fiber?: Fiber.Fiber<void>;
  /** A torrent nobody sends anything: it goes on, but its place in the queue is free. */
  waiting: boolean;
  /** Bytes per second it sends to others while it downloads. */
  uploadBps: number;
}

/** A finished download with what publishing it decided. */
type Published = PublishedFile & Pick<JobRecord, "category" | "uploading">;

/** What watchers hear: a job as it was just saved, or that it was removed. */
type Change =
  { readonly _tag: "Saved"; readonly job: Job } | { readonly _tag: "Removed"; readonly id: string };

/** A {@link Change} that carries a job. */
type Saved = Extract<Change, { readonly _tag: "Saved" }>;

const saved = (job: Job): Change => ({ _tag: "Saved", job });

/** The fields clients may see. Listed one by one so nothing else slips out. */
const publicJob = (
  record: JobRecord | ListedJob,
  waitingForPeers: boolean,
  uploadBps: number,
): Job => ({
  id: record.id,
  url: record.url,
  engine: record.engine,
  media: record.media,
  fileName: record.fileName,
  state: record.state,
  category: record.category,
  folder: record.folder,
  sizeBytes: record.sizeBytes,
  doneBytes: record.doneBytes,
  speedBps: record.speedBps,
  // A finished file is whole, and a failed one is gone.
  ...(record.pieces === null || record.state === "done" || record.state === "failed"
    ? {}
    : { pieces: record.pieces }),
  ...(waitingForPeers && isRunning(record.state) ? { waitingForPeers } : {}),
  ...(record.uploadedBytes > 0 ? { uploadedBytes: record.uploadedBytes } : {}),
  ...(record.uploading ? { uploading: true } : {}),
  ...(uploadBps > 0 ? { uploadBps } : {}),
  error: record.error,
  createdAt: record.createdAt,
  finishedAt: record.finishedAt,
  createdBy: record.createdBy,
  createdByKeyId: record.createdByKeyId,
  queuePosition: record.queuePosition,
});

/**
 * The kind of a defect, safe to log: its message can quote stored values, such
 * as a URL or cookie, so only the error's class name is used.
 */
const defectKind = (defect: unknown): string => (defect instanceof Error ? defect.name : "defect");

/** What a change that ends a run says in the job's log; `null` for one that ends none. */
const outcomeEntry = (patch: JobPatch): readonly [level: LogLevel, text: string] | null => {
  switch (patch.state) {
    case "done":
      return ["info", `Saved as ${patch.folder ? `${patch.folder}/` : ""}${patch.fileName}`];
    case "failed":
      return ["error", patch.error ?? "Unexpected error"];
    case "paused":
      return ["error", `Paused, with what it has kept: ${patch.error}`];
    case "queued":
      return ["info", "Hoard was restarted; waiting in the queue again"];
    default:
      return null;
  }
};

/** What each part of a yt-dlp job says in its log as it begins; looking the page up is its start. */
const PHASE_ENTRY: Readonly<Record<EnginePhase, string | null>> = {
  resolving: null,
  downloading: "Downloading",
  "post-processing": "Putting the file together",
};

/** The choices with each subtitle language once, as yt-dlp takes a language once. */
const withoutRepeats = (media: Media): Media => {
  if (media.subtitles === undefined) return media;
  const seen = new Set<string>();
  const subtitles = media.subtitles.filter(({ lang, auto }) => {
    const key = `${auto}:${lang}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...media, subtitles };
};

/** Rejects input that could add a line to aria2's input or cookie file, and choices for another engine. */
const validate = (input: CreateJob): Effect.Effect<URL, UrlRefused> =>
  checkAddress(input).pipe(
    Effect.filterOrFail(
      () => input.media === undefined || input.engine === "ytdlp",
      () => new UrlRefused({ reason: "Video and sound choices are only for streaming sites" }),
    ),
  );

/**
 * The job core: state changes, the concurrency limit, restart recovery, cookie
 * encryption and progress events, over any {@link DownloadEngine}.
 */
export const jobCoreLayer = (
  options: JobCoreOptions,
): Layer.Layer<
  Jobs,
  never,
  | JobRepository
  | DownloadEngine
  | Uploads
  | HostGuard
  | Settings
  | PageLookup
  | Categories
  | Metainfos
> =>
  Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const repository = yield* JobRepository;
      const engine = yield* DownloadEngine;
      const uploads = yield* Uploads;
      const guard = yield* HostGuard;
      const settings = yield* Settings;
      const categories = yield* Categories;
      const lookup = yield* PageLookup;
      const metainfos = yield* Metainfos;
      const scope = yield* Effect.scope;
      const cipher = yield* makeCookieCipher(options.secret);
      /** Serializes state changes. A running job never takes it. */
      const lock = yield* Semaphore.make(1);
      const changes = yield* PubSub.unbounded<Change>();
      const wake = yield* Queue.sliding<void>(1);
      const active = new Map<string, Slot>();
      /** How jobs ended, where storage has not accepted that yet. */
      const unrecorded = new Map<string, JobPatch>();
      /**
       * Jobs a restart stopped but could not start again. The scheduler queues
       * each one that is still recorded as downloading, so it runs again.
       */
      const stranded = new Set<string>();
      /** The speed of each running download, and of a stopped one where storage refused it. */
      const speeds = new Map<string, SpeedHistory>();
      const downloadDir = resolve(options.downloadDir);

      mkdirSync(downloadDir, { recursive: true });

      const toJob = (record: JobRecord | ListedJob): Job =>
        publicJob(
          record,
          active.get(record.id)?.waiting === true,
          active.get(record.id)?.uploadBps ?? uploading.speedOf(record.id),
        );

      const find = (id: string): Effect.Effect<JobRecord, JobNotFound> =>
        repository.find(id).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new JobNotFound({ id })),
              onSome: Effect.succeed,
            }),
          ),
        );

      /** Stores a change and tells the watchers. The job must exist. */
      const save = (id: string, patch: JobPatch): Effect.Effect<JobRecord> =>
        repository.update(id, patch).pipe(
          Effect.orDie,
          Effect.tap((record) => PubSub.publish(changes, saved(toJob(record)))),
          Effect.uninterruptible,
        );

      /** Adds to a job's log, which is only for reading: a refused entry is let go. */
      const say = (id: string, level: LogLevel, text: string) =>
        repository
          .appendLog(id, {
            at: new Date().toISOString(),
            level,
            text: text.slice(0, LIMITS.logTextLength),
          })
          .pipe(
            Effect.catchDefect((defect) =>
              Effect.logWarning(`Job ${id}: a log entry was not stored (${defectKind(defect)})`),
            ),
            Effect.uninterruptible,
          );
      /** Stores a job's speed so far. It is only for display: a refused write is let go. */
      const storeSpeed = (id: string, history: SpeedHistory): Effect.Effect<boolean> =>
        repository.saveSpeed(id, history.snapshot()).pipe(
          Effect.as(true),
          Effect.catchDefect((defect) =>
            Effect.logWarning(`Job ${id}: its speed was not stored (${defectKind(defect)})`).pipe(
              Effect.as(false),
            ),
          ),
          Effect.uninterruptible,
        );

      /**
       * Follows the speed of one run, going on from the runs before. What cannot
       * be read is not followed, or this run would take its place.
       */
      const followSpeed = (id: string) =>
        Effect.gen(function* () {
          const kept = speeds.get(id);
          const history =
            kept ?? new SpeedHistory(Option.getOrUndefined(yield* repository.speed(id)));
          speeds.set(id, history);
          const began = yield* Clock.currentTimeMillis;
          const sampler = new SpeedSampler(history, began);
          let storedAt = began;
          return {
            sample: (progress: EngineProgress) =>
              Effect.gen(function* () {
                const at = yield* Clock.currentTimeMillis;
                // A wait for peers is no time of downloading.
                sampler.sample(
                  at,
                  active.get(id)?.waiting === true ? { ...progress, phase: "resolving" } : progress,
                );
                if (at - storedAt < (options.speedStoreMillis ?? 10_000)) return;
                storedAt = at;
                yield* storeSpeed(id, history);
              }),
            // One that storage refused stays here, for whoever asks and for the next run.
            end: Effect.suspend(() =>
              history.snapshot().activeMs === 0 ? Effect.succeed(true) : storeSpeed(id, history),
            ).pipe(
              Effect.tap((stored) =>
                Effect.sync(() => {
                  if (stored) speeds.delete(id);
                }),
              ),
              Effect.asVoid,
            ),
          };
        }).pipe(
          Effect.catchDefect((defect) =>
            Effect.logWarning(
              `Job ${id}: its speed could not be read (${defectKind(defect)}) and is not followed`,
            ).pipe(Effect.as({ sample: () => Effect.void, end: Effect.void })),
          ),
        );
      const runSync = Effect.runSyncWith(yield* Effect.context<never>());

      /** The change that ends a job for good and forgets its cookies. */
      const ending = (state: JobState, patch: JobPatch = {}): JobPatch => ({
        ...patch,
        state,
        speedBps: 0,
        cookies: null,
      });

      const engineRequest = (
        record: Settled<JobRecord | ListedJob>,
        cookies: ReadonlyArray<Cookie>,
        speedLimit: number | null = null,
        torrent?: TorrentRequest,
      ): EngineRequest => ({
        jobId: record.id,
        url: record.url,
        engine: record.engine,
        media: record.media,
        directory: downloadDir,
        fileName: record.fileName,
        referer: record.referer,
        userAgent: record.userAgent,
        ...originHeaders(record.origin),
        cookies,
        speedLimit,
        ...(torrent === undefined ? {} : { torrent }),
      });

      /** What is stored of a job's torrent; `null` for a job of another kind. */
      const storedTorrent = (id: string) => Effect.map(repository.torrent(id), Option.getOrNull);

      /** A torrent whose list of files is known; `null` for any other job. */
      const knownTorrent = ({ id, engine: kind }: Pick<JobRecord, "id" | "engine">) =>
        Effect.gen(function* () {
          const stored = kind === "torrent" ? yield* storedTorrent(id) : null;
          if (stored === null || stored.metainfo === null) return null;
          const info = readTorrent(stored.metainfo);
          return {
            info,
            request: {
              metainfo: stored.metainfo,
              chosen: stored.chosen,
              ...(stored.trackers === null ? {} : { trackers: stored.trackers }),
            },
            files: chosenFiles(info, stored.chosen),
          };
        });

      /** Where a finished job's file is, and what is in it when it is a torrent's folder. */
      const storedFile = (record: JobRecord): Effect.Effect<StoredFile> =>
        Effect.map(knownTorrent(record), (torrent) =>
          torrent?.info.folder === true
            ? { ...record, contents: torrent.files.map(({ path }) => path) }
            : record,
        );

      /** The bytes of a finished download that is a torrent file. */
      const downloadedTorrentFile = (
        id: string,
      ): Effect.Effect<Uint8Array, JobNotFound | InvalidJobState | TorrentRefused> =>
        Effect.gen(function* () {
          const record = yield* find(id);
          if (record.state !== "done")
            return yield* new InvalidJobState({ id, state: record.state });
          const stored = yield* storedFile(record);
          const unread = new TorrentRefused({ reason: "The file could not be read" });
          const check = yield* Effect.try({
            try: () => checkPublishedFile(downloadDir, stored),
            catch: () => unread,
          });
          if (check.kind === "missing") {
            return yield* new TorrentRefused({ reason: "The file is no longer there" });
          }
          if (check.kind === "refused") return yield* new TorrentRefused({ reason: check.reason });
          const file = Bun.file(check.path);
          if (file.size > TORRENT_LIMITS.metainfoBytes) {
            return yield* new TorrentRefused({
              reason: "The file is too large for a torrent file",
            });
          }
          return yield* Effect.tryPromise({ try: () => file.bytes(), catch: () => unread });
        });

      /**
       * The settings last read, used when storage cannot be read right now. Read
       * once here, before any download starts, so there always are some: a store
       * that cannot be read at startup stops Hoard starting at all.
       */
      let lastSettings = yield* settings.get;
      /**
       * The settings as they are now: the speed limit is read as each download
       * starts or resumes, how many may run as the queue moves on. A storage
       * hiccup must neither fail the download, which would delete its partial
       * file, nor drop a limit the admin set: the last ones read are used, and
       * the next start reads again.
       */
      const currentSettings = settings.get.pipe(
        Effect.map((read) => (lastSettings = read)),
        // Storage failures are defects (see the Settings port), in the store and its fake.
        Effect.catchDefect((defect) =>
          Effect.logWarning(
            `The settings could not be read (${defectKind(defect)}); the last ones read are used`,
          ).pipe(Effect.map(() => lastSettings)),
        ),
      );

      /** The category for a job whose file is named so, unless a person chose one. */
      const categoryFor = (
        record: Pick<JobRecord, "category" | "categoryChosen" | "media">,
        fileName: string | null,
      ) =>
        record.categoryChosen
          ? Effect.succeed(record.category)
          : Effect.map(categories.list, (all) =>
              detectCategory(all, { fileName, media: record.media }),
            );

      const uploadSpeeds = makeUploadSpeeds(repository, options.speedStoreMillis ?? 10_000);
      /** Finished torrents that are uploaded to others. */
      const uploading = makeUploadKeeper({
        uploads,
        speeds: uploadSpeeds,
        scope,
        settings: currentSettings,
        save,
        say,
        requestOf: (record) =>
          Effect.map(knownTorrent(record), (torrent) =>
            torrent === null
              ? null
              : engineRequest({ ...record, engine: "torrent" }, [], null, torrent.request),
          ),
        retryMillis: options.uploadRetryMillis ?? 5000,
      });
      const setTorrentLimits = Effect.flatMap(currentSettings, ({ uploadSpeedLimit, mostPeers }) =>
        uploads.limit({ uploadSpeedLimit, mostPeers }),
      );

      /** An `auto` job that was never looked up has no files yet. */
      const discard = (record: JobRecord | ListedJob) =>
        isSettled(record) ? engine.discard(engineRequest(record, [])) : Effect.void;

      /** Applies the SSRF rule to the URL about to be downloaded. */
      const checkHost = (url: string) =>
        Effect.promise(() => guard.check(new URL(url).hostname)).pipe(
          Effect.flatMap((verdict) => {
            if (verdict.status === "allowed") return Effect.void;
            return Effect.fail(
              verdict.status === "refused"
                ? new EngineError({ reason: verdict.reason })
                : new HostUnresolved({ reason: verdict.reason }),
            );
          }),
        );

      /** What an engine's snapshot changes in a job. */
      const progressPatch = ({
        phase,
        fileName,
        sizeBytes,
        doneBytes,
        speedBps,
        pieces,
      }: EngineProgress) => ({
        ...(phase === undefined ? {} : { state: phase }),
        doneBytes,
        speedBps,
        ...(pieces === undefined ? {} : { pieces }),
        ...(fileName === null ? {} : { fileName }),
        ...(sizeBytes === null ? {} : { sizeBytes }),
      });

      /** A failure here must keep the files, like a refused publish. */
      const unpublishable = () =>
        Effect.fail(
          new PublishFailed({ reason: "Could not save the file to the download folder" }),
        );

      const isComplete = (record: JobRecord | ListedJob) =>
        isSettled(record)
          ? engine.completed(engineRequest(record, [])).pipe(Effect.catchCause(unpublishable))
          : Effect.succeed(false);

      /**
       * The engine an `auto` job gets: its address is looked up as the job
       * starts, and a page with media goes to yt-dlp with the default choice,
       * anything else to aria2. An address yt-dlp knows nothing about, or a
       * yt-dlp that cannot start, means a file, as before there was a choice;
       * any other failure of the lookup fails the job with its reason. Stored
       * on the job, so a pause, a resume or a restart keeps it.
       */
      const settleEngine = (record: JobRecord, cookies: ReadonlyArray<Cookie>) =>
        lookup
          .resolve({
            url: record.url,
            ...(record.referer === null ? {} : { referer: record.referer }),
            ...(record.origin === null ? {} : { origin: record.origin }),
            ...(record.userAgent === null ? {} : { userAgent: record.userAgent }),
            cookies,
          })
          .pipe(
            Effect.map(({ engine: found }) => found),
            Effect.catchTags({
              LookupFailed: (failure) =>
                failure.kind === "unsupported" || failure.kind === "unavailable"
                  ? Effect.succeed<Engine>("aria2")
                  : Effect.fail(new EngineError({ reason: failure.reason })),
              UrlRefused: ({ reason }) => Effect.fail(new EngineError({ reason })),
            }),
            Effect.flatMap((found) =>
              Effect.gen(function* () {
                const media = found === "ytdlp" ? DEFAULT_MEDIA : null;
                // As it is now: a category may have been chosen during the lookup.
                const now = yield* Effect.orDie(find(record.id));
                const saved = yield* save(record.id, {
                  engine: found,
                  media,
                  category: yield* categoryFor({ ...now, media }, nameHint(record)),
                  state: found === "ytdlp" ? "resolving" : "downloading",
                });
                yield* say(
                  record.id,
                  "info",
                  found === "ytdlp"
                    ? "The address is a page with media: yt-dlp downloads it"
                    : "The address is a file: aria2 downloads it",
                );
                return { ...saved, engine: found } satisfies Settled<JobRecord>;
              }),
            ),
          );

      /**
       * Runs a job's engine and stores how far it is.
       *
       * @param options.torrent - What a torrent job takes.
       * @param options.sortBy - The name that says its category, when it is not the one the engine finds.
       * @param options.onProgress - Told of each snapshot before it is stored.
       */
      const fetchFiles = (
        settled: Settled<JobRecord>,
        cookies: ReadonlyArray<Cookie>,
        options: {
          readonly torrent?: TorrentRequest;
          readonly sortBy?: string | null;
          readonly onProgress?: (progress: EngineProgress) => Effect.Effect<void>;
        } = {},
      ) =>
        Effect.gen(function* () {
          const { downloadSpeedLimit: speedLimit } = yield* currentSettings;
          // The name its category was last told from: the engine may find a better one.
          let sortedBy: string | null = null;
          let phase: EnginePhase = "resolving";
          /** Logs a new part of the work, and the name the engine found. */
          const logProgress = (progress: EngineProgress) =>
            Effect.gen(function* () {
              const { fileName, phase: next } = progress;
              if (fileName !== null && fileName !== (sortedBy ?? settled.fileName)) {
                yield* say(settled.id, "info", `Named ${fileName}`);
              }
              if (next === undefined || next === phase) return;
              phase = next;
              const text = PHASE_ENTRY[next];
              if (text !== null) yield* say(settled.id, "info", text);
            });
          /** The category, when a snapshot names the file anew. Asked afresh: one may be chosen meanwhile. */
          const recategorized = ({ fileName }: EngineProgress) =>
            Effect.gen(function* () {
              if (fileName === null || fileName === sortedBy) return {};
              return {
                category: yield* categoryFor(
                  yield* Effect.orDie(find(settled.id)),
                  options.sortBy ?? fileName,
                ),
              };
            });
          const note: Note = (level, text) => runSync(say(settled.id, level, text));
          const speed = yield* followSpeed(settled.id);
          yield* engine
            .download(engineRequest(settled, cookies, speedLimit, options.torrent), note)
            .pipe(
              Stream.tap((progress) => options.onProgress?.(progress) ?? Effect.void),
              Stream.tap(speed.sample),
              Stream.runForEach((progress) =>
                // A snapshot is only for display. If storage refuses it, the bytes
                // are safe and the next snapshot replaces it, so the download goes on.
                recategorized(progress).pipe(
                  Effect.flatMap((sorted) =>
                    save(settled.id, { ...progressPatch(progress), ...sorted }),
                  ),
                  Effect.tap(() => logProgress(progress)),
                  // Only once it is stored, so the next snapshot tries a refused one again.
                  Effect.tap(() => Effect.sync(() => (sortedBy = progress.fileName ?? sortedBy))),
                  Effect.catchDefect(() =>
                    Effect.logWarning(`Job ${settled.id}: a progress update was not stored`),
                  ),
                ),
              ),
              Effect.ensuring(speed.end),
              // Kept like a refused publish: paused, with its files and cookies.
              Effect.catchTag("ResumableFailure", ({ reason }) =>
                Effect.fail(new PublishFailed({ reason })),
              ),
            );
        });

      /**
       * Watches whether anything arrives for a torrent. After a while without,
       * its place in the queue goes to another job; when something comes again it
       * counts again, and nothing is stopped for it.
       */
      const watchPeers = (id: string) =>
        Effect.gen(function* () {
          const slot = active.get(id);
          const patience = options.peersWaitMillis ?? 60_000;
          let arrivedAt = yield* Clock.currentTimeMillis;
          let doneBytes = 0;
          /** What those who watch the job were told; a failed save is tried again. */
          let told = false;
          const setWaiting = (waiting: boolean) =>
            Effect.gen(function* () {
              if (slot === undefined) return;
              if (slot.waiting !== waiting) {
                slot.waiting = waiting;
                // First, as storing it may fail: the queue counts the slot, not what is stored.
                yield* Queue.offer(wake, undefined);
              }
              if (told === waiting) return;
              yield* save(id, waiting ? { speedBps: 0 } : {});
              told = waiting;
              yield* say(
                id,
                "info",
                waiting
                  ? "Nothing arrives; waiting for peers, and letting other downloads go first"
                  : "Peers are sending again",
              );
            }).pipe(
              Effect.catchDefect((defect) =>
                Effect.logWarning(`Job ${id}: its wait was not stored (${defectKind(defect)})`),
              ),
            );
          return {
            onProgress: (progress: EngineProgress) =>
              Effect.gen(function* () {
                const arrives = progress.speedBps > 0 || progress.doneBytes > doneBytes;
                doneBytes = progress.doneBytes;
                if (!arrives) return;
                arrivedAt = yield* Clock.currentTimeMillis;
                yield* setWaiting(false);
              }),
            watch: Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis;
              if (now - arrivedAt >= patience) yield* setWaiting(true);
              yield* Effect.sleep(patience / 60);
            }).pipe(Effect.forever),
          };
        });

      /** Finds the list of files of a job that was added by a magnet link, and stores it. */
      const findMetainfo = (record: Settled<JobRecord>) =>
        Effect.gen(function* () {
          yield* say(record.id, "info", "Asking peers for the list of files");
          const stored = yield* storedTorrent(record.id);
          const link =
            stored === null || stored.trackers === null
              ? record.url
              : magnetLink({ infoHash: stored.infoHash, name: record.fileName }, stored.trackers);
          const metainfo = yield* metainfos.fetch(link, downloadDir).pipe(
            // aria2 may have to start again, or still be asking for a look at the same link.
            Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 15 }),
            Effect.mapError(({ reason }) => new PublishFailed({ reason })),
          );
          const info = yield* readingTorrent(() => readTorrent(metainfo)).pipe(
            Effect.mapError(({ reason }) => new EngineError({ reason })),
          );
          yield* repository.updateTorrent(record.id, { metainfo });
          yield* say(record.id, "info", `Found the list of files: ${info.files.length}`);
          const now = yield* Effect.orDie(find(record.id));
          const saved = yield* save(record.id, {
            state: "downloading",
            fileName: info.name,
            sizeBytes: sizeOf(info.files),
            category: yield* categoryFor(now, mainFileName(info.files)),
          });
          return { ...saved, engine: record.engine } satisfies Settled<JobRecord>;
        });

      /** Transfers a torrent. Its peers are met without the rule for hosts, which is for addresses. */
      const transferTorrent = (record: Settled<JobRecord>) =>
        Effect.gen(function* () {
          const peers = yield* watchPeers(record.id);
          let { uploadedBytes } = record;
          let written = uploadedBytes;
          let sentBefore: number | null = null;
          const uploadSpeed = yield* uploadSpeeds.follow(record.id);
          const work = Effect.gen(function* () {
            const stored = yield* storedTorrent(record.id);
            const settled =
              stored !== null && stored.metainfo === null ? yield* findMetainfo(record) : record;
            const torrent = yield* knownTorrent(settled);
            if (torrent === null) return yield* new EngineError({ reason: "Its torrent is gone" });
            yield* fetchFiles(settled, [], {
              torrent: torrent.request,
              sortBy: mainFileName(torrent.files),
              onProgress: (progress) =>
                Effect.gen(function* () {
                  const slot = active.get(record.id);
                  if (slot !== undefined) slot.uploadBps = progress.uploadBps ?? 0;
                  yield* uploadSpeed.sample(progress.uploadBps ?? 0);
                  const { sentBytes = 0 } = progress;
                  // aria2 goes on from what it wrote down of the runs before. That is counted
                  // already, but for what was sent after the last look; it may also be less.
                  uploadedBytes +=
                    sentBefore === null || sentBytes < sentBefore
                      ? Math.max(0, sentBytes - uploadedBytes)
                      : sentBytes - sentBefore;
                  sentBefore = sentBytes;
                  if (uploadedBytes !== written) {
                    yield* save(record.id, { uploadedBytes }).pipe(
                      Effect.tap(() => Effect.sync(() => void (written = uploadedBytes))),
                      Effect.catchDefect(() =>
                        Effect.logWarning(`Job ${record.id}: what it uploaded was not stored`),
                      ),
                    );
                  }
                  yield* peers.onProgress(progress);
                }),
            });
            return settled;
          });
          return yield* Effect.raceFirst(work, peers.watch).pipe(Effect.ensuring(uploadSpeed.end));
        });

      /** Transfers a job, and tells `onSettled` the engine of an `auto` one once it has one. */
      const transfer = (record: JobRecord, onSettled: (settled: Settled<JobRecord>) => void) =>
        Effect.gen(function* () {
          if (isSettled(record) && (yield* isComplete(record))) return record;
          if (isSettled(record) && record.engine === "torrent")
            return yield* transferTorrent(record);
          yield* checkHost(record.url).pipe(
            Effect.retry({
              schedule: Schedule.exponential(options.resolveRetryMillis ?? 1000),
              times: 4,
              while: (error) => error._tag === "HostUnresolved",
            }),
          );
          const cookies = record.cookies ? yield* cipher.open(record.id, record.cookies) : [];
          let settled: Settled<JobRecord>;
          if (isSettled(record)) settled = record;
          else {
            settled = yield* settleEngine(record, cookies);
            onSettled(settled);
          }
          yield* fetchFiles(settled, cookies);
          return settled;
        });

      /** Writes how a job ended, then drops what the engine kept for a done one. */
      const writeOutcome = (id: string, patch: JobPatch) =>
        save(id, patch).pipe(
          Effect.tap(() => {
            const entry = outcomeEntry(patch);
            return entry === null ? Effect.void : say(id, ...entry);
          }),
          Effect.tap((record) => {
            unrecorded.delete(id);
            if (record.state !== "done") return Effect.void;
            return discard(record).pipe(
              Effect.catchCause(() => Effect.logError(`Job ${id}: could not tidy up`)),
              Effect.andThen(uploading.start(record)),
            );
          }),
        );

      /**
       * Records how a run ended. If storage refuses, the outcome is kept and the
       * scheduler writes it later.
       */
      const recordOutcome = (id: string, patch: JobPatch) =>
        writeOutcome(id, patch).pipe(
          Effect.catchCause(() => {
            unrecorded.set(id, patch);
            return Effect.logError(`Job ${id}: its outcome could not be recorded yet`);
          }),
        );

      /** Writes an outcome that is still owed, before anything else changes the job. */
      const flush = (id: string) =>
        Effect.gen(function* () {
          const patch = unrecorded.get(id);
          if (patch === undefined) return;
          const { category } = patch;
          // Its category may have been deleted since; its file is where it was put all the same.
          const gone =
            category !== undefined &&
            !(yield* categories.list).some((known) => known.id === category);
          yield* writeOutcome(id, gone ? { ...patch, category: OTHER } : patch);
        });

      /** Puts a finished transfer into the download folder. */
      const publish = (record: Settled<JobRecord | ListedJob>) =>
        Effect.gen(function* () {
          // As it is now: its category may have been chosen while it ran.
          const now = yield* find(record.id);
          const all = yield* categories.list;
          const { sortIntoFolders, uploadRatio } = yield* currentSettings;
          const torrent = yield* knownTorrent(record);
          const keep = torrent !== null && uploadRatio !== null;
          const mainName = torrent === null ? null : mainFileName(torrent.files);
          const categoryOf = (fileName: string) =>
            now.categoryChosen
              ? now.category
              : detectCategory(all, { fileName: mainName ?? fileName, media: record.media });
          const request = engineRequest(
            record,
            [],
            null,
            torrent === null ? undefined : { ...torrent.request, keep },
          );
          const file = yield* engine.publish(request, (fileName) =>
            sortIntoFolders
              ? (all.find(({ id }) => id === categoryOf(fileName))?.folder ?? "")
              : "",
          );
          // Kept by a try before, when the settings asked for uploading.
          if (torrent !== null && !keep) yield* uploads.drop(request);
          return { ...file, category: categoryOf(file.fileName), uploading: keep };
        }).pipe(Effect.catchCause(unpublishable));

      const recordPublished = (id: string, { sizeBytes, ...file }: Published) =>
        recordOutcome(
          id,
          ending("done", {
            ...file,
            sizeBytes,
            doneBytes: sizeBytes,
            error: null,
            finishedAt: new Date().toISOString(),
          }),
        );

      /** The bytes are kept: resuming goes on from them, or tries to publish them again. */
      const recordUnpublished = (id: string, { reason }: PublishFailed | HostUnresolved) =>
        recordOutcome(id, { state: "paused", speedBps: 0, error: reason });

      /** Records how a download ended. An interrupted one is not ours to record. */
      const settle = (
        record: JobRecord,
        exit: Exit.Exit<
          Published,
          EngineError | HostUnresolved | CookiesUnreadable | PublishFailed
        >,
      ): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) return;
          if (Exit.isSuccess(exit)) {
            return yield* recordPublished(record.id, exit.value);
          }
          const failure = Exit.findErrorOption(exit);
          if (Option.isSome(failure) && failure.value._tag === "PublishFailed") {
            return yield* recordUnpublished(record.id, failure.value);
          }
          // Its site's name may be found again later, so what was fetched before is kept.
          if (
            Option.isSome(failure) &&
            failure.value._tag === "HostUnresolved" &&
            record.doneBytes > 0
          ) {
            return yield* recordUnpublished(record.id, failure.value);
          }
          let reason = "Unexpected error";
          if (Option.isSome(failure)) {
            reason =
              failure.value._tag === "CookiesUnreadable"
                ? "The stored cookies cannot be decrypted; was the secret changed?"
                : failure.value.reason;
          } else {
            // Messages of defects can quote stored values, so log only the kind.
            yield* Effect.logError(
              `Job ${record.id} failed: ${defectKind(Cause.squash(exit.cause))}`,
            );
          }
          yield* discard(record).pipe(
            Effect.catchCause(() =>
              Effect.logError(`Job ${record.id}: could not delete its partial files`),
            ),
          );
          yield* recordOutcome(record.id, ending("failed", { error: reason }));
        }).pipe(
          // The slot is freed even if recording the outcome failed.
          Effect.ensuring(
            Effect.suspend(() => {
              if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)) return Effect.void;
              active.delete(record.id);
              return Queue.offer(wake, undefined);
            }),
          ),
        );

      // Only the transfer can be interrupted. Publishing and recording the outcome
      // cannot, so a pause or remove never hides a file that is already in place.
      const run = (record: JobRecord) =>
        Effect.suspend(() => {
          // An `auto` job names its engine once looked up; what follows uses that one.
          let current: JobRecord = record;
          return Effect.uninterruptibleMask((restore) =>
            restore(transfer(record, (settled) => (current = settled))).pipe(
              Effect.flatMap(publish),
              Effect.exit,
              Effect.flatMap((exit) => settle(current, exit)),
            ),
          );
        });

      /** Runs a job that is recorded as downloading, in a slot of its own. */
      const startRun = (record: JobRecord) =>
        Effect.gen(function* () {
          const slot: Slot = { waiting: false, uploadBps: 0 };
          active.set(record.id, slot);
          slot.fiber = yield* Effect.forkIn(run(record), scope);
        });

      /** How many places of the queue are taken; a torrent that waits for peers takes none. */
      const held = (): number => [...active.values()].filter(({ waiting }) => !waiting).length;

      /** Gives free slots to queued jobs, in the queue's order. */
      const fill = lock.withPermit(
        Effect.gen(function* () {
          for (const id of unrecorded.keys()) yield* flush(id);
          for (const id of stranded) {
            const record = yield* repository.find(id);
            if (Option.isSome(record) && isRunning(record.value.state) && !active.has(id)) {
              yield* save(id, { state: "queued", speedBps: 0 });
              yield* say(id, "warning", "It could not be started again; waiting in the queue");
            }
            stranded.delete(id);
          }
          const { simultaneousDownloads: most } = yield* currentSettings;
          if (held() >= most) return;
          for (const record of queueOf(yield* repository.list)) {
            if (held() >= most) return;
            if (active.has(record.id)) continue;
            const started = yield* save(record.id, { state: startState(record), error: null });
            yield* say(record.id, "info", "Started");
            yield* startRun(started);
          }
        }),
      );
      const schedule = Queue.offer(wake, undefined);

      /** Stops a running download and waits until the engine has let go. */
      const stop = (id: string) =>
        Effect.suspend(() => {
          const fiber = active.get(id)?.fiber;
          return fiber ? Fiber.interrupt(fiber) : Effect.void;
        }).pipe(Effect.ensuring(Effect.sync(() => active.delete(id))));

      /** Runs a state change alone, then lets the queue move on. */
      const change = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
        lock.withPermit(effect).pipe(Effect.ensuring(schedule), Effect.uninterruptible);

      /**
       * Stops a running download and starts it again in the same slot, so it
       * reads the settings anew and continues its partial file. Whether it did:
       * a download that finished or failed while it was stopped is not started.
       * If anything fails after the stop, the download would stay recorded as
       * downloading with nothing running it, and the scheduler starts only queued
       * jobs: so it is handed to the scheduler to be queued again, and counts as
       * not restarted. Must run under the lock.
       */
      const restart = (id: string) =>
        stop(id).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              yield* flush(id);
              const record = yield* repository.find(id);
              if (Option.isNone(record) || !isRunning(record.value.state)) return false;
              yield* say(id, "info", "Started again, for changed settings or programs");
              // Started again from the beginning: a page is looked up anew.
              yield* startRun(
                record.value.engine === "aria2"
                  ? record.value
                  : yield* save(id, { state: startState(record.value) }),
              );
              return true;
            }).pipe(
              Effect.catchCause((cause) => {
                stranded.add(id);
                return Effect.logError(
                  `Job ${id}: could not be restarted (${defectKind(Cause.squash(cause))}); it is queued again`,
                ).pipe(Effect.as(false));
              }),
            ),
          ),
        );

      /**
       * Whether a running job is yt-dlp's; no when it cannot be read. One of unknown kind is
       * only being looked up: its download starts later, with the programs in use then.
       */
      const usesYtDlp = (id: string) =>
        repository.find(id).pipe(
          Effect.map((record) => Option.isSome(record) && record.value.engine === "ytdlp"),
          Effect.catchCause((cause) =>
            Effect.logError(
              `Job ${id}: could not be read (${defectKind(Cause.squash(cause))}); it is not restarted`,
            ).pipe(Effect.as(false)),
          ),
        );

      /**
       * Checks, before anything changes, that a finished job's file may be
       * deleted: one Hoard may not delete (a link, a folder, a name that leads
       * elsewhere) fails the removal and leaves the job as it was.
       */
      const checkFinishedFile = (file: StoredFile) =>
        Effect.sync(() => checkPublishedFile(downloadDir, file)).pipe(
          Effect.flatMap((check) =>
            check.kind === "refused"
              ? Effect.fail(new FileRefused({ reason: check.reason }))
              : Effect.void,
          ),
        );

      /**
       * Deletes a finished job's file by its stored name, only inside the download
       * folder, once its job is gone. A file that is gone already is `missing`.
       * Names are unique per job: the publisher gives a later download of the
       * same name a counter, `name (1).ext`. The job is removed first so that no
       * job ever points at a name that is free again, which a later download could
       * take. A file that cannot be deleted now is kept, and the log says why.
       */
      const deleteFinishedFile = (stored: StoredFile) =>
        Effect.sync(() => deletePublishedFile(downloadDir, stored)).pipe(
          Effect.flatMap((outcome): Effect.Effect<RemovedFile> =>
            outcome.kind === "refused"
              ? Effect.logWarning(`The file was kept: ${outcome.reason}`).pipe(Effect.as("kept"))
              : Effect.succeed(outcome.kind),
          ),
          Effect.catchDefect((defect) =>
            Effect.logWarning(
              `The file could not be deleted (${defectKind(defect)}); it was kept`,
            ).pipe(Effect.as<RemovedFile>("kept")),
          ),
        );

      /** The category named so, if there is one. */
      const findCategory = (id: string) =>
        Effect.flatMap(categories.list, (all) => {
          const found = all.find((category) => category.id === id);
          return found ? Effect.succeed(found) : Effect.fail(new CategoryNotFound({ id }));
        });

      /** The job, if its state allows the change. */
      const findIn = (id: string, allowed: (state: JobState) => boolean) =>
        find(id).pipe(
          Effect.filterOrFail(
            (record) => allowed(record.state),
            (record) => new InvalidJobState({ id, state: record.state }),
          ),
        );

      yield* setTorrentLimits;
      // A restart: whatever was running is queued again and continues its file.
      for (const record of yield* repository.list) {
        if (isFinished(record.state)) {
          // Held and written by the scheduler if storage refuses it now.
          if (record.hasCookies) yield* recordOutcome(record.id, { cookies: null });
          // Left behind if deleting failed, or Hoard stopped before it did.
          yield* discard(record).pipe(
            Effect.catchCause(() => Effect.logError(`Job ${record.id}: could not tidy up`)),
          );
          if (record.uploading) yield* uploading.start({ ...record, cookies: null });
        } else if (isRunning(record.state)) {
          // Stopped after the last byte: finish it before anything can change it.
          // One job's unreadable files, or a refused write, must not keep the
          // server from starting: the outcome is held and written later.
          yield* isComplete(record).pipe(
            Effect.flatMap((complete) =>
              complete && isSettled(record)
                ? publish(record).pipe(
                    Effect.flatMap((published) => recordPublished(record.id, published)),
                  )
                : recordOutcome(record.id, { state: "queued", speedBps: 0 }),
            ),
            Effect.catch((failure) => recordUnpublished(record.id, failure)),
          );
        }
      }
      // A storage hiccup must not end scheduling for good: wait, then try again.
      const scheduler = Queue.take(wake).pipe(
        Effect.andThen(fill),
        Effect.catchDefect(() =>
          Effect.logError("Could not start queued jobs").pipe(
            Effect.andThen(Effect.sleep(options.storageRetryMillis ?? 5000)),
            Effect.andThen(schedule),
          ),
        ),
        Effect.forever,
      );
      yield* Effect.forkIn(scheduler, scope);
      yield* schedule;

      const notTorrent = Effect.fail(new TorrentRefused({ reason: "This is not a torrent" }));

      /** Which torrent is meant, and what is known of it already. */
      const identifyTorrent = (source: TorrentSource) =>
        readingTorrent(() => {
          if ("magnet" in source) return { ...readMagnet(source.magnet), info: null };
          const info = readTorrent(source.metainfo);
          return { infoHash: info.infoHash, name: info.name, link: magnetLink(info), info };
        });

      /** The trackers a torrent job asks, and whether a person set them. */
      const trackersOf = ({ id, url }: Pick<JobRecord, "id" | "url">) =>
        Effect.gen(function* () {
          const stored = yield* storedTorrent(id);
          if (stored === null) return yield* notTorrent;
          const { trackers, metainfo } = stored;
          if (trackers !== null) return { trackers, changed: true };
          return {
            trackers: metainfo === null ? magnetTrackers(url) : readTrackers(metainfo),
            changed: false,
          };
        });

      /** Fails when an unfinished job downloads this torrent: two would be in each other's way. */
      const refuseSame = (infoHash: string) =>
        Effect.gen(function* () {
          for (const id of yield* repository.jobsOfTorrent(infoHash)) {
            const job = yield* repository.find(id);
            // aria2 takes a torrent once, so one that is uploaded counts too.
            if (Option.isSome(job) && (!isFinished(job.value.state) || job.value.uploading)) {
              return yield* new TorrentExists({ id, fileName: job.value.fileName });
            }
          }
        });

      /** Adds a job to the end of the queue, unless `check` fails, which nothing else runs beside. */
      const add = <E = never>(
        record: JobRecord,
        torrent?: StoredTorrent,
        check: Effect.Effect<void, E> = Effect.void,
      ) =>
        change(
          Effect.gen(function* () {
            // Counted under the lock, so concurrent requests can't pass the cap.
            const all = yield* repository.list;
            const unfinished = all.filter((job) => !isFinished(job.state));
            if (unfinished.length >= LIMITS.unfinishedJobs) {
              return yield* new QueueFull({ reason: "Too many unfinished jobs" });
            }
            yield* check;
            const placed = { ...record, queuePosition: lastPlace(all) };
            yield* repository.insert(placed, torrent);
            yield* say(record.id, "info", "Added to the queue");
            yield* PubSub.publish(changes, saved(toJob(placed)));
            return toJob(placed);
          }),
        );

      return {
        // The creator is a label. Nothing here looks it up, checks it or acts
        // when it is revoked or signs out: a job outlives its creator.
        create: (input, { createdBy, createdByKeyId }) =>
          Effect.gen(function* () {
            const url = yield* validate(input);
            const verdict = yield* Effect.promise(() => guard.check(url.hostname));
            if (verdict.status !== "allowed") {
              return yield* new UrlRefused({ reason: verdict.reason });
            }
            if (input.category !== undefined) yield* findCategory(input.category);
            const id = crypto.randomUUID();
            const media =
              input.engine === "ytdlp" ? withoutRepeats(input.media ?? DEFAULT_MEDIA) : null;
            const fileName = input.fileName ? sanitizeFileName(input.fileName) : null;
            const record: JobRecord = {
              id,
              url: url.href,
              engine:
                (input.engine ?? "aria2") === "aria2" && lookup.claims(url.href)
                  ? "auto"
                  : (input.engine ?? "aria2"),
              // An `auto` job gets the default choice when it is settled.
              media,
              fileName,
              state: "queued",
              // Until its file is named, the address says as much as there is to go by.
              category:
                input.category ??
                detectCategory(yield* categories.list, {
                  fileName: nameHint({ fileName, url: url.href }),
                  media,
                }),
              categoryChosen: input.category !== undefined,
              folder: "",
              sizeBytes: null,
              doneBytes: 0,
              speedBps: 0,
              pieces: null,
              error: null,
              createdAt: new Date().toISOString(),
              finishedAt: null,
              referer: originOnly(input.referer),
              origin: input.origin ?? null,
              userAgent: input.userAgent ?? null,
              cookies: input.cookies.length > 0 ? yield* cipher.seal(id, input.cookies) : null,
              createdBy,
              createdByKeyId,
              // Its place is taken under the lock, below.
              queuePosition: 0,
              uploadedBytes: 0,
              uploading: false,
            };
            return yield* add(record).pipe(
              Effect.catchTag("QueueFull", ({ reason }) => Effect.fail(new UrlRefused({ reason }))),
            );
          }),

        inspectTorrent: (from) =>
          Effect.gen(function* () {
            const source =
              "link" in from
                ? {
                    metainfo: yield* metainfos
                      .download(from.link)
                      .pipe(Effect.mapError(({ reason }) => new TorrentRefused({ reason }))),
                  }
                : "job" in from
                  ? { metainfo: yield* downloadedTorrentFile(from.job) }
                  : from;
            const known = yield* identifyTorrent(source);
            yield* refuseSame(known.infoHash);
            const metainfo =
              "metainfo" in source
                ? source.metainfo
                : yield* metainfos.fetch(known.link, downloadDir).pipe(
                    Effect.mapError(({ reason }) => new TorrentRefused({ reason })),
                    Effect.timeoutOrElse({
                      duration: options.inspectMillis ?? 60_000,
                      orElse: () => Effect.fail(new TorrentSilent({})),
                    }),
                  );
            const info = known.info ?? (yield* readingTorrent(() => readTorrent(metainfo)));
            return { info, metainfo: Buffer.from(metainfo).toString("base64") };
          }),

        createTorrent: ({ source, chosen: wanted, category }, { createdBy, createdByKeyId }) =>
          Effect.gen(function* () {
            const { info, infoHash, name, link } = yield* identifyTorrent(source);
            if (info === null && wanted !== null) {
              return yield* new TorrentRefused({ reason: "The list of files is not known yet" });
            }
            const chosen = info && (yield* readingTorrent(() => checkedChoice(info, wanted)));
            const files = info && chosenFiles(info, chosen);
            if (category !== undefined) yield* findCategory(category);
            const record: JobRecord = {
              id: crypto.randomUUID(),
              url: link,
              engine: "torrent",
              media: null,
              fileName: name,
              state: "queued",
              category:
                category ??
                detectCategory(yield* categories.list, {
                  fileName: files === null ? name : mainFileName(files),
                  media: null,
                }),
              categoryChosen: category !== undefined,
              folder: "",
              sizeBytes: files && sizeOf(files),
              doneBytes: 0,
              speedBps: 0,
              pieces: null,
              error: null,
              createdAt: new Date().toISOString(),
              finishedAt: null,
              referer: null,
              origin: null,
              userAgent: null,
              cookies: null,
              createdBy,
              createdByKeyId,
              // Its place is taken under the lock, by `add`.
              queuePosition: 0,
              uploadedBytes: 0,
              uploading: false,
            };
            const metainfo = "metainfo" in source ? source.metainfo : null;
            return yield* add(
              record,
              { infoHash, metainfo, chosen, trackers: null, uploadSpeed: null },
              refuseSame(infoHash),
            ).pipe(
              Effect.catchTag("QueueFull", ({ reason }) =>
                Effect.fail(new TorrentRefused({ reason })),
              ),
            );
          }),

        torrent: (id) =>
          Effect.gen(function* () {
            yield* find(id);
            const stored = yield* storedTorrent(id);
            if (stored === null) return yield* notTorrent;
            const { metainfo, chosen } = stored;
            return { info: metainfo && readTorrent(metainfo), chosen };
          }),

        filesArrived: (id) =>
          Effect.gen(function* () {
            const record = yield* find(id);
            if (record.engine !== "torrent") return yield* notTorrent;
            const torrent = yield* knownTorrent(record);
            if (torrent === null) return { doneBytes: [], chosen: null };
            if (record.state === "done") {
              const taken = new Set(torrent.files.map(({ index }) => index));
              return {
                doneBytes: torrent.info.files.map(({ index, sizeBytes }) =>
                  taken.has(index) ? sizeBytes : 0,
                ),
                chosen: torrent.request.chosen,
              };
            }
            const request = engineRequest(
              { ...record, engine: record.engine },
              [],
              null,
              torrent.request,
            );
            return {
              doneBytes: yield* engine.arrived(request),
              chosen: torrent.request.chosen,
            };
          }),

        chooseFiles: (id, wanted) =>
          change(
            Effect.gen(function* () {
              const unfinished = (state: JobState) => !isFinished(state);
              const before = yield* findIn(id, unfinished);
              if (before.engine !== "torrent") return yield* notTorrent;
              const torrent = yield* knownTorrent(before);
              if (torrent === null) {
                return yield* new TorrentRefused({ reason: "The list of files is not known yet" });
              }
              const { info } = torrent;
              const chosen = yield* readingTorrent(() => checkedChoice(info, wanted));
              yield* stop(id);
              // It may have finished while it was being stopped.
              yield* flush(id);
              const record = yield* findIn(id, unfinished);
              // Not knowing is no reason to change it: what is here may be all of the old choice.
              const arrived = yield* isComplete(record).pipe(
                Effect.mapError(({ reason }) => new TorrentRefused({ reason })),
              );
              if (!arrived) {
                const files = chosenFiles(info, chosen);
                const { metainfo } = torrent.request;
                const bytes = yield* engine.arrived(
                  engineRequest({ ...record, engine: "torrent" }, [], null, { metainfo, chosen }),
                );
                yield* repository.updateTorrent(id, { chosen });
                yield* save(id, {
                  sizeBytes: sizeOf(files),
                  doneBytes: info.files.reduce(
                    (sum, file, at) => sum + (files.includes(file) ? (bytes[at] ?? 0) : 0),
                    0,
                  ),
                  category: yield* categoryFor(record, mainFileName(files)),
                });
                yield* say(id, "info", `Takes ${files.length} of ${info.files.length} files`);
              }
              if (isRunning(record.state)) yield* restart(id);
              if (arrived) {
                return yield* new TorrentRefused({
                  reason: "All its files have arrived already; they only need to be saved",
                });
              }
              return toJob(yield* find(id));
            }).pipe(
              // Stopped and not started again: the scheduler queues it if it is recorded as running.
              Effect.onError(() => Effect.sync(() => active.has(id) || stranded.add(id))),
            ),
          ),

        get: (id) => find(id).pipe(Effect.map(toJob)),

        diskSpace: Effect.tryPromise(() => statfs(downloadDir)).pipe(
          // `bavail`: what is kept for root is not free for Hoard.
          Effect.map(({ bavail, blocks, bsize }) => ({
            freeBytes: bavail * bsize,
            totalBytes: blocks * bsize,
          })),
          Effect.orElseSucceed(() => ({ freeBytes: null, totalBytes: null })),
        ),

        log: (id) => find(id).pipe(Effect.andThen(repository.log(id))),

        speed: (id) =>
          Effect.gen(function* () {
            yield* find(id);
            const live = speeds.get(id);
            const download =
              live?.snapshot() ?? Option.getOrElse(yield* repository.speed(id), () => NO_SPEED);
            const upload = yield* uploadSpeeds.of(id);
            return upload === null ? download : { ...download, upload };
          }),

        list: repository.list.pipe(Effect.map((records) => records.map(toJob).reverse())),

        pause: (id) =>
          change(
            Effect.gen(function* () {
              const pausable = (state: JobState) => !isFinished(state) && state !== "paused";
              yield* findIn(id, pausable);
              yield* stop(id);
              // It may have finished while it was being stopped.
              yield* flush(id);
              yield* findIn(id, pausable);
              const paused = yield* save(id, { state: "paused", speedBps: 0 });
              yield* say(id, "info", "Paused");
              return toJob(paused);
            }),
          ),

        resume: (id) =>
          change(
            Effect.gen(function* () {
              yield* findIn(id, (state) => state === "paused");
              // To the end of the queue: it does not jump over jobs that kept waiting.
              const queuePosition = lastPlace(yield* repository.list);
              const resumed = yield* save(id, { state: "queued", error: null, queuePosition });
              yield* say(id, "info", "Resumed; waiting in the queue");
              return toJob(resumed);
            }),
          ),

        move: (id, before) =>
          change(
            Effect.gen(function* () {
              let job = toJob(yield* findIn(id, (state) => state === "queued"));
              const target = before === null ? null : yield* find(before);
              const records = yield* repository.list;
              const moved = placesAfterMove(records, id, target);
              if (moved.length === 0) return job;
              yield* repository.reorder(moved);
              // Every job whose place changed is told, not only the one that was moved. Nothing is
              // read again: the move is done, so it must not fail from here on.
              const places = new Map(moved.map((place) => [place.id, place.queuePosition]));
              for (const record of records) {
                const queuePosition = places.get(record.id);
                if (queuePosition === undefined) continue;
                const changed = toJob({ ...record, queuePosition });
                if (record.id === id) job = changed;
                yield* PubSub.publish(changes, saved(changed));
              }
              return job;
            }),
          ),

        setCategory: (id, category) =>
          change(
            Effect.gen(function* () {
              yield* flush(id);
              const record = yield* find(id);
              const { folder, name } = yield* findCategory(category);
              const chosen = { category, categoryChosen: true };
              const { sortIntoFolders } = yield* currentSettings;
              const choose = save(id, chosen).pipe(
                Effect.tap(() => say(id, "info", `Category set to ${name}`)),
                Effect.map(toJob),
              );
              if (record.state !== "done" || !sortIntoFolders || folder === record.folder) {
                return yield* choose;
              }
              const stored = yield* storedFile(record);
              const move = yield* Effect.try({
                try: () => movePublishedFile(downloadDir, stored, folder),
                catch: () =>
                  new FileRefused({
                    reason: `Could not move the file to ${folder === "" ? "the download folder" : `the folder ${folder}`}`,
                  }),
              });
              if (move.kind === "refused") return yield* new FileRefused({ reason: move.reason });
              if (move.kind === "missing") return yield* choose;
              const placed = { folder, fileName: move.fileName };
              const moved = yield* save(id, { ...chosen, ...placed }).pipe(
                // The job still says where the file was, so back it goes, under the name it had.
                Effect.onError(() =>
                  Effect.try(() =>
                    movePublishedFile(
                      downloadDir,
                      { ...stored, ...placed },
                      record.folder,
                      record.fileName,
                    ),
                  ).pipe(
                    Effect.catch(() =>
                      Effect.logError(`Job ${id}: its file could not be moved back`),
                    ),
                  ),
                ),
              );
              const place = folder === "" ? move.fileName : `${folder}/${move.fileName}`;
              yield* say(id, "info", `Category set to ${name}; the file is now ${place}`);
              return toJob(moved);
            }),
          ),

        settingsChanged: setTorrentLimits.pipe(Effect.andThen(schedule), Effect.asVoid),

        peers: (id) =>
          Effect.gen(function* () {
            if ((yield* find(id)).engine !== "torrent") return yield* notTorrent;
            return yield* uploads.peers(id);
          }),

        trackers: (id) => Effect.flatMap(find(id), trackersOf),

        setTrackers: (id, wanted) =>
          change(
            Effect.gen(function* () {
              const record = yield* find(id);
              if (record.engine !== "torrent") return yield* notTorrent;
              const trackers = wanted && (yield* readingTorrent(() => checkedTrackers(wanted)));
              yield* repository.updateTorrent(id, { trackers });
              yield* say(
                id,
                "info",
                trackers === null ? "Asks the torrent's own trackers" : "Its trackers were changed",
              );
              return yield* trackersOf(record);
            }),
          ),

        restartTorrent: (id) =>
          change(
            Effect.gen(function* () {
              const record = yield* find(id);
              if (record.engine !== "torrent") return yield* notTorrent;
              if (active.has(id)) yield* restart(id);
              // Also one that was given up because aria2 stopped each time.
              else if (record.uploading) {
                yield* uploading.halt(id);
                // As it is now: it has counted on until it stopped.
                yield* uploading.start(yield* find(id));
              }
              return toJob(yield* find(id));
            }),
          ),

        stopUpload: (id) =>
          change(
            Effect.gen(function* () {
              const record = yield* find(id);
              if (!record.uploading) {
                // Asked again, as what was kept could not be deleted.
                if (record.state === "done") {
                  yield* uploads.drop({ directory: downloadDir, jobId: id });
                }
                return toJob(record);
              }
              yield* uploading.stop(record, { directory: downloadDir, jobId: id });
              yield* say(id, "info", "Uploading stopped");
              return toJob(yield* find(id));
            }),
          ),

        remove: (id, { deleteFile }) =>
          change(
            Effect.gen(function* () {
              yield* find(id);
              yield* stop(id);
              // It may have finished while it was being stopped: then it counts as
              // finished, and its file is kept or deleted as asked.
              yield* flush(id);
              const record = yield* find(id);
              const finished = record.state === "done";
              const stored = finished && deleteFile ? yield* storedFile(record) : record;
              if (finished && deleteFile) {
                // First: a refused file leaves the job as it was.
                yield* checkFinishedFile(stored);
              } else if (!isFinished(record.state) && record.state !== "paused") {
                // Recorded as stopped before anything is deleted: if deleting fails, or
                // Hoard stops here, the job stays and can be removed again.
                yield* save(id, { state: "paused", speedBps: 0 });
              }
              // Partial files and the note under .hoard; never a published file. The
              // record goes last, so nothing is left behind that no job points to.
              yield* uploading.halt(id);
              yield* uploads.drop({ directory: downloadDir, jobId: id });
              yield* discard(record);
              yield* repository.remove(id);
              unrecorded.delete(id);
              speeds.delete(id);
              yield* PubSub.publish(changes, { _tag: "Removed", id });
              // The published file last, after its job is gone (see deleteFinishedFile).
              const file: RemovedFile = !finished
                ? "partial-deleted"
                : deleteFile
                  ? yield* deleteFinishedFile(stored)
                  : "kept";
              return { removed: true, file } as const;
            }),
          ),

        restartRunning: (which) =>
          change(
            Effect.suspend(() =>
              Effect.forEach(
                [...active.keys()],
                (id) =>
                  which === "all"
                    ? restart(id)
                    : Effect.flatMap(usesYtDlp(id), (uses) =>
                        uses ? restart(id) : Effect.succeed(false),
                      ),
                { concurrency: "unbounded" },
              ),
            ).pipe(Effect.map((restarted) => restarted.filter(Boolean).length)),
          ),

        watch: (id) =>
          Stream.unwrap(
            Effect.gen(function* () {
              // Under the lock, so no state change falls between the two steps.
              const [subscription, record] = yield* lock.withPermit(
                Effect.all([PubSub.subscribe(changes), find(id)]),
              );
              return Stream.succeed(toJob(record)).pipe(
                Stream.concat(
                  Stream.fromSubscription(subscription).pipe(
                    Stream.filter((next) =>
                      next._tag === "Saved" ? next.job.id === id : next.id === id,
                    ),
                    // A removed job has nothing more to tell.
                    Stream.takeWhile((next): next is Saved => next._tag === "Saved"),
                    Stream.map((next) => next.job),
                  ),
                ),
                Stream.takeUntil((job) => isFinished(job.state)),
                // Keeps draining for a client that stops reading; old snapshots
                // are dropped, the latest one (and so the final one) is kept.
                Stream.buffer({ capacity: 16, strategy: "sliding" }),
              );
            }),
          ),
      };
    }),
  );
