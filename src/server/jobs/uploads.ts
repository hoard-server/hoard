/** Uploading finished torrents: how long each goes on, and what it has sent. */
import { Effect, Fiber, type Scope, Stream } from "effect";

import type { LogLevel } from "../../domain/Job.ts";
import type { ServerSettings } from "../../domain/Settings.ts";
import type { EngineRequest } from "../ports/DownloadEngine.ts";
import type { JobPatch, JobRecord } from "../ports/JobRepository.ts";
import type { Uploads } from "../ports/Uploads.ts";

/** What {@link makeUploadKeeper} needs of the job core. */
export interface UploadCore {
  readonly uploads: Uploads["Service"];
  readonly scope: Scope.Scope;
  readonly settings: Effect.Effect<ServerSettings>;
  /** Stores a change of a job and tells its watchers. Failures are defects. */
  save(id: string, patch: JobPatch): Effect.Effect<JobRecord>;
  say(id: string, level: LogLevel, text: string): Effect.Effect<void>;
  /** The job's request with its torrent; `null` when that is gone. */
  requestOf(record: JobRecord): Effect.Effect<EngineRequest | null>;
  /** The wait before an upload is tried again after its program stopped. */
  readonly retryMillis: number;
}

/** How many times in a row an upload is tried again before it is given up until a restart. */
const MOST_LOST = 5;

/** Whether a torrent has been uploaded as often as asked for; a job without bytes has nothing to give. */
export const isEnough = (
  uploadedBytes: number,
  sizeBytes: number | null,
  ratio: number | null,
): boolean => ratio === null || !sizeBytes || uploadedBytes >= ratio * sizeBytes;

/** Runs the uploads of finished jobs. They hold no place in the queue. */
export const makeUploadKeeper = (core: UploadCore) => {
  const { uploads, save, say } = core;
  const running = new Map<string, Fiber.Fiber<void>>();
  const speeds = new Map<string, number>();

  /** Forgets what was kept. The mark goes first: without it nothing starts again. */
  const end = (record: JobRecord, request: Pick<EngineRequest, "directory" | "jobId">) =>
    Effect.gen(function* () {
      speeds.delete(record.id);
      yield* save(record.id, { uploading: false });
      yield* uploads.drop(request);
    });

  const run = (record: JobRecord): Effect.Effect<void> =>
    Effect.gen(function* () {
      const { id, sizeBytes } = record;
      const request = yield* core.requestOf(record);
      if (request === null) return yield* Effect.asVoid(save(id, { uploading: false }));
      let uploadedBytes = record.uploadedBytes;
      const enough = Effect.map(core.settings, ({ uploadRatio }) =>
        isEnough(uploadedBytes, sizeBytes, uploadRatio),
      );
      const finish = (level: LogLevel, text: string) =>
        end(record, request).pipe(Effect.andThen(say(id, level, text)), Effect.uninterruptible);

      let lost = 0;
      while (!(yield* enough)) {
        let sent = 0;
        const failure = yield* uploads.upload(request).pipe(
          Stream.mapEffect((progress) =>
            Effect.gen(function* () {
              lost = 0;
              const more = progress.sentBytes - sent;
              sent = progress.sentBytes;
              uploadedBytes += more;
              const before = speeds.get(id);
              speeds.set(id, progress.speedBps);
              if (more > 0 || before !== progress.speedBps) {
                // Counted here all the same, so the next one that is stored makes up for it.
                yield* save(id, { uploadedBytes }).pipe(
                  Effect.catchDefect(() =>
                    Effect.logWarning(`Job ${id}: what it uploaded was not stored`),
                  ),
                );
              }
              return yield* enough;
            }),
          ),
          Stream.takeUntil((reached) => reached),
          Stream.runDrain,
          Effect.as(null),
          Effect.catch((error) => Effect.succeed(error)),
        );
        speeds.set(id, 0);
        if (failure === null) continue;
        if (failure._tag === "UploadEnded") {
          return yield* finish("warning", `Uploading stopped: ${failure.reason}`);
        }
        lost += 1;
        if (lost > MOST_LOST) {
          return yield* say(
            id,
            "warning",
            `${failure.reason}; it is uploaded again after a restart`,
          );
        }
        yield* Effect.sleep(core.retryMillis);
      }
      yield* finish("info", "Uploaded as much as the settings ask for");
    }).pipe(
      Effect.catchDefect(() =>
        Effect.logError(`Job ${record.id}: its upload stopped unexpectedly`),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          speeds.delete(record.id);
          running.delete(record.id);
        }),
      ),
    );

  /** Stops an upload and waits until its program has let go of the files. */
  const halt = (id: string) =>
    Effect.suspend(() => {
      const fiber = running.get(id);
      return fiber === undefined ? Effect.void : Fiber.interrupt(fiber);
    }).pipe(Effect.ensuring(Effect.sync(() => running.delete(id))));

  return {
    /** Uploads a job that is marked for it, unless it does already. */
    start: (record: JobRecord): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!record.uploading || running.has(record.id)) return;
        running.set(record.id, yield* Effect.forkIn(run(record), core.scope));
      }),
    /** Stops for good, and deletes what was kept for it. */
    stop: (record: JobRecord, request: Pick<EngineRequest, "directory" | "jobId">) =>
      halt(record.id).pipe(Effect.andThen(end(record, request))),
    halt,
    /** Bytes per second it sends now. */
    speedOf: (id: string): number => speeds.get(id) ?? 0,
  };
};
