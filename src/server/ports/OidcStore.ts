import { Context, type Effect } from "effect";

/** The OIDC settings as stored. */
export interface StoredOidc {
  readonly enabled: boolean;
  readonly issuer: string;
  readonly clientId: string;
  /** Encrypted; `null` for a public client. */
  readonly clientSecret: Uint8Array | null;
  readonly buttonText: string;
  readonly only: boolean;
  /** These settings have signed somebody in or linked an account. */
  readonly worked: boolean;
}

/** The OIDC settings in storage. What they come to is up to {@link Oidc}. */
export class OidcStore extends Context.Service<
  OidcStore,
  {
    /** As stored, or a blank that is off. */
    readonly get: Effect.Effect<StoredOidc>;
    /** Stores the parts given; the others stay. */
    set(change: Partial<StoredOidc>): Effect.Effect<void>;
  }
>()("hoard/OidcStore") {}
