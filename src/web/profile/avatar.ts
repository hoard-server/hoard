/** An admin's picture, or the plain glyph while there is none. */
import type { Html } from "effect/ui/html";

import { icon } from "../../ui/icons.ts";

/** Where a picture is; its tag changes with it, so the browser may keep each one. */
export const avatarUrl = (tag: string): string => `/api/profile/avatar?v=${tag}`;

/** The picture as a large circle. It says nothing the name beside it does not. */
export const avatarImage = <M>(h: Html.H<M>, tag: string | null) =>
  tag === null
    ? h.span
        .key("none")
        .class(
          "grid size-20 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400",
        )
        .children(icon(h, "account", { size: "size-10" }))
    : h.img
        .key(tag)
        .class("size-20 shrink-0 rounded-full object-cover")
        .attrs({ src: avatarUrl(tag), alt: "", width: "80", height: "80" });
