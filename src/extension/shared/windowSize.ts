/**
 * The download window's size. It opens wide, as only a page can tell how big
 * the screen is, and the service worker has none; on a small screen the
 * window then makes itself tall instead.
 */

/** What was found on the left and the choices on the right. */
export const LANDSCAPE = { width: 880, height: 640 } as const;

/** One above the other. */
export const PORTRAIT = { width: 560, height: 720 } as const;

/** The size for a screen with this much room beside the system's bars. */
export const sizeFor = (room: number): typeof LANDSCAPE | typeof PORTRAIT =>
  room >= LANDSCAPE.width + 80 ? LANDSCAPE : PORTRAIT;
