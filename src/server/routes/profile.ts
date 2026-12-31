import { Effect } from "effect";
import { t } from "elysia";

import { PASSWORD } from "../../domain/Auth.ts";
import {
  displayNameProblem,
  emailProblem,
  NoAvatar,
  PROFILE,
  type Profile,
  ProfileRefused,
} from "../../domain/Profile.ts";
import type { PasswordConfirm } from "../auth/confirm.ts";
import { Admins } from "../ports/Admins.ts";
import { Oidc } from "../ports/Oidc.ts";
import { type Access, sessionCaller } from "./access.ts";

const profileBody = t.Object({
  displayName: t.String({ maxLength: 1000 }),
  email: t.String({ maxLength: 1000 }),
});

const passwordBody = t.Object({
  // Characters here; the storage refuses more than the byte limit.
  current: t.String({ minLength: 1, maxLength: PASSWORD.maxBytes }),
  next: t.String({ minLength: 1, maxLength: PASSWORD.maxBytes }),
});

/** Base64 in JSON, as `.torrent` files are sent. */
const avatarBody = t.Object({ picture: t.String({ maxLength: PROFILE.avatarBytes * 2 }) });

/** The kinds of picture taken, by how their bytes begin. SVG is not: it can hold scripts. */
const pictureType = (bytes: Uint8Array): string | null => {
  const text = (from: number, to: number) =>
    Buffer.from(bytes.subarray(from, to)).toString("latin1");
  if (text(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (text(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  return null;
};

/** The whole profile of an admin. */
const profileOf = (username: string) =>
  Effect.gen(function* () {
    const { link, ...account } = yield* Admins.use((admins) => admins.account(username));
    const { provider, ...ways } = yield* Oidc.use((oidc) => oidc.ways);
    return {
      ...account,
      link: link && {
        issuer: link.issuer,
        label: link.label,
        linkedAt: link.linkedAt,
        current: link.issuer === provider.issuer && link.clientId === provider.clientId,
      },
      oidc: ways.oidc,
      passwords: ways.passwords,
    } satisfies Profile;
  });

/**
 * The signed-in admin's own account, under `/api/profile`; a key gets 401.
 *
 * - `GET`, `PATCH /api/profile`: the name and email
 * - `POST /api/profile/password`: a new password, given the current one; every other
 *   session of the admin ends
 * - `GET`, `PUT`, `DELETE /api/profile/avatar`: the picture
 *
 * @param confirm - Checks the current password.
 */
export const profileRoutes = (access: Access, confirm: PasswordConfirm) =>
  access
    .guarded("admin")
    .get("/profile", async ({ request, set, status }) => {
      const result = await access.admin({ request, set }, ({ username }) => profileOf(username));
      return result.ok ? result.value : status(result.code, result.body);
    })
    .patch(
      "/profile",
      async ({ request, set, body, status }) => {
        const result = await access.admin({ request, set }, ({ username }) =>
          Effect.gen(function* () {
            const reason = displayNameProblem(body.displayName) ?? emailProblem(body.email);
            if (reason !== null) return yield* new ProfileRefused({ reason });
            const admins = yield* Admins;
            yield* admins.setProfile(username, {
              displayName: body.displayName.trim() || null,
              email: body.email.trim() || null,
            });
            return yield* profileOf(username);
          }),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: profileBody },
    )
    .post(
      "/profile/password",
      async ({ request, set, body, status }) => {
        const result = await access.admin({ request, set }, ({ username, sessionId }) =>
          Effect.gen(function* () {
            const admins = yield* Admins;
            const ended = yield* confirm.guarded(
              username,
              admins.changePassword(username, body, sessionId),
            );
            for (const id of ended) access.end(sessionCaller(id));
            return yield* profileOf(username);
          }),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: passwordBody },
    )
    .get("/profile/avatar", async ({ request, set, status }) => {
      const result = await access.admin({ request, set }, ({ username }) =>
        Effect.gen(function* () {
          const avatar = yield* Admins.use((admins) => admins.avatar(username));
          const type = avatar && pictureType(avatar.picture);
          if (!avatar || !type) return yield* new NoAvatar();
          return { picture: new Uint8Array(avatar.picture), tag: avatar.tag, type };
        }),
      );
      if (!result.ok) return status(result.code, result.body);
      return new Response(result.value.picture, {
        headers: {
          "content-type": result.value.type,
          "x-content-type-options": "nosniff",
          // An address with the picture's tag always means that picture; `private`, as it is
          // one person's. A tag of an earlier picture must not keep this one.
          "cache-control":
            new URL(request.url).searchParams.get("v") === result.value.tag
              ? "private, max-age=31536000, immutable"
              : "no-store",
        },
      });
    })
    .put(
      "/profile/avatar",
      async ({ request, set, body, status }) => {
        const result = await access.admin({ request, set }, ({ username }) =>
          Effect.gen(function* () {
            const picture = new Uint8Array(Buffer.from(body.picture, "base64"));
            if (picture.length > PROFILE.avatarBytes) {
              return yield* new ProfileRefused({ reason: "The picture is too large" });
            }
            if (pictureType(picture) === null) {
              return yield* new ProfileRefused({
                reason: "The picture must be a PNG, JPEG or WebP file",
              });
            }
            yield* Admins.use((admins) => admins.setAvatar(username, picture));
            return yield* profileOf(username);
          }),
        );
        return result.ok ? result.value : status(result.code, result.body);
      },
      { body: avatarBody },
    )
    .delete("/profile/avatar", async ({ request, set, status }) => {
      const result = await access.admin({ request, set }, ({ username }) =>
        Admins.use((admins) => admins.setAvatar(username, null)).pipe(
          Effect.andThen(profileOf(username)),
        ),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });
