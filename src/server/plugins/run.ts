/**
 * Runs a plugin: one process for one question, with only what it needs. The
 * process is Hoard's own executable acting as Bun, so no other runtime is
 * needed. It gets a question as a line of JSON-RPC on standard input and
 * answers with one on standard output.
 *
 * This keeps a faulty plugin from harming Hoard. It is not a sandbox: a plugin
 * runs as Hoard's user, so only one whose author is trusted may be installed.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PLUGIN_LIMITS } from "../../domain/Plugin.ts";
import { childEnvironment } from "../engines/aria2.ts";

/** Why a plugin gave no answer, in words that are safe to show. */
export class PluginProblem extends Error {
  override readonly name = "PluginProblem";
}

/** One question for a plugin. */
export interface PluginCall {
  /** Absolute path of its `plugin.js`. */
  readonly script: string;
  readonly method: "info" | "resolve";
  readonly params: object;
  /** The proxy its requests go through, with the login; `null` leaves it no way out. */
  readonly proxyUrl: string | null;
  readonly timeoutMs: number;
  /** Stops it. */
  readonly signal?: AbortSignal;
  /** What it was given in confidence: taken out of everything it says. */
  readonly secrets?: ReadonlyArray<string>;
  /** Told, once it has ended, what it printed on standard error: its last lines, or nothing. */
  readonly onSaid?: (said: string) => void;
}

/** Longest reason kept from a plugin's own words. */
const MAX_REASON = 300;

/** Nothing listens there, so a plugin sent to it reaches nobody. */
const NOWHERE = "http://127.0.0.1:9";

/** A shorter one, such as a cookie's `1` or `en`, also turns up inside other words. */
const SECRET_LENGTH = 5;

/** `text` without `secret`; a short one only where it stands by itself. */
const without = (text: string, secret: string): string =>
  secret.length >= SECRET_LENGTH
    ? text.replaceAll(secret, "…")
    : text.replace(
        new RegExp(`(?<![\\p{L}\\p{N}])${RegExp.escape(secret)}(?![\\p{L}\\p{N}])`, "gu"),
        "…",
      );

/** A word up to the query or fragment of the address in it. */
const withoutQuery = (word: string): string => {
  const address = word.search(/https?:\/\//);
  const end = address < 0 ? -1 : word.slice(address).search(/[?#]/);
  return end < 0 ? word : word.slice(0, address + end);
};

/**
 * A plugin's words, on one line, without `secrets`, logins and the query
 * strings of addresses, which can hold tokens. Shortened last: half a secret
 * would no longer be recognised.
 */
const plain = (text: string, secrets: ReadonlyArray<string> = []): string =>
  secrets
    .filter((secret) => secret !== "")
    // The longest first: one may be a part of another.
    .toSorted((one, other) => other.length - one.length)
    .reduce(without, text)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\/\/[^\s/@]+@/g, "//")
    // By word: one pattern for the whole address takes minutes on many of them in a row.
    .replace(/\S+/g, withoutQuery)
    // Of an address without its host too, such as `/api?token=…`.
    .replace(/[?#]\S*/g, (query) => (query.includes("=") ? "" : query))
    .trim()
    .slice(0, MAX_REASON);

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null && name in value
    ? (value as Readonly<Record<string, unknown>>)[name]
    : undefined;

/** Kills the plugin and everything it started. */
const killGroup = (child: Bun.Subprocess): void => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // It is gone already.
  }
};

/** The answer to the question, from the lines printed so far; `undefined` when it is not there yet. */
const answerIn = (
  lines: ReadonlyArray<string>,
  secrets: ReadonlyArray<string>,
): { readonly value: unknown } | undefined => {
  for (const line of lines) {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      // A plugin's own chatter.
      continue;
    }
    if (field(message, "id") !== 1) continue;
    const error = field(message, "error");
    if (error !== undefined && error !== null) {
      const reason = field(error, "message");
      throw new PluginProblem(
        typeof reason === "string" ? plain(reason, secrets) || "It failed" : "It failed",
      );
    }
    return { value: field(message, "result") };
  }
  return undefined;
};

/** Counts what a plugin prints, on both outputs together. */
class Printed {
  private size = 0;

  /** @throws {@link PluginProblem} once it is more than a plugin may print. */
  add(chunk: Uint8Array): void {
    this.size += chunk.byteLength;
    if (this.tooMuch) throw new PluginProblem("It printed too much");
  }

  get tooMuch(): boolean {
    return this.size > PLUGIN_LIMITS.outputBytes;
  }
}

/** Reads the answer, and stops reading once it is there. */
const readAnswer = async (
  stream: ReadableStream<Uint8Array>,
  printed: Printed,
  secrets: ReadonlyArray<string>,
): Promise<unknown> => {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    printed.add(chunk);
    const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    const answer = answerIn(lines, secrets);
    if (answer !== undefined) return answer.value;
  }
  const answer = answerIn([pending], secrets);
  if (answer === undefined) throw new PluginProblem("It stopped without an answer");
  return answer.value;
};

/** What a plugin wrote on standard error, all of it: it could block, and {@link Printed} bounds it. */
const readWords = async (stream: ReadableStream<Uint8Array>, printed: Printed): Promise<string> => {
  const decoder = new TextDecoder();
  let words = "";
  for await (const chunk of stream) {
    printed.add(chunk);
    words += decoder.decode(chunk, { stream: true });
  }
  return words;
};

/** Its last lines, each as {@link plain} has it. */
const saidLines = (words: string, secrets: ReadonlyArray<string>): string =>
  words
    .split("\n")
    .filter((line) => line.trim() !== "")
    // More lines than the length has room for are not worth going through.
    .slice(-PLUGIN_LIMITS.saidLength)
    .map((line) => plain(line, secrets))
    .filter(Boolean)
    .join("\n")
    .slice(-PLUGIN_LIMITS.saidLength);

/** How long to wait for the end of its words after it ended: something it started may hold them open. */
const WORDS_MS = 500;

/**
 * Asks a plugin one question. Whatever happens, the process has ended when
 * this returns, and nothing it wrote to its folder stays.
 *
 * @returns Its answer, unchecked.
 * @throws {@link PluginProblem} when it gives none.
 */
export const askPlugin = async (call: PluginCall): Promise<unknown> => {
  const folder = mkdtempSync(join(tmpdir(), "hoard-plugin-"));
  const proxy = call.proxyUrl ?? NOWHERE;
  const secrets = call.secrets ?? [];
  let child: Bun.Subprocess<Blob, "pipe", "pipe"> | null = null;
  let timedOut = false;
  let words: Promise<string> = Promise.resolve("");
  const stop = () => {
    if (child !== null) killGroup(child);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, call.timeoutMs);
  call.signal?.addEventListener("abort", stop, { once: true });
  try {
    const question = { jsonrpc: "2.0", id: 1, method: call.method, params: call.params };
    try {
      child = Bun.spawn([process.execPath, "--no-install", call.script], {
        stdio: [new Blob([`${JSON.stringify(question)}\n`]), "pipe", "pipe"],
        // A folder of its own, so no `.env` or `bunfig.toml` is read from elsewhere.
        cwd: folder,
        env: {
          ...childEnvironment(),
          HOME: folder,
          TMPDIR: folder,
          BUN_BE_BUN: "1",
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
          NO_PROXY: "",
        },
        // Its own process group, so a stop reaches what it started too.
        detached: true,
      });
    } catch {
      throw new PluginProblem("It could not be started");
    }
    if (call.signal?.aborted === true) stop();
    const printed = new Printed();
    words = readWords(child.stderr, printed).catch(() => {
      // Ends the wait for its answer as well.
      stop();
      return "";
    });
    try {
      return await readAnswer(child.stdout, printed, secrets);
    } catch (error) {
      stop();
      if (timedOut) {
        throw new PluginProblem(`It gave no answer in ${call.timeoutMs / 1000} seconds`);
      }
      if (printed.tooMuch) throw new PluginProblem("It printed too much");
      if (!(error instanceof PluginProblem)) throw new PluginProblem("It failed");
      const said = plain((await words).trim().split("\n").at(-1) ?? "", secrets);
      throw error.message === "It stopped without an answer" && said !== ""
        ? new PluginProblem(`It stopped without an answer: ${said}`)
        : error;
    }
  } finally {
    clearTimeout(timer);
    call.signal?.removeEventListener("abort", stop);
    if (child !== null) {
      stop();
      await child.exited;
    }
    call.onSaid?.(
      saidLines(await Promise.race([words, Bun.sleep(WORDS_MS).then(() => "")]), secrets),
    );
    rmSync(folder, { recursive: true, force: true });
  }
};
