import { OidcProblem } from "../../domain/Oidc.ts";
import { Schema } from "effect";

const TEXT: Readonly<Record<OidcProblem, string>> = {
  cancelled: "The sign-in at the provider was cancelled.",
  expired: "That took too long, or began in another browser. Try again.",
  "not-linked":
    "No admin here has linked that account. Sign in with your password, then link it on your profile.",
  taken: "Another admin has linked that account. Use a different one at the provider.",
  off: "Signing in with OIDC was turned off or changed meanwhile.",
  failed:
    "The provider's answer was not accepted. The server's log says why; often the client secret or the redirect address is wrong.",
};

const isProblem = Schema.is(OidcProblem);

/** What went wrong at the provider, in plain words, from the code in the address. */
export const oidcProblemText = (code: string): string => TEXT[isProblem(code) ? code : "failed"];
