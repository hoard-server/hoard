import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { ActiveTab } from "../../shared/Browser.ts";
import { SentHeaders } from "../../shared/Settings.ts";
import { SUBTITLE_FORMATS } from "../../shared/streams.ts";

/** An address found on the tab's page; see `FoundStream`. */
const Found = Schema.Struct({
  url: Schema.String,
  kind: Schema.Literals(["hls", "dash", "video", "subtitle"]),
  frameId: Schema.Finite,
  documentId: Schema.optional(Schema.String),
  origin: Schema.NullOr(Schema.String),
  sent: Schema.optionalKey(SentHeaders),
  format: Schema.optionalKey(Schema.Literals(SUBTITLE_FORMATS)),
  bytes: Schema.optionalKey(Schema.Finite),
  ending: Schema.optionalKey(Schema.String),
});

/** What was found on the page the popup is over; nothing when Chrome can't say. */
export class GetStreams extends Query.Service<GetStreams>()("extension/GetStreams", {
  args: {},
  success: Schema.Array(Found),
  staleTime: "0 seconds",
}) {
  /** Reads {@link ActiveTab}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      return () => tab.found.pipe(Effect.orElseSucceed(() => []));
    }),
  );
}
