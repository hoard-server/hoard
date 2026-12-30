/**
 * Where the picture of a torrent's peers draws each of them: you in the
 * middle, the others around you, a line to each. Pure, apart from drawing.
 */
import type { Peer } from "../../domain/Torrent.ts";

/** The drawing's own units; CSS gives it its size. */
export const PICTURE = { width: 600, height: 470, x: 300, y: 235, you: 36 } as const;

/** Peers drawn at most: more would lie on each other. The list has them all. */
export const MOST_DRAWN = 40;

/** More than this take two rings. */
const ONE_RING = 18;
/** How many of two rings' peers are in the inner one. */
const INNER = 15;

/** A peer with something that tells it from the others: two may show one address. */
export interface NamedPeer extends Peer {
  readonly id: string;
}

/** One line between you and a peer, along which data moves from `from` to `to`. */
export interface Flow {
  readonly way: "receive" | "send";
  readonly from: Point;
  readonly to: Point;
  readonly width: number;
  /** How long one dash takes to where the next one was, in seconds. */
  readonly seconds: number;
}

/** A place in the drawing. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A peer as drawn. */
export interface Spot extends Point {
  readonly peer: NamedPeer;
  readonly radius: number;
  /** Where the line to it begins and ends. */
  readonly line: { readonly from: Point; readonly to: Point };
  readonly flows: ReadonlyArray<Flow>;
}

const bpsOf = ({ receiveBps, sendBps }: Peer): number => receiveBps + sendBps;

/** The peers, busiest first, each told apart. */
export const busiestFirst = (peers: ReadonlyArray<Peer>): ReadonlyArray<NamedPeer> => {
  const seen = new Map<string, number>();
  return peers
    .map((peer) => {
      const before = seen.get(peer.address) ?? 0;
      seen.set(peer.address, before + 1);
      return { ...peer, id: before === 0 ? peer.address : `${peer.address}#${before}` };
    })
    .toSorted((a, b) => bpsOf(b) - bpsOf(a) || (a.id < b.id ? -1 : 1));
};

const round = (value: number): number => Math.round(value * 100) / 100;

/** Thicker and faster for more speed. In steps, so a small change does not make the dashes jump. */
const flowOf = (way: Flow["way"], bps: number, from: Point, to: Point): Flow => {
  const root = Math.sqrt(bps / 1024);
  return {
    way,
    from,
    to,
    width: round(1.5 + Math.min(5, root / 9)),
    seconds: Math.max(0.4, 1.8 - Math.floor(root / 8) * 0.2),
  };
};

/**
 * Where each of the busiest peers is drawn. They go round in the order of
 * their addresses, not of their speeds, so nobody moves as speeds change.
 *
 * @param peers - As {@link busiestFirst} gives them.
 */
export const placePeers = (peers: ReadonlyArray<NamedPeer>): ReadonlyArray<Spot> => {
  const drawn = peers.slice(0, MOST_DRAWN).toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const two = drawn.length > ONE_RING;
  const inner = two ? INNER : drawn.length;
  const radius = two ? 11 : 15;
  return drawn.map((peer, index) => {
    const outside = index >= inner;
    const [at, of] = outside ? [index - inner + 0.5, drawn.length - inner] : [index, inner];
    const angle = (2 * Math.PI * at) / of - Math.PI / 2;
    const [wide, high] = outside ? [272, 212] : two ? [178, 132] : [235, 185];
    const x = PICTURE.x + wide * Math.cos(angle);
    const y = PICTURE.y + high * Math.sin(angle);
    const length = Math.hypot(x - PICTURE.x, y - PICTURE.y);
    const ahead = { x: (x - PICTURE.x) / length, y: (y - PICTURE.y) / length };
    /** A place this far from you, and this far beside the line. */
    const along = (far: number, beside: number): Point => ({
      x: round(PICTURE.x + ahead.x * far - ahead.y * beside),
      y: round(PICTURE.y + ahead.y * far + ahead.x * beside),
    });
    const [near, far] = [PICTURE.you + 7, length - radius - 3];
    // Two lines lie beside each other.
    const beside = peer.receiveBps > 0 && peer.sendBps > 0 ? 4 : 0;
    return {
      peer,
      x: round(x),
      y: round(y),
      radius,
      line: { from: along(near, 0), to: along(far, 0) },
      flows: [
        ...(peer.receiveBps > 0
          ? [flowOf("receive", peer.receiveBps, along(far, beside), along(near, beside))]
          : []),
        ...(peer.sendBps > 0
          ? [flowOf("send", peer.sendBps, along(near, -beside), along(far, -beside))]
          : []),
      ],
    };
  });
};

/** The slice of a circle that `share` of it is, from the top, clockwise; `null` for all or none. */
export const slicePath = ({ x, y }: Point, radius: number, share: number): string | null => {
  if (share <= 0 || share >= 0.999) return null;
  const angle = share * 2 * Math.PI;
  const end = { x: round(x + radius * Math.sin(angle)), y: round(y - radius * Math.cos(angle)) };
  return `M${x} ${y}V${y - radius}A${radius} ${radius} 0 ${share > 0.5 ? 1 : 0} 1 ${end.x} ${end.y}Z`;
};

/** How much somebody has, rounded down: 100% only for everything. */
export const shareWords = (share: number): string => `${Math.floor(share * 100)}%`;
