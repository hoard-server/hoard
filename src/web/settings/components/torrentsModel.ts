/** The Torrents page's Schemas, apart so its cards draw with them without importing the page. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { PortCheck } from "../../../domain/TorrentPort.ts";

/** Facts the Torrents page reacts to. */
export const TorrentsMessage = UiSchema.TaggedEnum({
  ClickedCheck: {},
  SucceededCheck: { check: PortCheck },
  FailedCheck: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
  ClickedOpenNavigation: {},
});

/** What the last check from the internet came to. */
export const PortResult = UiSchema.TaggedEnum({
  None: {},
  Reachable: {},
  Unreachable: {},
  /** It says nothing about the port. */
  Failed: { reason: Schema.String },
});

/** Decoded form of {@link PortResult}. */
export type PortResult = typeof PortResult.Type;

/** The Torrents page's Model. */
export const TorrentsModel = Schema.Struct({ result: PortResult });
