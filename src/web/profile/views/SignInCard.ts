/** How the admin signs in: the password, and the account at the OIDC provider. */
import type { Profile } from "../../../domain/Profile.ts";
import { button } from "../../../ui/IconButton.ts";
import { liveRegion, Notice } from "../../../ui/Notice.ts";
import { CARD, FOCUS, HINT } from "../../../ui/tokens.ts";
import { AppRoute } from "../../routes.ts";
import { formatDateTime } from "../../shared/format.ts";
import { SettingsNotice } from "../../settings/components/model.ts";
import { PasswordChange } from "../components/PasswordChange.ts";
import { type H, ProfileMessage, type ProfileModel } from "../components/model.ts";

const row = "flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4";

/** What the row of the provider says. */
const linkText = ({ link, oidc, passwords }: Profile): string => {
  if (link === null) {
    return oidc === null
      ? "Off on this server."
      : "Not linked. Link your account there to sign in with it.";
  }
  if (!link.current)
    return `Linked as ${link.label}, before the provider's settings changed. Link it again.`;
  const linked = `Linked as ${link.label}, ${formatDateTime(link.linkedAt)}.`;
  if (oidc === null) return `${linked} OIDC is off on this server now.`;
  return passwords ? linked : `${linked} This is how you sign in.`;
};

/** The card. */
export const signInCard = (h: H, profile: Profile, model: ProfileModel) => {
  const { link, oidc, passwords } = profile;
  return h.section
    .key("sign-in")
    .class(`${CARD} px-5 pt-5 pb-1`)
    .attr("aria-labelledby", h.id("sign-in"))
    .children(
      h.h2.class("text-base font-semibold").attr("id", h.id("sign-in")).children("Signing in"),
      h.div.class("mt-1 divide-y divide-slate-200 dark:divide-slate-800").children(
        h.div.class(row).children(
          h.div
            .class("min-w-0 flex-1 basis-48")
            .children(
              h.h3.class("text-sm font-medium").children("Password"),
              h.p
                .class(`mt-0.5 ${HINT}`)
                .children(
                  `Set ${formatDateTime(profile.passwordSetAt)}.${
                    passwords
                      ? ""
                      : " Signing in with it is off, but it still confirms changes here."
                  }`,
                ),
            ),
          PasswordChange(h, {
            key: "password",
            props: { username: profile.username },
            onEmit: {
              Changed: () => ProfileMessage.ChangedPassword(),
              LostSession: () => ProfileMessage.LostSession(),
            },
          }),
        ),
        h.div.class(row).children(
          h.div
            .class("min-w-0 flex-1 basis-48")
            .children(
              h.h3.class("text-sm font-medium").children("OIDC"),
              h.p
                .class(`mt-0.5 ${HINT} wrap-anywhere`)
                .children(
                  linkText(profile),
                  " ",
                  oidc === null
                    ? h.a
                        .class(
                          `font-medium text-emerald-700 underline dark:text-emerald-400 ${FOCUS}`,
                        )
                        .attr("href", AppRoute.Authentication.href())
                        .children("Authentication settings")
                    : null,
                ),
            ),
          h.div.class("flex flex-wrap gap-2").children(
            oidc !== null && link?.current !== true
              ? button(h, {
                  kind: "icon-text",
                  tone: "primary",
                  label: "Link account",
                  icon: "link",
                  attrs: { "aria-haspopup": "dialog" },
                  onClick: ProfileMessage.ClickedLink(),
                })
              : null,
            // The only way in can't be taken away here.
            link !== null && passwords
              ? button(h, {
                  kind: "icon-text",
                  label: "Unlink",
                  icon: "close",
                  attrs: { "aria-haspopup": "dialog" },
                  onClick: ProfileMessage.ClickedUnlink(),
                })
              : null,
          ),
        ),
      ),
      liveRegion(h, "status")
        .class("pb-4 empty:hidden")
        .children(
          SettingsNotice.match(model.linkNotice, {
            Idle: () => null,
            Done: ({ text }) => Notice(h, "success").children(text),
            Refused: ({ reason }) => Notice(h, "danger").children(reason),
          }),
        ),
    );
};
