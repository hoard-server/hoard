/** What the keyboard does in the downloads list. */
import type { Html } from "effect/ui/html";

import { DownloadsMessage } from "./components/model.ts";

/** The list's keys, as `aria-keyshortcuts` names them. */
export const LIST_SHORTCUTS =
  "ArrowUp ArrowDown Home End Shift+ArrowUp Shift+ArrowDown Control+A Meta+A Enter Space Delete Escape";

/**
 * The message of a key pressed in the list, or `undefined` for one it leaves
 * to the browser.
 */
export const listKey =
  (selected: number) =>
  ({ key, shift, ctrl, meta, alt, composing }: Html.KeyPayload): DownloadsMessage | undefined => {
    if (alt || composing) return undefined;
    if (ctrl || meta) {
      return key.toLowerCase() === "a" && !shift ? DownloadsMessage.PressedSelectAll() : undefined;
    }
    switch (key) {
      case "ArrowDown":
        return DownloadsMessage.MovedCursor({ to: "next", extend: shift });
      case "ArrowUp":
        return DownloadsMessage.MovedCursor({ to: "previous", extend: shift });
      case "Home":
        return DownloadsMessage.MovedCursor({ to: "first", extend: shift });
      case "End":
        return DownloadsMessage.MovedCursor({ to: "last", extend: shift });
    }
    if (selected === 0 || shift) return undefined;
    switch (key) {
      case "Enter":
        return DownloadsMessage.PressedDetails();
      case " ":
        return DownloadsMessage.PressedRun();
      // A Mac's delete key is Backspace.
      case "Delete":
      case "Backspace":
        return DownloadsMessage.PressedRemove();
      case "Escape":
        return DownloadsMessage.ClearedSelection();
    }
    return undefined;
  };

/** The same on a row's tick box, which keeps Space to tick and Enter for nothing. */
export const tickKey = (pressed: Html.KeyPayload): DownloadsMessage | undefined =>
  pressed.key === " " || pressed.key === "Enter" ? undefined : listKey(1)(pressed);
