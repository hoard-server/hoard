/** The characters a file name may have, for the server and for forms that must know its length. */

/** Path separators, control characters and marks that reorder displayed text. */
const FORBIDDEN = /[/\\\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/**
 * Characters Windows does not allow in a name, as their full-width twins, the
 * way yt-dlp writes them. A share shows a file named with one of the first
 * under a made-up short name, such as `IJCKNC~E.MP4`.
 */
const LOOKALIKES: Readonly<Record<string, string>> = {
  "|": "｜",
  "?": "？",
  ":": "：",
  "*": "＊",
  '"': "＂",
  "<": "＜",
  ">": "＞",
};

/**
 * A name with only characters every system shows and opens, not yet cut to a
 * length: some become longer in UTF-8. It is empty when nothing is left.
 */
export const plainName = (raw: string): string =>
  raw
    .toWellFormed()
    .replace(FORBIDDEN, "_")
    .replace(/[|?:*"<>]/g, (character) => LOOKALIKES[character] ?? "_")
    // No leading dot: no `..`, no hidden files, nothing named like our own folder.
    .replace(/^[.\s]+/, "");
