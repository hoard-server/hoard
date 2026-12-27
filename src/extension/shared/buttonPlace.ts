/** Where the button on videos sits. Plain code, for the script in pages and the service worker. */

/** The places of the setting, as the picker shows them: row by row, without the middle. */
export const BUTTON_PLACES = [
  "top-left",
  "top",
  "top-right",
  "left",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right",
] as const;

/** One of {@link BUTTON_PLACES}. */
export type ButtonPlace = (typeof BUTTON_PLACES)[number];

/**
 * A spot as a share of the way, from 0 at the left or top edge to 1 at the
 * other. Not in pixels, so it stays on the video whatever its size.
 */
export interface Spot {
  readonly x: number;
  readonly y: number;
}

/** Where the button was moved to on one site. */
export interface SitePlace extends Spot {
  readonly site: string;
  /** Turned off, the place is only remembered. */
  readonly on: boolean;
}

/** Sites kept at most; past it the ones moved longest ago go. */
export const MAX_SITE_PLACES = 500;

/** The button's distance from the video's edges and the window's. */
const GAP = 10;

/** How much higher the places at the bottom are: players have their controls there. */
const CONTROLS = 48;

/** The spot a place of the setting stands for. */
export const spotOf = (place: ButtonPlace): Spot => ({
  x: place.endsWith("left") ? 0 : place.endsWith("right") ? 1 : 0.5,
  y: place.startsWith("top") ? 0 : place.startsWith("bottom") ? 1 : 0.5,
});

interface Size {
  readonly width: number;
  readonly height: number;
}

interface Box extends Size {
  readonly left: number;
  readonly top: number;
}

const between = (value: number, least: number, most: number): number =>
  Math.max(least, Math.min(value, most));

/** How far a button can go inside the video. */
const room = (video: Size, button: Size): Size => ({
  width: Math.max(video.width - button.width - 2 * GAP, 0),
  height: Math.max(video.height - button.height - 2 * GAP, 0),
});

/**
 * The button's left and top edge in the window. Of a video that is partly
 * scrolled away, the button stays in sight.
 *
 * @param moved - The spot was chosen by hand, so it is kept as it is.
 */
export const positionAt = (
  spot: Spot,
  video: Box,
  button: Size,
  window: Size,
  moved: boolean,
): { readonly left: number; readonly top: number } => {
  const { width, height } = room(video, button);
  const lift = !moved && spot.y === 1 ? Math.min(CONTROLS, height / 3) : 0;
  return {
    left: between(
      video.left + GAP + spot.x * width,
      GAP,
      Math.max(window.width - button.width - GAP, GAP),
    ),
    top: between(
      video.top + GAP + spot.y * height - lift,
      GAP,
      Math.max(window.height - button.height - GAP, GAP),
    ),
  };
};

/** The spot of a button whose edges are there: the inverse of {@link positionAt}, kept on the video. */
export const spotFrom = (
  { left, top }: { readonly left: number; readonly top: number },
  video: Box,
  button: Size,
): Spot => {
  const { width, height } = room(video, button);
  const share = (way: number, most: number) =>
    most === 0 ? 0.5 : Math.round(between(way / most, 0, 1) * 10_000) / 10_000;
  return {
    x: share(left - video.left - GAP, width),
    y: share(top - video.top - GAP, height),
  };
};

/** The site a page's place is kept for; `null` for a page without one. */
export const siteOf = (url: string): string | null => {
  const page = URL.parse(url);
  return page === null || !/^https?:$/.test(page.protocol)
    ? null
    : page.hostname.replace(/^www\./, "").replace(/\.$/, "");
};

const isShare = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 1;

/** A spot as a page sent it, or `null` for anything else. */
export const readSpot = (value: { readonly x?: unknown; readonly y?: unknown }): Spot | null =>
  isShare(value.x) && isShare(value.y) ? { x: value.x, y: value.y } : null;

/** The places with this site's set, the last one moved at the end. */
export const withPlace = (
  places: ReadonlyArray<SitePlace>,
  place: SitePlace,
): ReadonlyArray<SitePlace> =>
  [...places.filter(({ site }) => site !== place.site), place].slice(-MAX_SITE_PLACES);
