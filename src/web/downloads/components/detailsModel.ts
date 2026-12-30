/** The Schemas of a download's details: the Model, and what they react to and tell the page. */
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import { Pick, Picks } from "../../../ui/torrentModel.ts";
import { DetailsLayout } from "../../shell/Preferences.ts";

/** What the details show at once. */
export const DetailsTab = Schema.Literals([
  "general",
  "files",
  "progress",
  "speed",
  "peers",
  "trackers",
  "log",
]);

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
  /** Something was done to a torrent's list of files. */
  PickedFiles: { pick: Pick },
  ClickedUndoFiles: {},
  ClickedApplyFiles: {},
  AppliedFiles: { id: Schema.String },
  /** The server said anew which files a torrent takes. */
  ReadChoice: {},
  FailedFiles: { id: Schema.String, reason: Schema.String },
  /** The dashes in the picture of the peers are to stand still, or to move again. */
  ChangedMotion: { still: Schema.Boolean },
  ClickedStopUpload: {},
  ChangedTrackers: { text: Schema.String },
  ClickedUndoTrackers: {},
  /** The torrent's own trackers are to be asked again. */
  ClickedOwnTrackers: {},
  SubmittedTrackers: {},
  SavedTrackers: { id: Schema.String },
  FailedTrackers: { id: Schema.String, reason: Schema.String },
  ClickedRestart: {},
  ClosedRestart: {},
  RestartedTorrent: {},
  FailedRestart: { id: Schema.String, reason: Schema.String },
});

/** Decoded form of {@link DetailsMessage}. */
export type DetailsMessage = typeof DetailsMessage.Type;

/** What the details tell the page. */
export const DetailsEvents = UiSchema.TaggedEnum({
  Closed: {},
  ChangedLayout: { layout: DetailsLayout },
  CopiedLink: { url: Schema.String, name: Schema.String },
  /** The download is to be uploaded no more. */
  StoppedUpload: { id: Schema.String },
  LostSession: {},
});

/** The Model of the details. */
export const DetailsModel = Schema.Struct({
  tab: DetailsTab,
  roomy: Schema.Boolean,
  /** What was done to the list of files of the torrent `id`; `null` for nothing. */
  files: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      picks: Picks,
      /**
       * Whose ticks show. `server`: what it said last. `changed`: ticked here and
       * not applied. `applied`: it took them, and has not been read since.
       */
      ticks: Schema.Literals(["server", "changed", "applied"]),
      /** Why it could not be applied. */
      error: Schema.NullOr(Schema.String),
    }),
  ),
  /** The picture of the peers stands still. */
  still: Schema.Boolean,
  /** What was done to the trackers of the torrent `id`; `null` for nothing. */
  trackers: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      /** What is typed; `null` for what the server has. */
      text: Schema.NullOr(Schema.String),
      saved: Schema.Boolean,
      /** Why they could not be saved. */
      error: Schema.NullOr(Schema.String),
    }),
  ),
  /** The torrent asked about: whether it is to restart, to ask its new trackers. */
  restarting: Schema.NullOr(Schema.String),
  /** Why the restart asked for last failed. */
  restartError: Schema.NullOr(Schema.String),
  /** The size while the edge moves; `null` for the size that is kept. */
  size: Schema.NullOr(Schema.Finite),
  /** A drag of the edge: where it started, and how large the panel was then. */
  drag: Schema.NullOr(Schema.Struct({ at: Schema.Finite, from: Schema.Finite })),
});

/** The view builder of the details, typed by their messages. */
export type DetailsH = Html.H<DetailsMessage>;
