/** The Schemas of a download's details: the Model, and what they react to and tell the page. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { DetailsLayout } from "../../shell/Preferences.ts";

/** What the details show at once. */
export const DetailsTab = Schema.Literals(["general", "progress", "speed", "log"]);

/** Decoded form of {@link DetailsTab}. */
export type DetailsTab = typeof DetailsTab.Type;

/** Facts the details react to. */
export const DetailsMessage = UiSchema.TaggedEnum({
  ChoseTab: { tab: DetailsTab },
  ClickedCopyLink: {},
  ClickedMove: {},
  ClickedClose: {},
  /** The edge between the list and the panel was pressed, `at` pixels along the way it moves. */
  StartedResize: { at: Schema.Finite },
  /** How large the panel really is as a drag starts: a small window holds it below its own size. */
  MeasuredStart: { size: Schema.Finite },
  MovedEdge: { at: Schema.Finite },
  EndedResize: {},
  CancelledResize: {},
  /** An arrow key, Home or End on the edge: `by` pixels larger. */
  SteppedEdge: { by: Schema.Finite },
  /** How large it became: that is what is kept. */
  Settled: { size: Schema.Finite },
  /** The window became wide enough for the panel at the right, or stopped being. */
  ChangedRoom: { roomy: Schema.Boolean },
  LostSession: {},
});

/** Decoded form of {@link DetailsMessage}. */
export type DetailsMessage = typeof DetailsMessage.Type;

/** What the details tell the page. */
export const DetailsEvents = UiSchema.TaggedEnum({
  Closed: {},
  ChangedLayout: { layout: DetailsLayout },
  CopiedLink: { url: Schema.String, name: Schema.String },
  LostSession: {},
});

/** The Model of the details. */
export const DetailsModel = Schema.Struct({
  tab: DetailsTab,
  roomy: Schema.Boolean,
  /** The size while the edge moves; `null` for the size that is kept. */
  size: Schema.NullOr(Schema.Finite),
  /** A drag of the edge: where it started, and how large the panel was then. */
  drag: Schema.NullOr(Schema.Struct({ at: Schema.Finite, from: Schema.Finite })),
});

/** The view builder of the details, typed by their messages. */
export type DetailsH = Html.H<DetailsMessage>;
