/**
 * The plugins on disk, one folder each under the plugins folder:
 * `<id>/package.json`, `<id>/plugin.js` and `<id>/install.json`, which says
 * where it came from. `.new-…` is one being installed, and `.swap-<id>` the
 * version in use while it makes room for a new one.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { Option, Schema } from "effect";

import {
  type InstalledPlugin,
  type PluginPackage,
  PluginRelease,
  SOURCE,
} from "../../domain/Plugin.ts";
import { readPackage } from "./release.ts";

/** What `install.json` holds. */
const InstallRecord = Schema.Struct({
  /** `null` for a folder that was copied in by hand. */
  source: Schema.NullOr(Schema.String.check(Schema.isPattern(SOURCE))),
  tag: Schema.NullOr(Schema.String),
  /** Of `plugin.js`, as it was downloaded. */
  sha256: Schema.NullOr(Schema.String),
  installedAt: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  /** What was new in it; left out when that was not known. */
  release: Schema.optionalKey(PluginRelease),
});

/** Decoded form of {@link InstallRecord}. */
export type InstallRecord = typeof InstallRecord.Type;

/** One plugin as its folder has it. */
export interface StoredPlugin {
  readonly found: PluginPackage;
  readonly record: InstallRecord;
}

/** Where Hoard 0.1 kept the version before; removed at the start. */
const PREVIOUS = ".previous";
const NEW = ".new-";
const SWAP = ".swap-";
const RECORD = "install.json";

const decodeRecord = Schema.decodeUnknownOption(InstallRecord);

/** A folder without a record was copied in by hand, and is used. */
const COPIED: InstallRecord = {
  source: null,
  tag: null,
  sha256: null,
  installedAt: null,
  enabled: true,
};

/** Reads one plugin's folder, or fails with what is wrong with it. */
const read = (folder: string): StoredPlugin => {
  const found = readPackage(readFileSync(join(folder, "package.json"), "utf8"));
  if (!existsSync(join(folder, "plugin.js"))) throw new Error("There is no plugin.js in it.");
  const path = join(folder, RECORD);
  if (!existsSync(path)) return { found, record: COPIED };
  const record = decodeRecord(JSON.parse(readFileSync(path, "utf8")));
  return {
    found,
    record: Option.getOrThrowWith(record, () => new Error("Its install.json cannot be read.")),
  };
};

/** Replaces the record in a plugin's folder. */
const writeRecord = (folder: string, record: InstallRecord): void => {
  const path = join(folder, RECORD);
  writeFileSync(`${path}.new`, JSON.stringify(record, null, 2));
  renameSync(`${path}.new`, path);
};

/** The plugins folder. What it says is what is on disk; every change is a rename. */
export class PluginFolder {
  constructor(private readonly root: string) {}

  private at(id: string): string {
    return join(this.root, id);
  }

  /** Where the version in use waits while a new one takes its place. */
  private aside(id: string): string {
    return join(this.root, `${SWAP}${id}`);
  }

  /** Where a plugin's program is. */
  script(id: string): string {
    return join(this.at(id), "plugin.js");
  }

  /**
   * Every plugin that can be used, after tidying what a stopped install left.
   * One that cannot be read is left alone and named in the log.
   */
  load(): ReadonlyArray<StoredPlugin> {
    if (!existsSync(this.root)) return [];
    this.tidy();
    let names: ReadonlyArray<string> = [];
    // Hoard starts without its plugins rather than not at all.
    attempt("The plugins folder cannot be read", () => (names = readdirSync(this.root)));
    return names.flatMap((name) => {
      if (name.startsWith(".")) return [];
      try {
        const plugin = read(join(this.root, name));
        if (plugin.found.hoard.id !== name) throw new Error("Its id is not its folder's name.");
        return [plugin];
      } catch (error) {
        console.warn(
          `The plugin in ${join(this.root, name)} is not used: ${error instanceof Error ? error.message : "it cannot be read"}`,
        );
        return [];
      }
    });
  }

  /** Finishes or undoes what a stopped change left, each on its own: one failure stops no other. */
  private tidy(): void {
    let names: ReadonlyArray<string> = [];
    attempt("The plugins folder cannot be read", () => (names = readdirSync(this.root)));
    for (const name of names) {
      if (name.startsWith(NEW) || name === PREVIOUS) this.drop(join(this.root, name));
    }
    // Hoard was stopped during an update: the old version comes back unless the new one is there.
    for (const name of names) {
      if (!name.startsWith(SWAP)) continue;
      const [id, aside] = [name.slice(SWAP.length), join(this.root, name)];
      attempt(`The interrupted change of ${id} could not be finished`, () => {
        if (existsSync(this.at(id))) this.drop(aside);
        else renameSync(aside, this.at(id));
      });
    }
  }

  /** An empty folder to install into; {@link place} or {@link drop} ends it. */
  stage(): string {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    return mkdtempSync(join(this.root, NEW));
  }

  /** Never fails: what stays is removed at the next start, and the outcome is the caller's. */
  drop(staged: string): void {
    attempt(`${staged} could not be removed`, () =>
      rmSync(staged, { recursive: true, force: true }),
    );
  }

  /** Puts a staged plugin in place of the version there, which stays when that fails. */
  place(staged: string, { found, record }: StoredPlugin): void {
    const { id } = found.hoard;
    writeFileSync(join(staged, RECORD), JSON.stringify(record, null, 2));
    if (!existsSync(this.at(id))) return renameSync(staged, this.at(id));
    const aside = this.aside(id);
    // Left by an update that did finish, as there is a version in place.
    this.drop(aside);
    renameSync(this.at(id), aside);
    try {
      renameSync(staged, this.at(id));
    } catch (error) {
      renameSync(aside, this.at(id));
      throw error;
    }
    this.drop(aside);
  }

  /** Stores a changed record. */
  write(id: string, record: InstallRecord): void {
    writeRecord(this.at(id), record);
  }

  /** Deletes a plugin. */
  remove(id: string): void {
    // First: alone, it would be put back at the next start.
    rmSync(this.aside(id), { recursive: true, force: true });
    rmSync(this.at(id), { recursive: true, force: true });
  }
}

/** Runs one step of tidying, and says so when it fails. */
const attempt = (what: string, step: () => unknown): void => {
  try {
    step();
  } catch (error) {
    console.warn(`${what}: ${error instanceof Error ? error.message : "unknown"}`);
  }
};

/** A plugin as clients see it. */
export const shownPlugin = ({ found, record }: StoredPlugin): InstalledPlugin => ({
  id: found.hoard.id,
  name: found.hoard.name,
  version: found.version,
  description: found.description ?? null,
  match: found.hoard.match,
  source: record.source,
  installedAt: record.installedAt,
  enabled: record.enabled,
  release: record.release ?? null,
});
