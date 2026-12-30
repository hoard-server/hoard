import { Schema } from "effect";

/** The port torrent peers connect to, and what can be said of it on this computer. */
export const TorrentPort = Schema.Struct({
  port: Schema.Finite,
  /**
   * `free`: Hoard can use it, and opens it with the first torrent.
   * `open`: Hoard's torrents use it. `taken`: Hoard cannot have it, as when
   * another program does; torrents still download, but no peer can connect.
   */
  state: Schema.Literals(["free", "open", "taken"]),
});

/** Decoded form of {@link TorrentPort}. */
export type TorrentPort = typeof TorrentPort.Type;

/** The answer of `POST /api/torrents/port/check`. */
export const PortCheck = Schema.Struct({
  /** Whether a computer on the internet got through, by TCP. */
  reachable: Schema.Boolean,
});

/** Decoded form of {@link PortCheck}. */
export type PortCheck = typeof PortCheck.Type;

/** The port could not be checked. `reason` is safe to show. */
export class PortCheckFailed extends Schema.TaggedError<PortCheckFailed>()("PortCheckFailed", {
  reason: Schema.String,
}) {}
