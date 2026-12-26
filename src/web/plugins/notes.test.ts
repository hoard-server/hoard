import { describe, expect, test } from "bun:test";

import { readNotes } from "./notes.ts";

describe("a release's text", () => {
  test("becomes headings, lists and paragraphs", () => {
    expect(
      readNotes(
        "## What's **new**\r\n\r\nFirst line\r\nof one.\n\n- `a` works\n  again\n* see [the docs](https://a.test/x)\n\nEnd.",
      ),
    ).toEqual([
      { kind: "heading", text: "What's new" },
      { kind: "text", text: "First line of one." },
      { kind: "list", items: ["a works again", "see the docs"] },
      { kind: "text", text: "End." },
    ]);
  });

  test("keeps no HTML, picture or comment, and not GitHub's own line", () => {
    expect(
      readNotes(
        "<!-- by hand -->\n<img src=x onerror=alert(1)>\n![x](https://a.test/p.png)\nPlain <b>text</b>\n\n**Full Changelog**: https://github.com/a/b/compare/v1...v2",
      ),
    ).toEqual([{ kind: "text", text: "Plain text" }]);
    expect(readNotes("")).toEqual([]);
    expect(readNotes("<!-- never closed")).toEqual([]);
  });
});
