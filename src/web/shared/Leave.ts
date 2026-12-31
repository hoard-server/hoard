import { Context, Effect, Layer } from "effect";

/**
 * Leaves the dashboard for another site, such as a provider's sign-in page. Its own service, so
 * tests need no browser.
 */
export class Leave extends Context.Service<Leave, { to(url: string): Effect.Effect<void> }>()(
  "hoard/web/Leave",
) {
  /** The browser's own navigation, which Back returns from. */
  static readonly layerBrowser = Layer.succeed(Leave, {
    to: (url) => Effect.sync(() => window.location.assign(url)),
  });
}
