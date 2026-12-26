import { Schema } from "effect";

/** The room on the disk the downloads are kept on: the answer of `GET /api/disk`. */
export const DiskSpace = Schema.Struct({
  /** Bytes a download can still take; `null` when the server cannot tell. */
  freeBytes: Schema.NullOr(Schema.Finite),
  totalBytes: Schema.NullOr(Schema.Finite),
});

/** Decoded form of {@link DiskSpace}. */
export type DiskSpace = typeof DiskSpace.Type;
