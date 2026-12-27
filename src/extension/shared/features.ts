/** The automatic features and the capture rules, as queries for the popup and the settings. */
import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { CaptureRules } from "../../domain/Capture.ts";
import { BrowserError, FeatureStore, PlaceStore, RulesStore } from "./Browser.ts";
import { Features } from "./Settings.ts";

/** Which automatic features are on. It fails when Chrome can't say, so nobody saves over them. */
export class GetFeatures extends Query.Service<GetFeatures>()("extension/GetFeatures", {
  args: {},
  success: Features,
  error: BrowserError,
  staleTime: "0 seconds",
}) {
  /** Reads {@link FeatureStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* FeatureStore;
      return () => store.load;
    }),
  );
}

/** The capture rules this browser applies. */
export class GetRules extends Query.Service<GetRules>()("extension/GetRules", {
  args: {},
  success: CaptureRules,
  error: BrowserError,
  staleTime: "0 seconds",
}) {
  /** Reads {@link RulesStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* RulesStore;
      return () => store.load;
    }),
  );
}

/** The sites where the button on videos was moved, by name, and whether each is used. */
export class GetPlaces extends Query.Service<GetPlaces>()("extension/GetPlaces", {
  args: {},
  success: Schema.Array(Schema.Struct({ site: Schema.String, on: Schema.Boolean })),
  error: BrowserError,
  staleTime: "0 seconds",
}) {
  /** Reads {@link PlaceStore}. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* PlaceStore;
      return () =>
        store.load.pipe(
          Effect.map((places) =>
            places
              .map(({ site, on }) => ({ site, on }))
              .toSorted((one, other) => one.site.localeCompare(other.site)),
          ),
        );
    }),
  );
}
