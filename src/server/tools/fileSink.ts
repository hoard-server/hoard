/** Writes a file that may be run as soon as it is written. */
import { open } from "node:fs/promises";

/** A file being written, chunk by chunk. */
export interface FileSink {
  write(chunk: Uint8Array): Promise<void>;
  /** Closes the file: it is closed for real once this resolves. */
  end(): Promise<void>;
}

/**
 * Opens `path` for writing, empty. Not `Bun.file(path).writer()`: its `end()`
 * can resolve while the file is still open (Bun 1.5.0), and Linux refuses to
 * start a program that is open for writing (`ETXTBSY`), so an update failed
 * now and then.
 */
export const fileSink = async (path: string): Promise<FileSink> => {
  const file = await open(path, "w");
  return {
    // Not `file.write`, which may write only a part.
    write: (chunk) => file.writeFile(chunk),
    end: () => file.close(),
  };
};
