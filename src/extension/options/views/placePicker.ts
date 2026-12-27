/** The picker of the button's usual place: a small video with a choice at each edge and corner. */
import type { Html } from "effect/ui/html";

import { icon } from "../../../ui/icons.ts";
import { BUTTON_PLACES, type ButtonPlace } from "../../shared/buttonPlace.ts";

/** What each place is called. */
const PLACE_NAMES: Readonly<Record<ButtonPlace, string>> = {
  "top-left": "Top left",
  top: "Top",
  "top-right": "Top right",
  left: "Left",
  right: "Right",
  "bottom-left": "Bottom left",
  bottom: "Bottom",
  "bottom-right": "Bottom right",
};

/** What {@link placePicker} draws. */
export interface PlacePickerOptions<M> {
  readonly id: string;
  readonly chosen: ButtonPlace;
  readonly disabled: boolean;
  /** The id of the text that explains it. */
  readonly describedBy: string;
  readonly onChoose: (place: ButtonPlace) => M;
}

/** A group of radios, so the arrow keys go from place to place. */
export const placePicker = <M>(h: Html.H<M>, options: PlacePickerOptions<M>) =>
  h.div
    .class(
      "grid h-24 w-40 grid-cols-3 grid-rows-3 rounded-lg border border-slate-500 bg-slate-100 p-1 dark:border-slate-400 dark:bg-slate-950",
    )
    .attrs({
      role: "radiogroup",
      "aria-label": "Usual place of the button",
      "aria-describedby": options.describedBy,
    })
    .children(
      BUTTON_PLACES.flatMap((place, at) => {
        const cell = h.span
          .key(place)
          .class("relative grid place-items-center")
          .children(
            // Over its mark and see-through, so the whole cell can be pressed.
            h.input
              .class(
                "peer absolute inset-0 z-1 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed",
              )
              .attrs({
                type: "radio",
                name: options.id,
                value: place,
                "aria-label": PLACE_NAMES[place],
                title: PLACE_NAMES[place],
              })
              .disabled(options.disabled)
              .checked(place === options.chosen)
              .on("change", () => options.onChoose(place)),
            h.span
              .class(
                "h-2.5 w-6 rounded-full border border-slate-500 outline-offset-2 outline-emerald-600 peer-checked:border-emerald-600 peer-checked:bg-emerald-600 peer-disabled:opacity-50 peer-focus-visible:outline-2 dark:border-slate-400 dark:outline-emerald-400 dark:peer-checked:border-emerald-400 dark:peer-checked:bg-emerald-400 forced-colors:peer-checked:bg-[Highlight]",
              )
              .attr("aria-hidden", "true"),
          );
        // The video itself, in the middle.
        return at === 4
          ? [
              h.span
                .key("video")
                .class("grid place-items-center text-slate-500 dark:text-slate-400")
                .children(icon(h, "fileVideo", { size: "size-4" })),
              cell,
            ]
          : [cell];
      }),
    );
