/**
 * How torrents are uploaded: whether a finished one goes on, how fast all of
 * them together, and with how many people each exchanges data. One form with
 * one Save; the settings of the other pages stay as they are.
 */
import { Layer, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import {
  MOST_PEERS,
  ServerSettings,
  type SettingsChange,
  UPLOAD_RATIO,
} from "../../../domain/Settings.ts";
import { field } from "../../../ui/form.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, ERROR, HINT, INPUT, LABEL } from "../../../ui/tokens.ts";
import { isSignedOut } from "../../shared/request.ts";
import { SaveSettings } from "../commands.ts";
import { GetSettings } from "../queries/GetSettings.ts";
import { SettingsApi } from "../services/SettingsApi.ts";
import { formatLimit, LIMIT_UNITS, limitError, parseLimit, splitLimit } from "../speedLimit.ts";
import { LimitMode, LimitUnit, SettingsNotice } from "./model.ts";

/** What is typed, as it is typed. */
const Draft = Schema.Struct({
  /** A finished torrent stops, or is uploaded to the ratio. */
  after: Schema.Literals(["stop", "ratio"]),
  ratio: Schema.String,
  mode: LimitMode,
  amount: Schema.String,
  unit: LimitUnit,
  peers: Schema.String,
});
type Draft = typeof Draft.Type;

/** The three fields that can be wrong. */
const FieldName = Schema.Literals(["ratio", "amount", "peers"]);
type FieldName = typeof FieldName.Type;
type Errors = Readonly<Record<FieldName, string | null>>;

/** Facts the form reacts to. */
export const UploadMessage = UiSchema.TaggedEnum({
  LoadedSettings: { settings: ServerSettings },
  /** Something was typed or chosen: these are the parts that are new. */
  Changed: {
    after: Schema.optionalKey(Draft.fields.after),
    ratio: Schema.optionalKey(Schema.String),
    mode: Schema.optionalKey(LimitMode),
    amount: Schema.optionalKey(Schema.String),
    unit: Schema.optionalKey(LimitUnit),
    peers: Schema.optionalKey(Schema.String),
  },
  LeftField: { name: FieldName },
  Submitted: {},
  FocusedField: {},
  Saved: { settings: ServerSettings },
  Refused: { status: Schema.Finite, reason: Schema.String },
  LostSession: {},
});
type UploadMessage = typeof UploadMessage.Type;
type H = Html.H<UploadMessage>;

/** What the form tells its page. */
export const UploadEvents = UiSchema.TaggedEnum({ LostSession: {} });

const FieldRef = Html.ref("UploadField", "input");

const draftOf = ({ uploadRatio, uploadSpeedLimit, mostPeers }: ServerSettings): Draft => ({
  after: uploadRatio === null ? "stop" : "ratio",
  ratio: String(uploadRatio ?? 1),
  mode: uploadSpeedLimit === null ? "off" : "limit",
  ...(uploadSpeedLimit === null
    ? ({ amount: "1", unit: "MiB" } as const)
    : splitLimit(uploadSpeedLimit)),
  peers: String(mostPeers),
});

/** A number as people type it: a comma may stand for the point. */
const numberOf = (text: string): number =>
  /^\d+(?:[.,]\d+)?$/.test(text.trim()) ? Number(text.trim().replace(",", ".")) : Number.NaN;

/** What is wrong with each field; one that is not in use is never wrong. */
export const uploadErrors = ({ after, ratio, mode, amount, unit, peers }: Draft): Errors => {
  const times = numberOf(ratio);
  const people = numberOf(peers);
  return {
    ratio:
      after === "stop" || (times >= UPLOAD_RATIO.min && times <= UPLOAD_RATIO.max)
        ? null
        : `Enter a number from ${UPLOAD_RATIO.min} to ${UPLOAD_RATIO.max}, such as 1.5.`,
    amount: mode === "off" ? null : limitError(amount, unit),
    peers:
      Number.isInteger(people) && people >= MOST_PEERS.min && people <= MOST_PEERS.max
        ? null
        : `Enter a whole number from ${MOST_PEERS.min} to ${MOST_PEERS.max}.`,
  };
};

const NO_ERRORS: Errors = { ratio: null, amount: null, peers: null };

/** The settings a draft without errors stands for. */
const changeOf = ({ after, ratio, mode, amount, unit, peers }: Draft): SettingsChange => {
  const limit = parseLimit(amount, unit);
  return {
    uploadRatio: after === "stop" ? null : numberOf(ratio),
    uploadSpeedLimit: mode === "limit" && limit.ok ? limit.bytes : null,
    mostPeers: numberOf(peers),
  };
};

const savedText = ({ uploadRatio, uploadSpeedLimit }: ServerSettings): string =>
  `Saved. ${
    uploadRatio === null
      ? "Torrents stop when they are finished"
      : `Finished torrents are uploaded to a ratio of ${uploadRatio}`
  }; ${uploadSpeedLimit === null ? "no upload limit" : `at most ${formatLimit(uploadSpeedLimit)} for all together`}.`;

/** One radio with its label after it. */
const radio = (
  h: H,
  options: {
    readonly group: string;
    readonly value: string;
    readonly label: string;
    readonly checked: boolean;
    readonly onChoose: UploadMessage;
  },
) => {
  const id = h.id(options.group, options.value);
  return h.div
    .key(options.value)
    .class("flex items-center gap-2.5")
    .children(
      h.input
        .class("size-4 shrink-0")
        .attrs({ id, type: "radio", name: h.id(options.group), value: options.value })
        .checked(options.checked)
        .on("change", () => options.onChoose),
      h.label.class("text-sm font-medium").attr("for", id).children(options.label),
    );
};

/** The form, without its Layers, for tests. */
export const UploadFormNoDeps = Html.component({
  name: "UploadForm",
  model: Schema.Struct({
    draft: Draft,
    /** A person changed it, so what the server says does not replace it. */
    edited: Schema.Boolean,
    errors: Schema.Struct({
      ratio: Schema.NullOr(Schema.String),
      amount: Schema.NullOr(Schema.String),
      peers: Schema.NullOr(Schema.String),
    }),
    notice: SettingsNotice,
  }),
  message: UploadMessage,
  events: UploadEvents,
  queries: {
    settings: {
      query: GetSettings,
      args: () => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? UploadMessage.LoadedSettings({ settings: result.value })
          : Option.exists(AsyncResult.error(result), isSignedOut)
            ? UploadMessage.LostSession()
            : undefined,
    },
  },
}).make({
  init: () => ({
    draft: {
      after: "stop",
      ratio: "1",
      mode: "off",
      amount: "1",
      unit: "MiB",
      peers: "55",
    } as const,
    edited: false,
    errors: NO_ERRORS,
    notice: SettingsNotice.Idle(),
  }),
  update: {
    LoadedSettings: ($, { settings }) =>
      $.model.edited ? $.model : $.evolve({ draft: draftOf(settings), errors: NO_ERRORS }),
    // Typing only takes an error away, once it is put right; leaving the field brings one.
    Changed: ($, { _tag, ...parts }) => {
      const draft = { ...$.model.draft, ...parts };
      const wrong = uploadErrors(draft);
      const { errors } = $.model;
      return $.evolve({
        draft,
        edited: true,
        notice: () => SettingsNotice.Idle(),
        errors: {
          ratio: errors.ratio && wrong.ratio,
          amount: errors.amount && wrong.amount,
          peers: errors.peers && wrong.peers,
        },
      });
    },
    LeftField: ($, { name }) =>
      $.evolve({
        errors: { ...$.model.errors, [name]: uploadErrors($.model.draft)[name] },
      }),
    Submitted: ($) => {
      // Not before the settings are known: the form would overwrite what nobody saw.
      if (Option.isNone(AsyncResult.value($.queries.settings))) return $.model;
      const errors = uploadErrors($.model.draft);
      const first = FieldName.literals.find((name) => errors[name] !== null);
      if (first !== undefined) {
        return $.evolve({ errors }).run(
          HtmlCommand.focus(FieldRef.at(first), () => UploadMessage.FocusedField()),
        );
      }
      return $.evolve({ errors, edited: true, notice: () => SettingsNotice.Idle() }).run(
        SaveSettings.make({ settings: changeOf($.model.draft) }).pipe(
          Command.match({
            onSuccess: (settings) => UploadMessage.Saved({ settings }),
            onFailure: ({ status, reason }) => UploadMessage.Refused({ status, reason }),
          }),
        ),
      );
    },
    FocusedField: ($) => $.model,
    // The fields are locked while it is saved, so the draft is what was sent.
    Saved: ($, { settings }) =>
      $.evolve({
        draft: draftOf(settings),
        edited: false,
        notice: () => SettingsNotice.Done({ text: savedText(settings) }),
      }),
    Refused: ($, { status, reason }) =>
      status === 401
        ? $.emit(UploadEvents.LostSession())
        : $.evolve({ notice: () => SettingsNotice.Refused({ reason }) }),
    LostSession: ($) => $.emit(UploadEvents.LostSession()),
  },
  view: (h, { draft, errors, notice }) => {
    const known = Option.isSome(AsyncResult.value(h.queries.settings));
    const saving = h.isRunning(SaveSettings);
    const headingId = h.id("heading");
    const problem = known ? null : Option.getOrNull(AsyncResult.error(h.queries.settings));
    /** A short text field for a number. */
    const number = (name: FieldName, inputmode: "decimal" | "numeric") =>
      h.input
        .ref(FieldRef.at(name))
        .class(`${INPUT} max-w-32 tabular-nums`)
        .value(draft[name])
        .on("blur", UploadMessage.LeftField({ name }))
        .attrs({ name, type: "text", inputmode, autocomplete: "off", enterkeyhint: "done" });
    return h.section
      .class(`${CARD} h-fit p-5`)
      .attr("aria-labelledby", headingId)
      .children(
        h.h2.class("text-base font-semibold").attr("id", headingId).children("Uploading"),
        h.p
          .class(`mt-1 ${HINT}`)
          .children(
            "Whoever downloads a torrent also sends what they have to the others. Hoard always does so while it downloads.",
          ),
        problem === null
          ? null
          : Notice(h, "danger", { className: "mt-3" }).key("problem").children(problem.reason),
        h.form
          .key("form")
          .class("mt-4 space-y-5")
          .attrs({ novalidate: "", "aria-labelledby": headingId })
          .on("submit", UploadMessage.Submitted())
          .children(
            h.fieldset
              .key("after")
              .class("space-y-3 disabled:opacity-60")
              .attr("disabled", !known || saving ? "" : undefined)
              .children(
                h.legend.class(LABEL).children("When a torrent is finished"),
                radio(h, {
                  group: "after",
                  value: "stop",
                  label: "Stop",
                  checked: draft.after === "stop",
                  onChoose: UploadMessage.Changed({ after: "stop" }),
                }),
                radio(h, {
                  group: "after",
                  value: "ratio",
                  label: "Upload it until a ratio is reached",
                  checked: draft.after === "ratio",
                  onChoose: UploadMessage.Changed({ after: "ratio" }),
                }),
                h.div.class("pl-6.5").children(
                  field(h, {
                    name: "ratio",
                    label: "Ratio",
                    hint: "1 sends as much as the torrent is large, 2 twice as much. It takes no place in the queue. Torrents that finished while this was Stop stay stopped.",
                    error: errors.ratio,
                    control: (wiring) =>
                      number("ratio", "decimal")
                        .attrs({ ...wiring })
                        .on("input", ({ value }) =>
                          UploadMessage.Changed({ ratio: value, after: "ratio" }),
                        ),
                  }),
                ),
              ),
            h.fieldset
              .key("limit")
              .class("space-y-3 disabled:opacity-60")
              .attr("disabled", !known || saving ? "" : undefined)
              .children(
                h.legend.class(LABEL).children("Upload speed limit"),
                radio(h, {
                  group: "mode",
                  value: "off",
                  label: "Off",
                  checked: draft.mode === "off",
                  onChoose: UploadMessage.Changed({ mode: "off" }),
                }),
                radio(h, {
                  group: "mode",
                  value: "limit",
                  label: "Limit all torrents together to",
                  checked: draft.mode === "limit",
                  onChoose: UploadMessage.Changed({ mode: "limit" }),
                }),
                h.div.class("space-y-1.5 pl-6.5").children(
                  h.div.class("flex flex-wrap items-end gap-2").children(
                    h.div.class("w-32 space-y-1.5").children(
                      h.label.class(LABEL).attr("for", h.id("amount")).children("Speed"),
                      number("amount", "decimal")
                        .attrs({
                          id: h.id("amount"),
                          "aria-invalid": errors.amount === null ? undefined : "true",
                          "aria-describedby": h.id("amount-error"),
                        })
                        .on("input", ({ value }) =>
                          UploadMessage.Changed({ amount: value, mode: "limit" }),
                        ),
                    ),
                    h.div.class("space-y-1.5").children(
                      h.label.class(LABEL).attr("for", h.id("unit")).children("Unit"),
                      h.select
                        .class(`${INPUT} w-auto pr-8`)
                        .attrs({ id: h.id("unit"), name: "unit" })
                        .value(draft.unit)
                        .on("change", ({ value }) =>
                          UploadMessage.Changed({
                            unit: value === "MiB" ? "MiB" : "KiB",
                            mode: "limit",
                          }),
                        )
                        .children(
                          LIMIT_UNITS.map((unit) =>
                            h.option.key(unit).attr("value", unit).children(`${unit}/s`),
                          ),
                        ),
                    ),
                  ),
                  h.p.class(ERROR).attr("id", h.id("amount-error")).children(errors.amount),
                ),
              ),
            h.fieldset
              .key("peers")
              .class("disabled:opacity-60")
              .attr("disabled", !known || saving ? "" : undefined)
              .children(
                field(h, {
                  name: "peers",
                  label: "Most peers for each torrent",
                  hint: "Peers are the others who share a torrent. More may be faster, and gives your router more to do. Torrents that run already keep theirs.",
                  error: errors.peers,
                  control: (wiring) =>
                    number("peers", "numeric")
                      .attrs({ ...wiring })
                      .on("input", ({ value }) => UploadMessage.Changed({ peers: value })),
                }),
              ),
            liveRegion(h, "status")
              .class("empty:hidden")
              .children(
                SettingsNotice.match(notice, {
                  Idle: () => null,
                  Done: ({ text }) => Notice(h, "success").children(text),
                  Refused: ({ reason }) => Notice(h, "danger").children(`Not saved. ${reason}`),
                }),
              ),
            button(h, {
              kind: "icon-text",
              tone: "primary",
              type: "submit",
              label: "Save",
              busyLabel: "Saving…",
              icon: "save",
              busy: saving,
              disabled: !known,
            }),
          ),
      );
  },
});

/** The form with its Layers. The root provides the Eden client. */
export const UploadForm = UploadFormNoDeps.pipe(
  Component.provide(
    Layer.mergeAll(GetSettings.layer, SaveSettings.layer).pipe(Layer.provide(SettingsApi.layer)),
  ),
);
