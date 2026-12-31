import { Context, Effect, Layer, Schema } from "effect";
import { Base64 } from "effect/encoding";

import { PROFILE } from "../../../domain/Profile.ts";

/** The browser can't read the file as a picture. */
export class NotAPicture extends Schema.TaggedError<NotAPicture>()("NotAPicture", {}) {}

/** Makes a small square of any picture. Its own service, so tests need no browser. */
export class Pictures extends Context.Service<
  Pictures,
  {
    /** The middle of the picture as a square, at most as large as the server takes, in Base64. */
    square(file: File): Effect.Effect<string, NotAPicture>;
  }
>()("hoard/web/Pictures") {
  /** Over the browser's own decoder and a canvas, which also drops what a photo says of its place. */
  static readonly layerBrowser = Layer.succeed(Pictures, {
    square: (file) =>
      Effect.tryPromise({
        try: async () => {
          const picture = await createImageBitmap(file);
          const side = Math.min(picture.width, picture.height);
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = PROFILE.avatarPixels;
          const context = canvas.getContext("2d");
          if (context === null) throw new Error("No canvas");
          context.imageSmoothingQuality = "high";
          context.drawImage(
            picture,
            (picture.width - side) / 2,
            (picture.height - side) / 2,
            side,
            side,
            0,
            0,
            canvas.width,
            canvas.height,
          );
          picture.close();
          // A browser that can't write WebP makes a PNG of it, which the server takes too.
          const blob = await new Promise<Blob | null>((done) =>
            canvas.toBlob(done, "image/webp", 0.9),
          );
          if (blob === null) throw new Error("No picture");
          return Base64.encode(new Uint8Array(await blob.arrayBuffer()));
        },
        catch: () => new NotAPicture(),
      }),
  });
}
