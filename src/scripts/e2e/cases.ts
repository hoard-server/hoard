import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { sanitizeFileName, SHORT_NAME_BYTES } from "../../server/jobs/fileName.ts";
import { GROUPS } from "../mock/cases.ts";
import { contentOf } from "../mock/content.ts";
import { addressOf } from "../mock/page.ts";
import { fail, note } from "./harness.ts";

/** The browser's name that the extension sends, which one case refuses. */
const BROWSER = "Mozilla/5.0 (X11; Linux x86_64) Chrome/143.0.0.0";
/** The slowest case answers 503 five times, five seconds apart. */
const TIMEOUT_MS = 90_000;

/** What the check reads of a job. */
interface Listed {
  readonly id: string;
  readonly state: string;
  readonly folder: string;
  readonly fileName: string | null;
  readonly error: string | null;
}

/** Where the check finds the server, the mock site and the files. */
export interface CasesInput {
  readonly address: string;
  readonly key: string;
  readonly siteUrl: string;
  readonly downloads: string;
}

/**
 * The name a file gets on this disk. The page's names are for one that takes
 * 255 bytes; some, such as an encrypted home folder, take less, and there
 * Hoard shortens a name further.
 */
const nameOn = async (downloads: string): Promise<(file: string) => string> => {
  // As long as Hoard's longest name with the ending of aria2's own file beside it.
  const probe = join(downloads, "x".repeat(200 + ".aria2".length));
  const takesLong = await writeFile(probe, "").then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENAMETOOLONG") return false;
      throw error;
    },
  );
  await rm(probe, { force: true }).catch(() => undefined);
  return (file) =>
    takesLong
      ? file
      : join(dirname(file), sanitizeFileName(basename(file), SHORT_NAME_BYTES) ?? "");
};

/**
 * Downloads every case of the mock site that says how it ends, by its plain
 * address and all at once, and compares. Files are compared byte for byte and
 * then removed. All differences are reported together; returns how many cases
 * there were.
 */
export const checkCases = async (input: CasesInput): Promise<number> => {
  const { address, key, siteUrl, downloads } = input;
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  const cases = GROUPS.flatMap((group) => group.cases).flatMap(({ ending, ...item }) =>
    ending === undefined ? [] : [{ item, ending }],
  );
  const added = await Promise.all(
    cases.map(async ({ item, ending }) => {
      const response = await fetch(`${address}/api/jobs`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: `${siteUrl}${addressOf(item)}`,
          userAgent: BROWSER,
          cookies: [],
        }),
      });
      if (!response.ok) fail(`adding ${item.path} answered ${response.status}`);
      return { item, ending, id: ((await response.json()) as Listed).id };
    }),
  );

  const isOver = (job: Listed | undefined) => job?.state === "done" || job?.state === "failed";
  let jobs = new Map<string, Listed>();
  for (const until = Date.now() + TIMEOUT_MS; Date.now() < until; await Bun.sleep(300)) {
    const listed: Listed[] = await fetch(`${address}/api/jobs`, { headers }).then((r) => r.json());
    jobs = new Map(listed.map((job) => [job.id, job]));
    if (added.every(({ id }) => isOver(jobs.get(id)))) break;
  }

  const named = await nameOn(downloads);
  const wrong: string[] = [];
  for (const { item, ending, id } of added) {
    const job = jobs.get(id);
    const saved = job?.state === "done" ? join(job.folder, job.fileName ?? "") : null;
    const found = saved ?? `${job?.state}: ${job?.error}`;
    const expected = ending.state === "done" ? named(ending.file) : `failed: ${ending.error}`;
    if (found !== expected) wrong.push(`${item.path} ended as "${found}", not "${expected}"`);
    if (saved === null) continue;
    const path = join(downloads, saved);
    if (!existsSync(path)) {
      wrong.push(`${item.path} saved no file`);
      continue;
    }
    if (ending.state === "done") {
      const { holds } = ending;
      const sent = typeof holds === "string" ? Buffer.from(holds) : contentOf(0, holds);
      const bytes = await Bun.file(path).bytes();
      if (Buffer.compare(bytes, sent) !== 0) {
        wrong.push(`${item.path} differs from the site's file (${bytes.length} bytes)`);
      }
    }
    await rm(path);
  }
  for (const line of wrong) note(line);
  if (wrong.length > 0) fail(`${wrong.length} of ${added.length} cases ended differently`);
  return added.length;
};
