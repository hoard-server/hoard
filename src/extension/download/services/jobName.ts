import type { Job } from "../../../domain/Job.ts";
import { isMagnet } from "../../../domain/Torrent.ts";

/** A name for a job the engine hasn't named yet: the last part of its address, or the address. */
export const jobName = (job: Pick<Job, "fileName" | "url">): string =>
  job.fileName ??
  // A magnet link says nothing a person can read.
  (isMagnet(job.url)
    ? "Torrent"
    : (URL.parse(job.url)?.pathname.split("/").filter(Boolean).pop() ?? job.url));
