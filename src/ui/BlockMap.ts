/**
 * A download as a field of small blocks, each the same share of the file: grey
 * until it arrives, then green. A file that comes in several parts at once
 * fills in several places. The bar of `Meter.ts` shows the same in one line.
 */
import type { Html } from "effect/ui/html";

import { type Job, PIECE_CELLS, PIECE_FULL } from "../domain/Job.ts";

/** How much of a block has arrived. */
export type BlockFill = "none" | "some" | "all";

const fillOf = (level: number): BlockFill =>
  level <= 0 ? "none" : level >= PIECE_FULL ? "all" : "some";

/**
 * The blocks of a job, first to last, or `null` when its size is not known.
 * One whose parts are not known, such as a stream, fills from the start.
 */
export const blocksOf = ({
  state,
  sizeBytes,
  doneBytes,
  pieces,
}: Pick<Job, "state" | "sizeBytes" | "doneBytes" | "pieces">): ReadonlyArray<BlockFill> | null => {
  if (state === "done") return new Array<BlockFill>(PIECE_CELLS).fill("all");
  if (pieces !== undefined && pieces !== "") {
    return [...pieces].map((digit) => fillOf(Number.parseInt(digit, 16)));
  }
  if (sizeBytes === null || sizeBytes === 0) return null;
  const filled = (doneBytes / sizeBytes) * PIECE_CELLS;
  return Array.from({ length: PIECE_CELLS }, (_, i) => fillOf((filled - i) * PIECE_FULL));
};

/** How many have arrived, in words. */
export const blockWords = (blocks: ReadonlyArray<BlockFill>): string =>
  `${blocks.filter((fill) => fill === "all").length} of ${blocks.length} blocks`;

/** The field, read as one picture. */
export const blockMap = <M>(h: Html.H<M>, blocks: ReadonlyArray<BlockFill>) =>
  h.div
    .class("block-map")
    .attrs({ role: "img", "aria-label": `${blockWords(blocks)} have arrived` })
    .children(blocks.map((fill, i) => h.span.key(String(i)).attr("data-fill", fill)));
