import { Context, type Effect } from "effect";

import type { ResolveRequest } from "../../domain/Resolve.ts";
import type { EngineError } from "./DownloadEngine.ts";

/** Gets `.torrent` files: the one a magnet link stands for, or one from a web site. */
export class Metainfos extends Context.Service<
  Metainfos,
  {
    /**
     * Asks peers for it. It may never come: the caller sets how long to wait,
     * and interrupts.
     *
     * @param link - A link `readMagnet` gave.
     * @param directory - The download folder; only Hoard's own folder in it is used.
     */
    fetch(link: string, directory: string): Effect.Effect<Uint8Array, EngineError>;
    /**
     * Downloads one from a web address, as a file's download would ask for it.
     * What comes is only bounded in size: the caller reads whether it is a torrent.
     */
    download(request: ResolveRequest): Effect.Effect<Uint8Array, EngineError>;
  }
>()("hoard/Metainfos") {}
