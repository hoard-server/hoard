/**
 * What a lookup found and what to take from it, for the dashboard's Add URL
 * and the extension's window alike. A page: its picture, title, channel and
 * length beside the choices: Video or Audio only, a quality of those the page
 * offers with their estimated sizes, subtitles, the file name and the category.
 * A file: its name, size, type, host and whether it resumes, with the file
 * name and the category. Wide, the summary and the choices sit side by
 * side; narrow, one above the other: the caller makes a `@container` of what
 * holds it.
 */
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Category } from "../domain/Category.ts";
import { type Media, MEDIA_LIMITS, type SubtitleChoice } from "../domain/Job.ts";
import type { Resolved, ResolvedSubtitle } from "../domain/Resolve.ts";
import { CATEGORY_LOOK } from "./categoryLook.ts";
import { field } from "./form.ts";
import { icon } from "./icons.ts";
import { clockDuration, estimatedSize, shortSize } from "./media.ts";
import { liveRegion, Notice } from "./Notice.ts";
import { containerOf, expectedBytes, MP4_UP_TO, savedExtension } from "./takeModel.ts";
import { HINT, INPUT, LABEL } from "./tokens.ts";

/** A text field of the form, as its component keeps it. */
export interface TakeField<M> {
  readonly value: string;
  /** Its first error, or `null`; left out by a form that does not check it. */
  readonly error?: string | null;
  readonly onInput: (value: string) => M;
  readonly onBlur: M;
}

/** The category as its component keeps it. */
export interface TakeCategory<M> {
  readonly categories: ReadonlyArray<Category>;
  /** The id shown; see `categoryOf`. */
  readonly chosen: string;
  readonly onChoose: (category: string) => M;
}

/** What {@link takeForm} draws, and what it says when something is chosen. */
export interface TakeFormOptions<M> {
  readonly resolved: Resolved;
  /** The address that was looked up. */
  readonly url: string;
  /** What would be taken now; see `mediaOf`. Only read for a page. */
  readonly media: Media;
  readonly fileName: TakeField<M>;
  /** `null` leaves the category out: the list of them could not be read. */
  readonly category: TakeCategory<M> | null;
  /** The room on the server's disk; `null` while not known. */
  readonly freeBytes: number | null;
  /** While the download is being sent. */
  readonly disabled: boolean;
  readonly onKind: (kind: Media["kind"]) => M;
  readonly onHeight: (height: number | null) => M;
  readonly onSubtitle: (subtitle: SubtitleChoice) => M;
  /** The list of subtitles is open. */
  readonly picking: boolean;
  /** The list opened or closed, by its button, a click elsewhere or Escape. */
  readonly onPicking: (open: boolean) => M;
}

/** Automatic subtitle languages shown as they are; more are folded away. */
const FOLD_AFTER = 6;

/** A choice's radio or checkbox, with its label after it. */
export const choice = <M>(
  h: Html.H<M>,
  options: {
    readonly type: "radio" | "checkbox";
    readonly group: string;
    readonly value: string;
    readonly label: View.Input<M, never>;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onChange: M;
    readonly className?: string;
  },
) => {
  const id = h.id(options.group, options.value);
  return h.div
    .key(options.value)
    .class(options.className ?? "flex items-center gap-2.5")
    .children(
      h.input
        .class("size-4 shrink-0 accent-emerald-700 disabled:opacity-50 dark:accent-emerald-500")
        .attrs({
          id,
          type: options.type,
          name: `take-${options.group}`,
          value: options.value,
          disabled: options.disabled === true ? "" : undefined,
        })
        .checked(options.checked)
        .on("change", () => options.onChange),
      h.label
        .class("min-w-0 flex-1 cursor-pointer text-sm")
        .attr("for", id)
        .children(options.label),
    );
};

/** A group of choices with its legend first. */
export const group = <M>(h: Html.H<M>, key: string, legend: string, describedBy?: string) =>
  h.fieldset
    .key(key)
    .class("min-w-0 space-y-2")
    .attr("aria-describedby", describedBy)
    .children(h.legend.class(`${LABEL} mb-1.5`).children(legend));

/** One fact of a file, as a small chip. */
const chip = <M>(h: Html.H<M>, text: string, tone: "plain" | "good" | "warn" = "plain") =>
  h.span
    .key(text)
    .class(
      `inline-flex max-w-full items-center gap-1 truncate rounded-md px-2 py-0.5 text-xs font-medium ${
        tone === "good"
          ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
          : tone === "warn"
            ? "bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200"
            : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
      }`,
    )
    .children(tone === "good" ? icon(h, "check", { size: "size-3.5" }) : null, text);

/** The host of an address, or the address itself when it has none. */
const hostOf = (url: string): string => URL.parse(url)?.hostname ?? url;

/** The page's picture, title, channel, host and length. */
const pageSummary = <M>(
  h: Html.H<M>,
  resolved: Resolved,
  url: string,
  /** What the download needs, once known. */
  space: View.Input<M, never>,
) =>
  h.div.class("flex min-w-0 items-start gap-3 @2xl:flex-col").children(
    resolved.thumbnail === null
      ? null
      : h.div.class("relative w-32 shrink-0 @2xl:w-full").children(
          h.img
            .class("aspect-video w-full rounded-lg bg-slate-200 object-cover dark:bg-slate-800")
            .attrs({
              src: resolved.thumbnail,
              // The title beside it says what it shows.
              alt: "",
              width: "320",
              height: "180",
              loading: "lazy",
              referrerpolicy: "no-referrer",
            }),
          resolved.durationSeconds === null
            ? null
            : h.span
                .class(
                  "absolute right-1.5 bottom-1.5 rounded bg-slate-950/80 px-1.5 py-0.5 font-mono text-xs text-white tabular-nums",
                )
                .attr("aria-hidden", "true")
                .children(clockDuration(resolved.durationSeconds)),
        ),
    h.div.class("min-w-0 flex-1 space-y-1").children(
      h.h2
        .class("line-clamp-3 text-base font-semibold break-words")
        .attr("data-title", "")
        .children(resolved.title === "" ? "Untitled page" : resolved.title),
      h.p
        .class(`${HINT} break-words`)
        .attr("data-uploader", "")
        .children([resolved.uploader, hostOf(url)].filter((part) => part !== null).join(" · ")),
      // The picture shows the length; a screen reader hears it here.
      resolved.durationSeconds === null
        ? null
        : h.p
            .class(resolved.thumbnail === null ? `${HINT} tabular-nums` : "sr-only")
            .children(`Length ${clockDuration(resolved.durationSeconds)}`),
      space,
    ),
  );

/** Video or Audio only, as two radios side by side. */
const kindChoice = <M>(h: Html.H<M>, kind: Media["kind"], onKind: TakeFormOptions<M>["onKind"]) =>
  group(h, "kind", "Take").children(
    h.div.class("grid grid-cols-2 gap-2").children(
      (["video", "audio"] as const).map((value) =>
        choice(h, {
          type: "radio",
          group: "kind",
          value,
          label: value === "video" ? "Video" : "Audio only",
          checked: kind === value,
          onChange: onKind(value),
          className: `flex items-center gap-2.5 rounded-lg border px-3 py-2 ${
            kind === value
              ? "border-emerald-600 bg-emerald-50 dark:border-emerald-400 dark:bg-emerald-950/50"
              : "border-slate-300 dark:border-slate-700"
          }`,
        }),
      ),
    ),
  );

/** `MP4 · ~420 MB`, or what of it is known. */
const qualityDetail = (container: string | null, bytes: number | null): string =>
  [container?.toUpperCase() ?? null, bytes === null ? "size unknown" : estimatedSize(bytes)]
    .filter((part) => part !== null)
    .join(" · ");

/** The heights the page offers, each with what it would save, tallest first. */
const qualityChoice = <M>(
  h: Html.H<M>,
  { resolved, media, onHeight }: Pick<TakeFormOptions<M>, "resolved" | "media" | "onHeight">,
) => {
  const hint = h.id("quality-hint");
  const tall = resolved.heights.some((each) => each > MP4_UP_TO);
  const rows =
    resolved.qualities.length === 0
      ? [
          choice(h, {
            type: "radio",
            group: "quality",
            value: "best",
            label: [
              h.span.class("font-medium").children("Best available"),
              " ",
              h.span.class(`ml-1 ${HINT}`).children("The site does not list its qualities"),
            ],
            checked: true,
            onChange: onHeight(null),
          }),
        ]
      : resolved.qualities.map((quality) =>
          choice(h, {
            type: "radio",
            group: "quality",
            value: String(quality.height),
            label: [
              h.span.class("font-medium tabular-nums").children(`${quality.height}p`),
              " ",
              h.span.class(`ml-2 ${HINT} tabular-nums`).children(
                // As this height would be saved with the subtitles chosen now.
                qualityDetail(
                  containerOf({ ...media, maxHeight: quality.height }, resolved),
                  quality.bytes,
                ),
              ),
            ],
            checked: media.maxHeight === quality.height,
            onChange: onHeight(quality.height),
            className:
              "flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-slate-900/5 dark:hover:bg-white/5",
          }),
        );
  return group(h, "quality", "Quality", tall ? hint : undefined).children(
    h.div.class("-mx-2 grid gap-0.5 @xl:grid-cols-2").children(rows),
    tall
      ? h.p
          .class(`text-xs ${HINT}`)
          .attr("id", hint)
          .children(
            "1440p and above may be saved as MKV. With subtitles, 1080p or below keeps the video MP4.",
          )
      : null,
  );
};

/** What Audio only saves. */
const audioLine = <M>(h: Html.H<M>, resolved: Resolved) =>
  h.p
    .key("audio")
    .class("text-sm")
    .attr("data-audio", "")
    .children(
      "Saves the sound as it is served, with its cover and tags: ",
      h.span
        .class("font-medium tabular-nums")
        .children(qualityDetail(resolved.audio?.ext ?? null, resolved.audio?.bytes ?? null)),
    );

/** The chosen subtitles in few words, for the button that opens the list. */
const chosenWords = (
  offered: ReadonlyArray<ResolvedSubtitle>,
  chosen: ReadonlyArray<SubtitleChoice>,
): string => {
  const names = chosen.map(
    ({ lang, auto }) => offered.find((one) => one.lang === lang && one.auto === auto)?.name ?? lang,
  );
  return names.length === 0 ? "None" : names.join(", ");
};

/**
 * The subtitles to embed, behind a button that names those chosen: those the
 * site was given, then its automatic ones, folded away when there are many.
 */
const subtitleChoice = <M>(
  h: Html.H<M>,
  options: Pick<TakeFormOptions<M>, "resolved" | "media" | "onSubtitle" | "picking" | "onPicking">,
) => {
  const { onSubtitle, picking, onPicking } = options;
  const offered = options.resolved.subtitles;
  const chosen = options.media.subtitles ?? [];
  const isChosen = ({ lang, auto }: ResolvedSubtitle) =>
    chosen.some((one) => one.lang === lang && one.auto === auto);
  const full = chosen.length >= MEDIA_LIMITS.subtitles;
  const box = (subtitle: ResolvedSubtitle) =>
    choice(h, {
      type: "checkbox",
      group: subtitle.auto ? "auto-subtitles" : "subtitles",
      value: subtitle.lang,
      label: subtitle.auto ? `${subtitle.name} (auto-generated)` : subtitle.name,
      checked: isChosen(subtitle),
      // At the limit, only taking one away is possible.
      disabled: full && !isChosen(subtitle),
      onChange: onSubtitle({ lang: subtitle.lang, auto: subtitle.auto }),
    });
  const given = offered.filter(({ auto }) => !auto);
  const automatic = offered.filter(({ auto }) => auto);
  const label = h.id("subtitles-label");
  const value = h.id("subtitles-value");
  const panel = h.id("subtitles-panel");
  const words = chosenWords(offered, chosen);
  return h.div
    .key("subtitles")
    .class("min-w-0 space-y-1.5")
    .children(
      h.span.class(LABEL).attr("id", label).children("Subtitles"),
      h.button
        .class(`${INPUT} flex items-center gap-2 text-left`)
        .attrs({
          type: "button",
          popovertarget: panel,
          "aria-expanded": picking ? "true" : "false",
          "aria-labelledby": `${label} ${value}`,
        })
        .children(
          h.span
            .class("min-w-0 flex-1 truncate")
            .attrs({ id: value, title: words })
            .children(words),
          icon(h, "fold", { size: "size-4" }),
        ),
      // Its boxes keep their place in the form: only the top layer shows them elsewhere.
      h.div
        .class("pick-panel")
        .attrs({ id: panel, role: "group", "aria-labelledby": label })
        .popover("auto", picking)
        .on("toggle", ({ open }) => onPicking(open))
        .children(
          h.p
            .class(`mb-2 text-xs ${HINT}`)
            .children(`Embedded in the video. Up to ${MEDIA_LIMITS.subtitles}.`),
          given.length === 0 ? null : h.div.class("grid gap-2").children(given.map(box)),
          automatic.length === 0
            ? null
            : automatic.length <= FOLD_AFTER
              ? h.div.class("mt-2 grid gap-2").children(automatic.map(box))
              : // Sites translate their captions into many languages: those wait behind a click.
                h.details
                  .class("mt-2 border-t border-slate-200 pt-2 dark:border-slate-700")
                  .children(
                    h.summary
                      .class("cursor-pointer text-sm font-medium")
                      .children(`Auto-generated (${automatic.length})`),
                    h.div.class("mt-2 grid gap-2").children(automatic.map(box)),
                  ),
        ),
    );
};

/** The file name field, with the extension what is saved ends in after it when known. */
const nameField = <M>(
  h: Html.H<M>,
  name: TakeField<M>,
  options: { readonly suffix: string | null; readonly hint: string | null },
) => {
  return field(h, {
    name: "fileName",
    label: "File name",
    hint: options.hint,
    hintClass: `text-xs ${HINT}`,
    ...(name.error === undefined ? {} : { error: name.error }),
    className: "min-w-0 space-y-1.5",
    control: (wiring) =>
      h.div.class("flex min-w-0 items-stretch").children(
        h.input
          .class(`${INPUT} min-w-0 ${options.suffix === null ? "" : "rounded-r-none"}`)
          .attrs({
            ...wiring,
            name: "fileName",
            type: "text",
            autocomplete: "off",
            spellcheck: "false",
            autocapitalize: "none",
            maxlength: "255",
            placeholder: "Chosen by the server",
          })
          .value(name.value)
          .on("input", ({ value }) => name.onInput(value))
          .on("blur", name.onBlur),
        options.suffix === null
          ? null
          : h.span
              .class(
                "inline-flex shrink-0 items-center rounded-r-lg border border-l-0 border-slate-500 bg-slate-100 px-3 font-mono text-sm text-slate-600 dark:border-slate-400 dark:bg-slate-900 dark:text-slate-300",
              )
              .attr("data-extension", "")
              .children(`.${options.suffix}`),
      ),
  });
};

/**
 * The category, a list as there may be many. The suggestion follows the name
 * and the choices above until one is picked.
 */
const categoryField = <M>(h: Html.H<M>, category: TakeCategory<M> | null) => {
  if (category === null) return null;
  const chosen = category.categories.find(({ id }) => id === category.chosen);
  return field(h, {
    name: "category",
    label: "Category",
    className: "min-w-0 space-y-1.5",
    control: (wiring) =>
      h.div.class("flex min-w-0 items-center gap-2.5").children(
        chosen === undefined ? null : lookTile(h, chosen, "size-10 rounded-lg"),
        h.select
          .class(`${INPUT} min-w-0 flex-1 pr-8`)
          .attrs({ ...wiring, name: "category" })
          .value(category.chosen)
          .on("change", ({ value }) => category.onChoose(value))
          .children(
            category.categories.map(({ id, name }) =>
              h.option.key(id).attr("value", id).children(name),
            ),
          ),
      ),
  });
};

/** A category's picture on its tint. Decorative: its name is beside it. */
const lookTile = <M>(h: Html.H<M>, { icon: picture }: Pick<Category, "icon">, size: string) =>
  h.span
    .class(
      `grid shrink-0 place-items-center ring-1 ring-inset ${size} ${CATEGORY_LOOK[picture].tint}`,
    )
    .children(icon(h, CATEGORY_LOOK[picture].icon));

/** The form for a page with media. */
const videoDetails = <M>(
  h: Html.H<M>,
  options: TakeFormOptions<M>,
  space: View.Input<M, never>,
) => {
  const { resolved, url, media, fileName, disabled } = options;
  return h.div.class("grid gap-5 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @2xl:gap-6").children(
    pageSummary(h, resolved, url, space),
    h.fieldset
      .class("min-w-0 space-y-4 disabled:opacity-60")
      .attr("disabled", disabled ? "" : undefined)
      .children(
        resolved.hasAudio ? kindChoice(h, media.kind, options.onKind) : null,
        media.kind === "video" ? qualityChoice(h, options) : audioLine(h, resolved),
        nameField(h, fileName, {
          suffix: savedExtension(media, resolved),
          hint: null,
        }),
        h.div
          .class("grid items-start gap-5 @lg:grid-cols-2")
          .children(
            categoryField(h, options.category),
            media.kind === "video" && resolved.subtitles.length > 0
              ? subtitleChoice(h, options)
              : null,
          ),
      ),
  );
};

/** A content type that is a web page rather than a file. */
export const WEB_PAGE = /^(?:text\/html|application\/xhtml\+xml)$/i;

/** The file's name, size, type, host and whether it resumes. */
const fileSummary = <M>(
  h: Html.H<M>,
  { resolved, url, fileName }: Pick<TakeFormOptions<M>, "resolved" | "url" | "fileName">,
) => {
  const file = resolved.file;
  const name = fileName.value.trim() || resolved.suggestedName || hostOf(url);
  return h.div
    .class(
      "flex min-w-0 items-center gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-900/60",
    )
    .attr("data-file", "")
    .children(
      h.div
        .class(
          "grid size-12 shrink-0 place-items-center rounded-lg border border-slate-300 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300",
        )
        .children(icon(h, "file", { size: "size-6" })),
      h.div
        .class("min-w-0 flex-1 space-y-1.5")
        .children(
          h.h2.class("truncate text-base font-semibold").attr("title", name).children(name),
          h.div
            .class("flex flex-wrap gap-1.5")
            .children(
              file?.resumable === true
                ? chip(h, "Resumable", "good")
                : file?.resumable === false
                  ? chip(h, "Can't resume: starts over if stopped", "warn")
                  : chip(h, "Resuming unknown"),
              chip(h, file?.contentType ?? "Type unknown"),
              chip(h, file?.host ?? hostOf(url)),
            ),
        ),
      h.p
        .class("shrink-0 text-right text-lg font-semibold tabular-nums")
        .attr("data-size", "")
        .children(
          file?.sizeBytes === null || file?.sizeBytes === undefined
            ? h.span.class(`text-sm font-normal ${HINT}`).children("Size unknown")
            : shortSize(file.sizeBytes),
        ),
    );
};

/** The form for a file. */
const fileDetails = <M>(h: Html.H<M>, options: TakeFormOptions<M>) =>
  h.div.class("space-y-5").children(
    fileSummary(h, options),
    WEB_PAGE.test(options.resolved.file?.contentType ?? "")
      ? Notice(h, "warning").children(
          "This is a web page, and Hoard found no video or sound on it. Downloading saves the page itself.",
        )
      : null,
    h.fieldset
      .class("min-w-0 space-y-5 disabled:opacity-60")
      .attr("disabled", options.disabled ? "" : undefined)
      .children(
        nameField(h, options.fileName, { suffix: null, hint: "Left empty, the server names it." }),
        categoryField(h, options.category),
      ),
  );

/**
 * What the download needs and what the server's disk has left: a quiet line,
 * or a warning in its place when it would not fit. Only a warning: room may
 * be made before it starts. Nothing while the room is not known.
 */
const spaceNote = <M>(
  h: Html.H<M>,
  { resolved, media, freeBytes }: Pick<TakeFormOptions<M>, "resolved" | "media" | "freeBytes">,
) => {
  if (freeBytes === null) return { line: null, warning: null };
  const needed = expectedBytes(media, resolved);
  const free = shortSize(freeBytes);
  if (needed !== null && needed > freeBytes) {
    return {
      line: null,
      warning: Notice(h, "warning", { className: "mt-5" })
        .attr("data-space", "low")
        .children(
          `Not enough space: this needs about ${shortSize(needed)}, and the server has ${free} free.`,
        ),
    };
  }
  const need = needed === null ? "Size unknown" : `Needs about ${shortSize(needed)}`;
  return {
    line: h.p.class(HINT).attr("data-space", "ok").children(`${need} · ${free} free on the server`),
    warning: null,
  };
};

/** What to take from what was looked up: a page's choices, or a file's facts. */
export const takeForm = <M>(h: Html.H<M>, options: TakeFormOptions<M>) => {
  const { line, warning } = spaceNote(h, options);
  // The line is not announced: it would be read out again at every other quality.
  return h.div.children(
    options.resolved.engine === "aria2"
      ? h.div.class("space-y-5").children(fileDetails(h, options), line)
      : videoDetails(h, options, line),
    // Always there, so screen readers hear it when another quality no longer fits.
    liveRegion(h, "status").children(warning),
  );
};
