/**
 * The download window's size. It opens wide, as only a page can tell how big
 * the screen is, and the service worker has none; on a small screen the
 * window then makes itself tall instead.
 */

/** What was found on the left and the choices on the right. */
export const LANDSCAPE = { width: 880, height: 640 } as const;

/**
 * Following a download, which has less to show: its blocks are folded away,
 * and unfolded they may be scrolled to.
 */
export const LANDSCAPE_PROGRESS = { width: 880, height: 480 } as const;

/** One above the other. */
export const PORTRAIT = { width: 560, height: 720 } as const;

/** The size for a screen with this much room beside the system's bars. */
export const sizeFor = (room: number): typeof LANDSCAPE | typeof PORTRAIT =>
  room >= LANDSCAPE.width + 80 ? LANDSCAPE : PORTRAIT;

/** What a window is showing: the choices, or the download that came of them. */
export type WindowStep = "choose" | "follow";

/**
 * How far a window may be from the size it was given and still count as having
 * it: a scaled screen rounds. More than that is someone's own choice.
 */
const NEAR = 2;

/**
 * The height for a step, or `null` to leave the window alone: it is a tall one,
 * or someone gave it a size of their own.
 */
export const heightFor = (
  step: WindowStep,
  now: { readonly width: number; readonly height: number },
): number | null => {
  const [from, to] =
    step === "follow" ? [LANDSCAPE, LANDSCAPE_PROGRESS] : [LANDSCAPE_PROGRESS, LANDSCAPE];
  const ours =
    Math.abs(now.width - from.width) <= NEAR && Math.abs(now.height - from.height) <= NEAR;
  return ours ? to.height : null;
};
