import { Context, type Effect } from "effect";

import type { PortCheck, PortCheckFailed, TorrentPort } from "../../domain/TorrentPort.ts";

/** The port torrent peers connect to. */
export class PeerPort extends Context.Service<
  PeerPort,
  {
    /** What can be said of it on this computer. */
    readonly state: Effect.Effect<TorrentPort>;
    /**
     * Asks a site on the internet to connect to it. The site sees this
     * server's public address, so it is asked only when a person wants to know.
     */
    readonly check: Effect.Effect<PortCheck, PortCheckFailed>;
  }
>()("hoard/PeerPort") {}
