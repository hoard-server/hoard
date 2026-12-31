import { Schema } from "effect";

/**
 * Where a job is in its life.
 * `queued → downloading → done | failed | paused`; a `ytdlp` job goes
 * `queued → resolving → downloading → post-processing → done`. There is no
 * cancelled state: removing a job takes it off the list.
 */
export const JobState = Schema.Literals([
  "queued",
  "resolving",
  "downloading",
  "post-processing",
  "done",
  "failed",
  "paused",
]);

/** Decoded form of {@link JobState}. */
export type JobState = typeof JobState.Type;

/** Whether a job is being worked on: looked up, transferring, or being put together. */
export const isRunning = (state: JobState): boolean =>
  state === "resolving" || state === "downloading" || state === "post-processing";

/** Whether a job can never run again. Its cookies must be deleted by then. */
export const isFinished = (state: JobState): boolean => state === "done" || state === "failed";

/** Limits that keep one API key from exhausting the server. */
export const LIMITS = {
  /** Largest request body the server reads; a `.torrent` file has to fit in one (see `TORRENT_LIMITS`). */
  requestBytes: 8 * 1024 * 1024,
  /** All cookie fields of one job together, in UTF-8 bytes. */
  cookieBytes: 64 * 1024,
  fileNameLength: 255,
  /** Jobs that are queued, running or paused. */
  unfinishedJobs: 500,
  /** Jobs returned by the list route, newest first; unfinished ones beyond it are listed too. */
  listedJobs: 200,
  /** Progress streams one API key or one admin session may hold open at once. */
  streamsPerCaller: 32,
  /** Entries kept of each job's log: the newest ones. */
  logEntries: 200,
  /** Points kept of a job's speed; a longer download has them further apart. */
  speedPoints: 300,
  /** Longest text of a log entry. */
  logTextLength: 1000,
} as const;

/** UTF-8 size of the text in a job's cookies, for {@link LIMITS}. */
export const cookieBytes = (
  cookies: ReadonlyArray<{ domain: string; path: string; name: string; value: string }>,
): number =>
  // Field by field: joined, two lone surrogates would count as one character.
  cookies
    .flatMap((c) => [c.domain, c.path, c.name, c.value])
    .reduce((total, field) => total + Buffer.byteLength(field), 0);

/**
 * What downloads a job: `aria2` fetches a file by its address; `ytdlp` takes a
 * page of a streaming site (YouTube and others) and fetches its video or audio;
 * `torrent` fetches the files of a torrent from its peers, over the aria2 all torrents share.
 */
export const Engine = Schema.Literals(["aria2", "ytdlp", "torrent"]);

/** Decoded form of {@link Engine}. */
export type Engine = typeof Engine.Type;

/**
 * The engine a job names: one of {@link Engine}, or `auto`, which the server
 * settles when the job starts by looking its address up (see `Resolve.ts`):
 * a page of a streaming site goes to `ytdlp`, anything else to `aria2`. The
 * job then names the engine it got.
 */
export const JobEngine = Schema.Literals(["aria2", "ytdlp", "torrent", "auto"]);

/** Decoded form of {@link JobEngine}. */
export type JobEngine = typeof JobEngine.Type;

/** The engines a client may name for a web address; a torrent is added in its own way. */
export const AddressEngine = Schema.Literals(["aria2", "ytdlp", "auto"]);

/** Decoded form of {@link AddressEngine}. */
export type AddressEngine = typeof AddressEngine.Type;

/** The heights the dashboard offers to cap a streaming download at; `null` in {@link Media} is the best there is. */
export const MAX_HEIGHTS = [1080, 720, 480] as const;

/** Bounds of {@link Media}. */
export const MEDIA_LIMITS = {
  /** Tallest height a client may name, 8K's. */
  height: 8640,
  /** Subtitle languages one download may take. */
  subtitles: 20,
} as const;

/**
 * A subtitle language as yt-dlp names it, such as `en`, `pt-BR` or `zh-Hans`:
 * letters, then parts after hyphens. Nothing else, so it is never one of
 * yt-dlp's patterns or options; nor `all`, in any case, which yt-dlp reads as
 * every track.
 */
export const SUBTITLE_LANG = /^(?![Aa][Ll][Ll]$)[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}$/;

/** A subtitle track to embed: its language, and whether it is the site's automatic one. */
export const SubtitleChoice = Schema.Struct({
  lang: Schema.String.check(Schema.isPattern(SUBTITLE_LANG)),
  /** The site's automatic captions rather than ones it was given. */
  auto: Schema.Boolean,
});

/** Decoded form of {@link SubtitleChoice}. */
export type SubtitleChoice = typeof SubtitleChoice.Type;

/**
 * What to take from a streaming site, for `ytdlp` jobs: the video with its
 * sound (MP4 when the site has it, else MKV), or only the sound (M4A when the
 * site has it). The server turns this into yt-dlp's options; options are never
 * taken from clients.
 */
export const Media = Schema.Struct({
  kind: Schema.Literals(["video", "audio"]),
  /**
   * Highest video height to take, for `video`; `null` for the best there is.
   * Any height from a lookup, up to {@link MEDIA_LIMITS}; the dashboard offers {@link MAX_HEIGHTS}.
   */
  maxHeight: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MEDIA_LIMITS.height })),
  ),
  /**
   * Subtitles to embed in a `video`, at most {@link MEDIA_LIMITS}. Absent, or
   * empty, for none; ignored for `audio`.
   */
  subtitles: Schema.optionalKey(
    Schema.Array(SubtitleChoice).check(Schema.isMaxLength(MEDIA_LIMITS.subtitles)),
  ),
});

/** Decoded form of {@link Media}. */
export type Media = typeof Media.Type;

/** {@link Media} as a request body takes it: its lists not read-only. */
export const wireMedia = ({ subtitles, ...media }: Media) => ({
  ...media,
  ...(subtitles === undefined ? {} : { subtitles: [...subtitles] }),
});

/** What a `ytdlp` job takes when the client names nothing: the best video with its sound. */
export const DEFAULT_MEDIA: Media = { kind: "video", maxHeight: null };

/** The equal cells a file is divided into to show which parts of it have arrived. */
export const PIECE_CELLS = 400;

/** The highest a cell's hexadecimal digit goes: all of it has arrived. */
export const PIECE_FULL = 15;

/** A job as clients see it. It never carries cookies. */
export const Job = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  /** `auto` only until the job starts: then the engine its lookup chose. */
  engine: JobEngine,
  /** What a `ytdlp` job takes; `null` for `aria2`, and for `auto` until it is settled. */
  media: Schema.NullOr(Media),
  /** Name in the download folder; `null` until the engine picks one. */
  fileName: Schema.NullOr(Schema.String),
  state: JobState,
  /** A category's id, told from the file's name until a person chose one. */
  category: Schema.String,
  /** The folder a finished file is in, inside the download folder; empty for that folder itself. */
  folder: Schema.String,
  sizeBytes: Schema.NullOr(Schema.Finite),
  doneBytes: Schema.Finite,
  speedBps: Schema.Finite,
  /**
   * Which parts of an unfinished file have arrived: a hexadecimal digit for
   * each of its {@link PIECE_CELLS} equal cells, `0` for none of it to `f` for
   * all. Absent when that is not known, as for `ytdlp`.
   */
  pieces: Schema.optionalKey(Schema.String),
  /**
   * A running torrent that nobody has sent anything for a while. It goes on
   * looking, but gives its place in the queue to another job. Absent otherwise.
   */
  waitingForPeers: Schema.optionalKey(Schema.Boolean),
  /** Bytes a torrent has sent to others; absent until it has sent any. */
  uploadedBytes: Schema.optionalKey(Schema.Finite),
  /** A finished torrent that is still uploaded to others; absent for any other job. */
  uploading: Schema.optionalKey(Schema.Boolean),
  /** Bytes per second a torrent sends to others now; absent while it sends nothing. */
  uploadBps: Schema.optionalKey(Schema.Finite),
  error: Schema.NullOr(Schema.String),
  /** ISO 8601. */
  createdAt: Schema.String,
  /**
   * When Hoard recorded it as done, as ISO 8601: after a restart in between,
   * a little later than its file was in place. `null` until then, and for
   * jobs done before this was kept.
   */
  finishedAt: Schema.NullOr(Schema.String),
  /**
   * Who added the job, for display only: a key name or `dashboard`; `null` for
   * jobs from before this was recorded. The job does not depend on it.
   */
  createdBy: Schema.NullOr(Schema.String),
  /**
   * The id of the key that added it, so a deleted key's name, taken again by a
   * new key, is told apart: compare with `id` in `GET /api/keys`; a missing id
   * is a deleted key. `null` when no key did.
   */
  createdByKeyId: Schema.NullOr(Schema.Finite),
  /**
   * Its place in the queue: of the `queued` jobs, the lowest starts first. The
   * numbers only order the jobs; they are not 1, 2, 3.
   */
  queuePosition: Schema.Finite,
});

/** Decoded form of {@link Job}. */
export type Job = typeof Job.Type;

/** How serious a {@link JobLogEntry} is. */
export const LogLevel = Schema.Literals(["info", "warning", "error"]);

/** Decoded form of {@link LogLevel}. */
export type LogLevel = typeof LogLevel.Type;

/**
 * One thing that happened to a job, for a person to read. It never carries
 * cookies, a proxy's password or the query string of an address.
 */
export const JobLogEntry = Schema.Struct({
  /** Higher for a later entry; unique across jobs. */
  id: Schema.Finite,
  /** ISO 8601. */
  at: Schema.String,
  level: LogLevel,
  text: Schema.String,
});

/** Decoded form of {@link JobLogEntry}. */
export type JobLogEntry = typeof JobLogEntry.Type;

/** One speed over time. */
const speedFields = {
  /** How long each point covers, in milliseconds; longer for a longer download. */
  stepMs: Schema.Finite,
  /** The average speed of each step, in bytes per second, oldest first; at most `LIMITS.speedPoints`. */
  points: Schema.Array(Schema.Finite),
  /** The highest speed seen, in bytes per second. */
  peakBps: Schema.Finite,
  /** The average over `activeMs`, in bytes per second. */
  averageBps: Schema.Finite,
  /** How long it was downloading, in milliseconds. */
  activeMs: Schema.Finite,
};

/**
 * How fast a job downloaded, over the time it was downloading: pauses and
 * waits are left out. A job from before speeds were kept has no points.
 */
export const JobSpeed = Schema.Struct({
  ...speedFields,
  /** The same for what a torrent sent to others, over the time it could; absent until it sent any. */
  upload: Schema.optionalKey(Schema.Struct(speedFields)),
});

/** Decoded form of {@link JobSpeed}. */
export type JobSpeed = typeof JobSpeed.Type;

/** A browser cookie, with what is needed to keep it on its own domain. */
export const Cookie = Schema.Struct({
  domain: Schema.String,
  path: Schema.String,
  name: Schema.String,
  value: Schema.String,
  secure: Schema.Boolean,
  httpOnly: Schema.Boolean,
  hostOnly: Schema.Boolean,
  /** Unix seconds; absent for session cookies. */
  expirationDate: Schema.optionalKey(Schema.Finite),
});

/** Decoded form of {@link Cookie}. */
export type Cookie = typeof Cookie.Type;

/** What a client sends to add a download. */
export const CreateJob = Schema.Struct({
  url: Schema.String,
  /** `aria2` when absent. */
  engine: Schema.optionalKey(AddressEngine),
  /** Only for `ytdlp`, which takes {@link DEFAULT_MEDIA} when it is absent; `auto` takes that too. */
  media: Schema.optionalKey(Media),
  fileName: Schema.optionalKey(Schema.String),
  /** A category's id, which then stays; when absent the file's name says. */
  category: Schema.optionalKey(Schema.String),
  referer: Schema.optionalKey(Schema.String),
  /** The `Origin` header, for a stream whose player sent one. */
  origin: Schema.optionalKey(Schema.String),
  userAgent: Schema.optionalKey(Schema.String),
  cookies: Schema.Array(Cookie),
});

/** Decoded form of {@link CreateJob}. */
export type CreateJob = typeof CreateJob.Type;

/** Who is adding a job, as recorded on it. */
export type JobCreator = Pick<Job, "createdBy" | "createdByKeyId">;

/** The label of jobs added by a signed-in admin. */
export const DASHBOARD = "dashboard";

/** No job has this id. */
export class JobNotFound extends Schema.TaggedError<JobNotFound>()("JobNotFound", {
  id: Schema.String,
}) {}

/** The job's state doesn't allow the requested change. */
export class InvalidJobState extends Schema.TaggedError<InvalidJobState>()("InvalidJobState", {
  id: Schema.String,
  state: JobState,
}) {}

/** The server will not download this URL. `reason` is safe to show. */
export class UrlRefused extends Schema.TaggedError<UrlRefused>()("UrlRefused", {
  reason: Schema.String,
}) {}

/**
 * What removing a job did to its files.
 * - `deleted`: the finished file was deleted, as asked
 * - `missing`: deleting was asked, but the file was already gone; not an error
 * - `kept`: a finished job, removed without deleting its file
 * - `partial-deleted`: an unfinished job, stopped, with its partial files deleted
 */
export const RemovedFile = Schema.Literals(["deleted", "missing", "kept", "partial-deleted"]);

/** Decoded form of {@link RemovedFile}. */
export type RemovedFile = typeof RemovedFile.Type;

/** The answer of `DELETE /api/jobs/:id`. */
export const RemovedJob = Schema.Struct({
  removed: Schema.Literal(true),
  file: RemovedFile,
});

/** Decoded form of {@link RemovedJob}. */
export type RemovedJob = typeof RemovedJob.Type;

/**
 * The finished file is not one Hoard may delete or move: its name leads outside
 * the download folder, or it is not a regular file (a link, or a folder that is no torrent's); or it
 * could not be moved. The job is left as it was. `reason` is safe to show.
 */
export class FileRefused extends Schema.TaggedError<FileRefused>()("FileRefused", {
  reason: Schema.String,
}) {}
