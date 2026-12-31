/**
 * Who a torrent exchanges data with: a picture with you in the middle, and the
 * same as a list. Pointing at somebody in one shows them in both. The picture
 * is for the eye alone; the list says everything it does.
 */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Peer } from "../../../domain/Torrent.ts";
import { button } from "../../../ui/IconButton.ts";
import { HINT } from "../../../ui/tokens.ts";
import { formatSpeed } from "../../shared/format.ts";
import {
  busiestFirst,
  MOST_DRAWN,
  type NamedPeer,
  PICTURE,
  placePeers,
  type Point,
  shareWords,
  slicePath,
  type Spot,
} from "../swarm.ts";

/** Facts the picture and the list react to. */
export const SwarmMessage = UiSchema.TaggedEnum({
  /** `null` once the pointer has left. */
  PointedAt: { id: Schema.NullOr(Schema.String) },
  ClickedMotion: {},
});
type SwarmMessage = typeof SwarmMessage.Type;
type H = Html.H<SwarmMessage>;

/** What the picture tells the details. */
export const SwarmEvents = UiSchema.TaggedEnum({
  /** The dashes are to stand still, or to move again. */
  ChangedMotion: { still: Schema.Boolean },
});

/** A circle filled as far as somebody has the torrent. */
const pie = (h: H, at: Point, radius: number, share: number) => {
  const circle = { cx: `${at.x}`, cy: `${at.y}`, r: `${radius}` };
  const slice = slicePath(at, radius, share);
  return [
    h.circle.key("empty").class("swarm-empty").attrs(circle),
    slice === null
      ? share > 0
        ? h.circle.key("have").class("swarm-have").attrs(circle)
        : null
      : h.path.key("have").class("swarm-have").attrs({ d: slice }),
    h.circle
      .key("ring")
      .class("swarm-ring")
      .attrs({ ...circle, r: `${radius + 1}` }),
  ];
};

const pathOf = (from: Point, to: Point): string => `M${from.x} ${from.y}L${to.x} ${to.y}`;

/** What passes between you and a peer: a moving line each way, or a thin one for nothing. */
const linesTo = (h: H, { peer, flows, line }: Spot, dimmed: boolean) =>
  h.g
    .key(`line:${peer.id}`)
    .attr("data-dimmed", dimmed ? "" : undefined)
    .children(
      flows.length === 0
        ? h.path
            .key("idle")
            .class("swarm-idle")
            .attrs({ d: pathOf(line.from, line.to) })
        : flows.map(({ way, from, to, width, seconds }) => {
            const attrs = { d: pathOf(from, to), "stroke-width": `${width}` };
            return h.g
              .key(way)
              .class(`swarm-${way}`)
              .children(
                h.path.class("swarm-lane").attrs(attrs),
                h.path
                  .class("swarm-flow")
                  .attrs(attrs)
                  .style({ "--flow-time": `${seconds.toFixed(1)}s` }),
              );
          }),
    );

/** What somebody is, in one line. */
const tipWords = ({ address, program, share }: NamedPeer): string =>
  [address, program, `has ${shareWords(share)}`].filter((part) => part !== null).join(" · ");

/** The picture, with what is pointed at in words over it. */
const picture = (
  h: H,
  options: {
    readonly peers: ReadonlyArray<NamedPeer>;
    readonly share: number;
    readonly pointed: string | null;
    readonly still: boolean;
  },
) => {
  const { peers, share, still } = options;
  const spots = placePeers(peers);
  const pointed = spots.find(({ peer }) => peer.id === options.pointed);
  const dimmed = ({ peer }: Spot) => pointed !== undefined && pointed.peer.id !== peer.id;
  const middle = { x: `${PICTURE.x}`, "text-anchor": "middle" };
  return h.div
    .key("picture")
    .class("swarm-picture")
    .children(
      h.div
        .key("stage")
        .class("swarm-stage")
        .attr("aria-hidden", "true")
        .children(
          h.svg
            .key("drawing")
            .attrs({ viewBox: `0 0 ${PICTURE.width} ${PICTURE.height}` })
            .attr("data-still", still ? "" : undefined)
            .children(
              spots.map((spot) => linesTo(h, spot, dimmed(spot))),
              h.g.key("you").children(
                pie(h, PICTURE, PICTURE.you, share),
                h.circle
                  .key("middle")
                  .class("swarm-middle")
                  .attrs({ cx: `${PICTURE.x}`, cy: `${PICTURE.y}`, r: "20" }),
                h.svgText
                  .key("name")
                  .class("swarm-name")
                  .attrs({ ...middle, y: `${PICTURE.y}` })
                  .children("You"),
                h.svgText
                  .key("share")
                  .class("swarm-note")
                  .attrs({ ...middle, y: `${PICTURE.y + 13}` })
                  .children(shareWords(share)),
              ),
              spots.map((spot) =>
                h.g
                  .key(`peer:${spot.peer.id}`)
                  .attr("data-dimmed", dimmed(spot) ? "" : undefined)
                  .on("pointerenter", SwarmMessage.PointedAt({ id: spot.peer.id }))
                  .on("pointerleave", SwarmMessage.PointedAt({ id: null }))
                  .children(
                    // Easier to hit than the circle that shows.
                    h.circle
                      .key("target")
                      .class("swarm-target")
                      .attrs({ cx: `${spot.x}`, cy: `${spot.y}`, r: "20" }),
                    pie(h, spot, spot.radius, spot.peer.share),
                  ),
              ),
              peers.length === 0
                ? h.svgText
                    .key("nobody")
                    .class("swarm-note")
                    .attrs({ ...middle, y: `${PICTURE.y + 72}` })
                    .children("Looking for peers…")
                : null,
            ),
          pointed === undefined
            ? null
            : h.span
                .key("tip")
                .class("swarm-tip")
                .attrs({
                  "data-side":
                    pointed.x < PICTURE.width / 3
                      ? "start"
                      : pointed.x > (PICTURE.width * 2) / 3
                        ? "end"
                        : undefined,
                  "data-under": pointed.y < 70 ? "" : undefined,
                })
                .style({
                  "--x": `${(pointed.x / PICTURE.width) * 100}%`,
                  "--y": `${((pointed.y + (pointed.y < 70 ? 1 : -1) * (pointed.radius + 6)) / PICTURE.height) * 100}%`,
                })
                .children(tipWords(pointed.peer)),
        ),
      h.div
        .key("legend")
        .class("swarm-legend")
        .children(
          h.span.key("receive").attr("data-means", "receive").children("You receive"),
          h.span.key("send").attr("data-means", "send").children("You send"),
          h.span.key("have").attr("data-means", "have").children("How much somebody has"),
          peers.length > MOST_DRAWN
            ? h.span
                .key("some")
                .children(`Drawn: the ${MOST_DRAWN} busiest of ${peers.length} peers`)
            : null,
        ),
      // Movement that goes on by itself needs a way to stop it.
      peers.length === 0
        ? null
        : button(h, {
            kind: "icon",
            ghost: true,
            key: "motion",
            label: still ? "Play the picture" : "Pause the picture",
            icon: still ? "resume" : "pause",
            className: "swarm-motion",
            onClick: SwarmMessage.ClickedMotion(),
          }),
    );
};

/** A speed, or a dash that is read as nothing. */
const speedCell = (h: H, key: string, bps: number) =>
  h.td
    .key(key)
    .class("is-end")
    .children(
      bps === 0
        ? [
            h.span.key("dash").attr("aria-hidden", "true").children("–"),
            h.span.key("words").class("sr-only").children("Nothing"),
          ]
        : formatSpeed(bps),
    );

/** Everybody, busiest first. */
const list = (h: H, peers: ReadonlyArray<NamedPeer>, pointed: string | null) =>
  h.div
    .key("list")
    .class("swarm-list")
    .attrs({ role: "region", tabindex: "0", "aria-label": "Peers" })
    .children(
      h.table.children(
        h.caption.class("sr-only").children("Peers, busiest first"),
        h.thead.children(
          h.tr.children(
            h.th.attr("scope", "col").children("Address"),
            h.th.class("swarm-program").attr("scope", "col").children("Program"),
            h.th.attr("scope", "col").children("Has"),
            h.th.class("is-end").attr("scope", "col").children("You receive"),
            h.th.class("is-end").attr("scope", "col").children("You send"),
          ),
        ),
        h.tbody.children(
          peers.map((peer) =>
            h.tr
              .key(peer.id)
              .attr("data-pointed", peer.id === pointed ? "" : undefined)
              .on("pointerenter", SwarmMessage.PointedAt({ id: peer.id }))
              .on("pointerleave", SwarmMessage.PointedAt({ id: null }))
              .children(
                h.th
                  .key("address")
                  .attr("scope", "row")
                  .children(
                    // An address too long for its column goes on with the port.
                    peer.address.slice(0, peer.address.lastIndexOf(":")),
                    h.wbr.key("break"),
                    peer.address.slice(peer.address.lastIndexOf(":")),
                    // Only one of the two is there, by the room the list has.
                    h.span.class("swarm-program-under").children(peer.program ?? "Unknown"),
                  ),
                h.td
                  .key("program")
                  .class("swarm-program")
                  .children(peer.program ?? "Unknown"),
                h.td.key("share").children(
                  h.span
                    .class("swarm-bar")
                    .attr("aria-hidden", "true")
                    .style({ "--share": `${Math.min(1, peer.share) * 100}%` }),
                  shareWords(peer.share),
                ),
                speedCell(h, "receive", peer.receiveBps),
                speedCell(h, "send", peer.sendBps),
              ),
          ),
        ),
      ),
    );

/** The peers of one torrent that runs. */
export const Swarm = Html.component({
  name: "Swarm",
  props: Schema.Struct({
    peers: Schema.Array(Peer),
    /** How much of the torrent is here, from 0 to 1. */
    share: Schema.Finite,
    /** The dashes stand still. */
    still: Schema.Boolean,
  }),
  model: Schema.Struct({ pointed: Schema.NullOr(Schema.String) }),
  message: SwarmMessage,
  events: SwarmEvents,
}).make({
  init: () => ({ pointed: null }),
  update: {
    PointedAt: ($, { id }) => $.evolve({ pointed: id }),
    ClickedMotion: ($) => $.emit(SwarmEvents.ChangedMotion({ still: !$.props.still })),
  },
  view: (h, { pointed }) => {
    const peers = busiestFirst(h.props.peers);
    return h.div
      .class("swarm")
      .children(
        picture(h, { peers, share: h.props.share, pointed, still: h.props.still }),
        peers.length === 0
          ? h.p
              .key("nobody")
              .class(`swarm-nobody ${HINT}`)
              .children("Nobody is connected yet. Hoard keeps looking.")
          : list(h, peers, pointed),
      );
  },
});
