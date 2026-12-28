import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { isVideoPage } from "../../../domain/captureMatch.ts";
import { ActiveTab, RulesStore } from "../../shared/Browser.ts";
import { pageTitle, siteName } from "../../shared/url.ts";

/** A page that is a video of its own. `url` is the page as it was when shown. */
export const VideoPage = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
  site: Schema.String,
});

/** Decoded form of {@link VideoPage}. */
export type VideoPage = typeof VideoPage.Type;

/**
 * The page the popup is over, when it is a video on one of the sites the
 * server looks up by page; `null` for any other. Told from its address: its
 * qualities are looked up only once it is picked.
 */
export class GetVideoPage extends Query.Service<GetVideoPage>()("extension/GetVideoPage", {
  args: {},
  success: Schema.NullOr(VideoPage),
  staleTime: "0 seconds",
}) {
  /** Reads {@link ActiveTab} and the rules. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const tab = yield* ActiveTab;
      const rules = yield* RulesStore;
      return () =>
        Effect.gen(function* () {
          const page = yield* tab.page;
          if (page === null) return null;
          const { pageSites } = yield* rules.load;
          if (!isVideoPage(pageSites, page.url)) return null;
          const site = siteName(page.url);
          return { url: page.url, title: pageTitle(page.title, page.url) || site, site };
        }).pipe(Effect.orElseSucceed(() => null));
    }),
  );
}
