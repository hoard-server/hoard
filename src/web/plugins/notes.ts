/**
 * Reads the text of a GitHub release into blocks to draw. Hoard draws them
 * itself, as plain text: nothing an author writes becomes HTML, a link or a
 * picture on the dashboard.
 */

/** One block of a release's text. */
export type NotesBlock =
  | { readonly kind: "heading" | "text"; readonly text: string }
  | { readonly kind: "list"; readonly items: ReadonlyArray<string> };

/** A line without Markdown's marks: a link is its text, and a picture is left out. */
const plainLine = (line: string): string =>
  line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/\*\*|__|`/g, "")
    .trim();

/** The blocks of `markdown`: headings, lists and paragraphs; all else is text. */
export const readNotes = (markdown: string): ReadonlyArray<NotesBlock> => {
  const blocks: Array<NotesBlock> = [];
  /** Whether the next line goes on with the last block, or a blank line ended it. */
  let open = false;
  for (const raw of markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/)) {
    // The line GitHub adds by itself, which says nothing without its link.
    if (/^\s*\*\*Full Changelog\*\*/.test(raw) || /^\s*(?:```|~~~)/.test(raw)) continue;
    const [, heading] = /^#{1,6}\s+(.*)$/.exec(raw) ?? [];
    const [, item] = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(raw) ?? [];
    const text = plainLine(heading ?? item ?? raw);
    if (text === "") {
      open = false;
      continue;
    }
    const last = blocks.at(-1);
    if (heading !== undefined) {
      blocks.push({ kind: "heading", text });
      open = false;
      continue;
    }
    if (item !== undefined) {
      if (last?.kind === "list")
        blocks[blocks.length - 1] = { ...last, items: [...last.items, text] };
      else blocks.push({ kind: "list", items: [text] });
    } else if (open && last?.kind === "list") {
      const items = [...last.items.slice(0, -1), `${last.items.at(-1) ?? ""} ${text}`];
      blocks[blocks.length - 1] = { ...last, items };
    } else if (open && last?.kind === "text") {
      blocks[blocks.length - 1] = { kind: "text", text: `${last.text} ${text}` };
    } else blocks.push({ kind: "text", text });
    open = true;
  }
  return blocks;
};
