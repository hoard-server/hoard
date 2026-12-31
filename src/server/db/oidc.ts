import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { Effect } from "effect";

import { OIDC_BUTTON_TEXT } from "../../domain/Oidc.ts";
import type { OidcStore, StoredOidc } from "../ports/OidcStore.ts";
import { oidc } from "./schema.ts";

/** The table's only row. */
const ROW_ID = 1;

/** What a server without settings has. */
const BLANK: StoredOidc = {
  enabled: false,
  issuer: "",
  clientId: "",
  clientSecret: null,
  buttonText: OIDC_BUTTON_TEXT,
  only: false,
  worked: false,
};

/** {@link OidcStore} on SQLite: one row. */
export const makeOidcStore = (db: BunSQLiteDatabase): OidcStore["Service"] => ({
  get: Effect.sync(() => db.select().from(oidc).where(eq(oidc.id, ROW_ID)).get() ?? BLANK),
  set: (change) =>
    Effect.sync(() => {
      if (Object.keys(change).length === 0) return;
      db.insert(oidc)
        .values({ id: ROW_ID, ...BLANK, ...change })
        .onConflictDoUpdate({ target: oidc.id, set: change })
        .run();
    }),
});
