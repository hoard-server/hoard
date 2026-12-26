/** What releases of a plugin say is new in them. */
import type { PluginRelease } from "../../../domain/Plugin.ts";
import { HINT } from "../../../ui/tokens.ts";
import { formatDateTime } from "../../shared/format.ts";
import type { H } from "../components/model.ts";
import { readNotes } from "../notes.ts";

/** One release: its version, when it came out, and its text. */
export const releaseNotes = (h: H, { version, publishedAt, notes }: PluginRelease) => {
  const blocks = readNotes(notes);
  return h.div
    .key(version)
    .class("space-y-2 text-sm")
    .attr("data-release", version)
    .children(
      h.p
        .class("flex flex-wrap items-baseline gap-x-2")
        .children(
          h.span.class("font-mono font-semibold tabular-nums").children(version),
          publishedAt === null
            ? null
            : h.time
                .class(`text-xs ${HINT}`)
                .attr("datetime", publishedAt)
                .children(formatDateTime(publishedAt)),
        ),
      blocks.length === 0
        ? h.p.class(HINT).children("Its author wrote nothing about it.")
        : blocks.map((block, at) =>
            block.kind === "list"
              ? h.ul
                  .key(String(at))
                  .class("list-disc space-y-1 pl-5")
                  .children(block.items.map((item, nth) => h.li.key(String(nth)).children(item)))
              : h.p
                  .key(String(at))
                  .class(`wrap-anywhere ${block.kind === "heading" ? "font-medium" : ""}`)
                  .children(block.text),
          ),
    );
};
