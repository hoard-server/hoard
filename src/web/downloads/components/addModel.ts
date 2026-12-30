/**
 * The add dialog's Schemas, rules and choices: what the steps draw with, in a
 * module of their own so the views do not import the dialog.
 */
import { Schema } from "effect";
import { UiSchema, Validation } from "effect/ui";

import { Job, LIMITS, Media } from "../../../domain/Job.ts";
import { Resolved } from "../../../domain/Resolve.ts";
import { isMagnet, TorrentOffer } from "../../../domain/Torrent.ts";
import { TAKE_FIELDS } from "../../../ui/takeModel.ts";
import { Pick, Picks } from "../../../ui/torrentModel.ts";

/** Rules of the add form. */
export const AddValidation = Validation.make(
  {
    url: {
      required: "Enter an address, or choose a torrent file",
      rules: [
        [
          (url) =>
            isMagnet(url.trim()) ||
            (/^https?:\/\/\S+$/i.test(url.trim()) && URL.canParse(url.trim())),
          "Start with https://, http:// or magnet:, such as https://example.com/file.iso",
        ],
      ],
    },
    fileName: {
      rules: [
        [
          (name) => name.trim().length <= LIMITS.fileNameLength,
          `At most ${LIMITS.fileNameLength} characters`,
        ],
      ],
    },
  },
  { mode: "onBlur" },
);

/** The fields of the add form. */
export const FieldName = Schema.Literals(["url", "fileName"]);

/** Step 1 asks for the address; step 2 shows what it is and what to take from it. */
export const AddStep = Schema.Literals(["address", "details"]);

/** Facts the add dialog reacts to. */
export const AddFormMessage = UiSchema.TaggedEnum({
  ChangedField: { name: FieldName, value: Schema.String },
  LeftField: { name: FieldName },
  ClosedDialog: {},
  /** Continue on step 1: the address is looked up. */
  SubmittedAddress: {},
  SucceededLookup: {
    url: Schema.String,
    resolved: Resolved,
    /** Why a torrent file is offered as a plain one. */
    note: Schema.optionalKey(Schema.String),
  },
  /** `source` is the address, or the name of the file it was read from. */
  FoundTorrent: { source: Schema.String, offer: TorrentOffer },
  /** It was opened with a downloaded torrent file, which its props hold. */
  OpenedOffer: {},
  /** Chosen, or dropped on the dialog. */
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  DraggedIn: {},
  DraggedOut: {},
  /** Something was done to the list of the torrent's files. */
  PickedFiles: { pick: Pick },
  /** The magnet link is added without waiting for its list of files. */
  ClickedTakeAll: {},
  FailedLookup: { status: Schema.Finite, reason: Schema.String },
  ClickedBack: {},
  ChoseKind: { kind: Media.fields.kind },
  /** A height the page offers, or `null` for the best when it names none. */
  ChoseHeight: { height: Schema.NullOr(Schema.Finite) },
  /** The list of subtitles opened or closed. */
  ToggledPicking: { open: Schema.Boolean },
  ToggledSubtitle: { lang: Schema.String, auto: Schema.Boolean },
  ChoseCategory: { category: Schema.String },
  /** The download button on step 2. */
  SubmittedForm: {},
  SucceededAddJob: { job: Job },
  FailedAddJob: { status: Schema.Finite, reason: Schema.String },
});

/** Decoded form of {@link AddFormMessage}. */
export type AddFormMessage = typeof AddFormMessage.Type;

/** What the dialog tells the page. */
export const AddFormEvents = UiSchema.TaggedEnum({
  /** Closed without adding; what was typed is kept for next time. */
  Closed: {},
  Added: { job: Job },
  LostSession: {},
});

/** What the dialog says after a try. */
export const AddNotice = UiSchema.TaggedEnum({
  Idle: {},
  Refused: { reason: Schema.String },
  /** The torrent is in the list already. */
  Already: { reason: Schema.String },
  /** Nobody sent the list of files of the magnet link. */
  Silent: {},
});

/** The dialog's Model. The lookup's answer is kept with the address it is for. */
export const AddModel = Schema.Struct({
  form: AddValidation.State,
  step: AddStep,
  looking: Schema.Boolean,
  /** What the lookup found, on step 2; `null` on step 1. */
  resolved: Schema.NullOr(Resolved),
  /** The torrent found instead, on step 2. */
  torrent: Schema.NullOr(Schema.Struct({ source: Schema.String, offer: TorrentOffer })),
  picks: Picks,
  /** Other people are asked for a magnet link's list of files, which can be cut short. */
  asking: Schema.Boolean,
  /** A file is held over the dialog. */
  over: Schema.Boolean,
  ...TAKE_FIELDS,
  adding: Schema.Boolean,
  notice: AddNotice,
});

/** Decoded form of {@link AddModel}. */
export type AddModel = typeof AddModel.Type;
