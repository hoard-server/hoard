/** The menu a right click, or the menu key, opens in the downloads list. */
import type { Job } from "../../../domain/Job.ts";
import { pointerMenu } from "../../shared/Menu.ts";
import { jobName } from "../../shared/parts.ts";
import type { DownloadsRoute } from "../../routes.ts";
import {
  BAR_MENUS,
  DownloadsMessage,
  type H,
  layoutOf,
  type Model,
  pointerMenuId,
} from "../components/model.ts";
import { plural } from "../list.ts";
import { type BulkFacts, selectedItems } from "./BulkActions.ts";
import { rowItems } from "./Row.ts";
import { queuePlace, waitingIds } from "./Table.ts";

/**
 * Whether the menu the Model holds open is there to see: one goes with its job
 * or the last selected row, and the browser does not say so.
 */
export const menuShown = (model: Model, { shown, ticked }: BulkFacts): boolean => {
  const open = model.menuFor;
  if (open === null) return false;
  return open === BAR_MENUS.selected || open === pointerMenuId(model.pointerMenu.count)
    ? ticked.length > 0
    : open === BAR_MENUS.more || shown.some(({ id }) => id === open);
};

/** The right-click menu of the selected rows: one row's own menu, or the actions on several. */
export const listMenu = (
  h: H,
  model: Model,
  all: ReadonlyArray<Job>,
  route: DownloadsRoute,
  { ticked, pending }: BulkFacts,
) => {
  const { x, y, count } = model.pointerMenu;
  const id = pointerMenuId(count);
  const [first] = ticked;
  if (model.menuFor !== id || first === undefined) return null;
  const several = ticked.length > 1;
  const heading = several ? plural(ticked.length, "selected download") : jobName(first);
  return pointerMenu(h, {
    id,
    x,
    y,
    onToggle: (open) => DownloadsMessage.ToggledMenu({ id, open }),
    label: `Actions for ${heading}`,
    heading,
    items: several
      ? selectedItems(ticked, pending)
      : rowItems(first, queuePlace(first, waitingIds(all), route, layoutOf(model).group)),
  });
};
