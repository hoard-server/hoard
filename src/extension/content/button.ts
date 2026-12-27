/**
 * Runs in every page while "Download button on videos" is on: puts a button on
 * each video, over the page rather than in it, so no page's styles or scripts
 * touch it. The service worker decides what a press downloads.
 */
import { positionAt, type Spot, spotFrom } from "../shared/buttonPlace.ts";
import type { ButtonLook, PageMessage } from "../shared/pageMessages.ts";

/** Smaller videos are previews and ads, on which a button would only be in the way. */
const SMALLEST = { width: 200, height: 110 } as const;

/** The handle has to go this far, in pixels, before it moves the button: less is an unsteady click. */
const DRAG_FROM = 4;

/** How far an arrow key moves the button, in pixels. */
const STEP = 15;

/** The arrow keys, with the way each goes and how it is told. */
const ARROWS: Readonly<Record<string, readonly [x: number, y: number, way: string]>> = {
  ArrowLeft: [-1, 0, "left"],
  ArrowRight: [1, 0, "right"],
  ArrowUp: [0, -1, "up"],
  ArrowDown: [0, 1, "down"],
};

/** A move by keys is kept this long after the last one. */
const SETTLE_MS = 500;

/** How often videos that came, went or moved without a scroll are looked for. */
const LOOK_MS = 1000;

const STYLE = `
  :host { all: initial; }
  .bar {
    position: fixed; z-index: 2147483647; display: flex; align-items: center; gap: 2px;
    padding: 3px; border-radius: 999px; background: #047857; color: #fff;
    font: 600 13px/1 system-ui, sans-serif; box-shadow: 0 1px 6px rgb(0 0 0 / .45);
    transition: opacity .15s;
  }
  .bar[hidden] { display: none; }
  .bar.away:not(:focus-within) { opacity: 0; pointer-events: none; }
  button {
    all: unset; box-sizing: border-box; display: flex; align-items: center; justify-content: center;
    gap: 6px; min-width: 28px; height: 28px; padding: 0 6px; border-radius: 999px; cursor: pointer;
  }
  button:hover { background: #065f46; }
  .handle {
    min-width: 16px; padding: 0; cursor: grab; touch-action: none;
    -webkit-user-select: none; user-select: none;
  }
  .handle.dragging { cursor: grabbing; }
  .handle svg { width: 10px; fill: currentColor; stroke: none; }
  .told { position: fixed; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  button:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
  svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2.25;
    stroke-linecap: round; stroke-linejoin: round; }
  @media (prefers-reduced-motion: reduce) { .bar { transition: none; } }
  @media (forced-colors: active) { .bar { border: 1px solid ButtonBorder; } }
`;

const DOWNLOAD = ["M12 15V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5"];
/** Two columns of dots. */
const GRIP = [3, 7].flatMap((x) =>
  [5, 12, 19].map((y) => `M${x - 1.75} ${y}a1.75 1.75 0 1 0 3.5 0a1.75 1.75 0 1 0-3.5 0`),
);
const CLOSE = ["M18 6 6 18", "m6 6 12 12"];

const icon = (paths: ReadonlyArray<string>, viewBox = "0 0 24 24"): SVGSVGElement => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
};

const makeButton = (name: string, paths: ReadonlyArray<string>, onPress: () => void) => {
  const button = document.createElement("button");
  button.type = "button";
  button.title = name;
  button.setAttribute("aria-label", name);
  button.append(icon(paths));
  // A page's own scripts may not press it.
  button.addEventListener("click", (event) => event.isTrusted && onPress());
  return button;
};

const makeHandle = (): HTMLButtonElement => {
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "handle";
  handle.title = "Drag to move this button, or use the arrow keys";
  handle.setAttribute("aria-label", "Move the download button. Use the arrow keys.");
  handle.append(icon(GRIP, "0 0 10 24"));
  return handle;
};

/** Whether this script still belongs to the running extension: an update cuts it off. */
const isAlive = (): boolean =>
  (chrome.runtime as { readonly id?: string } | undefined)?.id !== undefined;

/** Asks the worker; `undefined` once the extension was updated under the page. */
const send = async <A>(message: PageMessage): Promise<A | undefined> => {
  try {
    return await chrome.runtime.sendMessage<PageMessage, A>(message);
  } catch {
    return undefined;
  }
};

/** How far up a video's player is looked for. */
const PARENTS = 8;

/** The part two boxes share. */
const shared = (a: DOMRect, b: DOMRect): DOMRect => {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  return new DOMRect(
    left,
    top,
    Math.max(Math.min(a.right, b.right) - left, 0),
    Math.max(Math.min(a.bottom, b.bottom) - top, 0),
  );
};

const bigEnough = ({ width, height }: DOMRect): boolean =>
  width >= SMALLEST.width && height >= SMALLEST.height;

/**
 * The part of a video its player lets through. A player may park its video out
 * of sight until it plays, as YouTube does: then the player's own box counts.
 */
const boxOf = (video: HTMLVideoElement): DOMRect => {
  let box = video.getBoundingClientRect();
  if (!bigEnough(box)) return box;
  let parent = video.parentElement;
  for (let up = 0; up < PARENTS && parent !== null && parent !== document.body; up += 1) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    const clip = parent.getBoundingClientRect();
    if (overflowX !== "visible" && overflowY !== "visible" && bigEnough(clip)) {
      const part = shared(box, clip);
      const scrolls = /auto|scroll/.test(overflowX + overflowY);
      // Scrolled out of its list, not parked in its player: nowhere to be seen.
      if (scrolls && !bigEnough(part)) return part;
      box = bigEnough(part) ? part : clip;
    }
    parent = parent.parentElement;
  }
  return box;
};

/** Where the video is, when a button on it could be seen; `null` otherwise. */
const placeOf = (video: HTMLVideoElement): DOMRect | null => {
  const box = boxOf(video);
  const seen =
    bigEnough(box) &&
    box.bottom > 0 &&
    box.right > 0 &&
    box.top < innerHeight &&
    box.left < innerWidth;
  return seen && video.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    ? box
    : null;
};

/** A button on the page, with its size, which does not change. */
interface Bar {
  readonly element: HTMLElement;
  readonly width: number;
  readonly height: number;
}

const start = (): void => {
  const videos = document.getElementsByTagName("video");
  const bars = new Map<HTMLVideoElement, Bar>();
  /** Closed by the user, until the page loads again. */
  const closed = new WeakSet<HTMLVideoElement>();
  const host = document.createElement("hoard-video-button");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STYLE);
  root.adoptedStyleSheets = [sheet];
  /** Tells screen readers of a move by keys. */
  const told = document.createElement("div");
  told.className = "told";
  told.setAttribute("aria-live", "polite");
  root.append(told);
  // The page's shortcuts and players do not hear what is meant for the button.
  for (const type of [
    "pointerdown",
    "mousedown",
    "pointerup",
    "mouseup",
    "pointermove",
    "mousemove",
    "click",
    "dblclick",
    "keydown",
    "keyup",
  ]) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }

  let look: ButtonLook | null = null;
  let pointer = { x: -1, y: -1 };
  /** The video whose button is moved, or not yet kept: what the worker says of the spot is older. */
  let moving: HTMLVideoElement | null = null;
  /** Moved here but not kept, as in an incognito window: it holds until the page loads again. */
  let ownSpot: Spot | null = null;

  const windowSize = () => ({ width: document.documentElement.clientWidth, height: innerHeight });

  /** Puts the button of `video`, and so those of the page's other videos, there. Gives its spot. */
  const moveTo = (video: HTMLVideoElement, left: number, top: number): Spot | null => {
    const bar = bars.get(video);
    const box = placeOf(video);
    if (look === null || bar === undefined || box === null) return null;
    moving = video;
    look = { ...look, spot: spotFrom({ left, top }, box, bar), moved: true };
    draw();
    return look.spot;
  };

  /** Has the spot kept for the site. */
  const keepSpot = async (spot: Spot): Promise<void> => {
    const kept = (await send<boolean>({ move: spot })) === true;
    // Moved again meanwhile: that move is kept by itself.
    if (look?.spot !== spot) return;
    ownSpot = kept ? null : spot;
    moving = null;
  };

  /** Lets the handle move the button, by the pointer and by keys. */
  const makeMovable = (handle: HTMLElement, element: HTMLElement, video: HTMLVideoElement) => {
    /** Where it was dragged to, until it is let go. */
    let dropped: Spot | null = null;
    /** Where the pointer went down, from the button's edges and in the window. */
    let from: { dx: number; dy: number; x: number; y: number } | null = null;
    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !event.isTrusted) return;
      const { left, top } = element.getBoundingClientRect();
      const { clientX: x, clientY: y } = event;
      from = { dx: x - left, dy: y - top, x, y };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", ({ clientX: x, clientY: y }) => {
      if (from === null) return;
      const dragging = handle.classList.contains("dragging");
      if (!dragging && Math.hypot(x - from.x, y - from.y) < DRAG_FROM) return;
      handle.classList.add("dragging");
      dropped = moveTo(video, x - from.dx, y - from.dy) ?? dropped;
    });
    // Also when the drag is cut short, as by a dialog.
    handle.addEventListener("lostpointercapture", () => {
      from = null;
      handle.classList.remove("dragging");
      if (dropped !== null) void keepSpot(dropped);
      dropped = null;
    });
    let settling: ReturnType<typeof setTimeout> | undefined;
    handle.addEventListener("keydown", (event) => {
      const arrow = ARROWS[event.key];
      if (arrow === undefined || !event.isTrusted) return;
      // Else the page scrolls.
      event.preventDefault();
      const { left, top } = element.getBoundingClientRect();
      const spot = moveTo(video, left + arrow[0] * STEP, top + arrow[1] * STEP);
      if (spot === null) return;
      told.textContent = `Moved ${arrow[2]}`;
      clearTimeout(settling);
      settling = setTimeout(() => {
        told.textContent = "";
        void keepSpot(spot);
      }, SETTLE_MS);
    });
  };

  const barFor = (video: HTMLVideoElement, { small, movable }: ButtonLook): Bar => {
    const made = document.createElement("div");
    made.className = "bar";
    const press = makeButton("Download with Hoard", DOWNLOAD, () => {
      void send({ download: { src: video.currentSrc || video.src } });
    });
    if (!small) press.append("Download");
    if (movable) {
      const handle = makeHandle();
      makeMovable(handle, made, video);
      made.append(handle);
    }
    made.append(
      press,
      makeButton("Hide this button", CLOSE, () => {
        closed.add(video);
        draw();
      }),
    );
    root.append(made);
    // Before it is measured.
    if (!host.isConnected) document.documentElement.append(host);
    const bar = { element: made, width: made.offsetWidth, height: made.offsetHeight };
    bars.set(video, bar);
    return bar;
  };

  const clear = (): void => {
    for (const { element } of bars.values()) element.remove();
    bars.clear();
    moving = null;
    host.remove();
  };

  const draw = (): void => {
    const now = look;
    if (now === null) return clear();
    const present = new Set<HTMLVideoElement>(videos);
    for (const [video, bar] of bars) {
      if (present.has(video) && !closed.has(video)) continue;
      bar.element.remove();
      bars.delete(video);
      if (moving === video) moving = null;
    }
    for (const video of present) {
      if (closed.has(video)) continue;
      const box = placeOf(video);
      const bar = bars.get(video) ?? (box === null ? null : barFor(video, now));
      if (bar === null) continue;
      const { element } = bar;
      element.hidden = box === null;
      if (box === null) continue;
      const { left, top } = positionAt(now.spot, box, bar, windowSize(), now.moved);
      element.style.left = `${left}px`;
      element.style.top = `${top}px`;
      const over =
        pointer.x >= box.left &&
        pointer.x <= box.right &&
        pointer.y >= box.top &&
        pointer.y <= box.bottom;
      element.classList.toggle("away", !now.always && !over && moving === null);
    }
    if (bars.size > 0 && !host.isConnected) document.documentElement.append(host);
  };

  /** One drawing a frame, however many events ask for it. */
  let waiting = false;
  const drawSoon = (): void => {
    if (waiting || (bars.size === 0 && videos.length === 0)) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      draw();
    });
  };

  /** Reads the settings. */
  const ask = async (): Promise<void> => {
    const next = (await send<ButtonLook | null>({ look: true })) ?? null;
    // Before the button is made again: one moved but not yet kept stays where it is.
    const spot = moving === null ? ownSpot : look?.spot;
    // Only another shape needs another button: one being moved, or with the focus, stays.
    if (next?.small !== look?.small || next?.movable !== look?.movable) clear();
    look = next?.movable !== true || !spot ? next : { ...next, spot, moved: true };
    draw();
  };

  const passive = { capture: true, passive: true } as const;
  addEventListener("scroll", drawSoon, passive);
  addEventListener("resize", drawSoon, passive);
  document.addEventListener(
    "pointermove",
    ({ clientX, clientY }) => {
      pointer = { x: clientX, y: clientY };
      if (look?.always === false) drawSoon();
    },
    passive,
  );
  document.documentElement.addEventListener("pointerleave", () => {
    pointer = { x: -1, y: -1 };
    if (look?.always === false) drawSoon();
  });
  // The settings changed.
  chrome.runtime.onMessage.addListener(() => void ask());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void ask();
  });
  const looking = setInterval(() => {
    if (!isAlive()) {
      // The extension was updated: its new script puts up a button that works.
      clearInterval(looking);
      look = null;
      return clear();
    }
    if (document.visibilityState === "visible") drawSoon();
  }, LOOK_MS);
  void ask();
};

// Pages already open get the script a second time when the switch is turned on again.
const page = globalThis as typeof globalThis & { hoardButton?: () => boolean };
if (page.hoardButton?.() !== true) {
  page.hoardButton = isAlive;
  start();
}
