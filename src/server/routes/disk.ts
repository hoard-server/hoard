import { Jobs } from "../ports/Jobs.ts";
import type { Access } from "./access.ts";

/**
 * `GET /api/disk`: the room on the disk the downloads are kept on, for any
 * caller: the dashboard shows it, and the extension warns of a file too large.
 */
export const diskRoute = (access: Access) =>
  access.guarded().get("/disk", async ({ request, set, status }) => {
    const result = await access.authorize({ request, set }, "caller", () =>
      Jobs.use((jobs) => jobs.diskSpace),
    );
    return result.ok ? result.value : status(result.code, result.body);
  });
