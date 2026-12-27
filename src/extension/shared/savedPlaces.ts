/** Changes the places of the button on videos, from the service worker and the settings alike. */
import type { SitePlace } from "./buttonPlace.ts";
import { PLACES_KEY } from "./keys.ts";

type Places = ReadonlyArray<SitePlace>;

/**
 * Replaces the saved places with what `change` makes of them, or keeps them
 * for `null`. One change at a time across the whole extension, so that none
 * undoes another.
 *
 * @returns Whether they were replaced.
 */
export const changePlaces = (
  change: (places: Places) => Places | null | Promise<Places | null>,
): Promise<boolean> =>
  navigator.locks.request(PLACES_KEY, async () => {
    const { [PLACES_KEY]: places = [] } = await chrome.storage.local.get<{
      readonly [PLACES_KEY]?: Places;
    }>(PLACES_KEY);
    const next = await change(places);
    if (next === null) return false;
    await chrome.storage.local.set({ [PLACES_KEY]: next });
    return true;
  });
