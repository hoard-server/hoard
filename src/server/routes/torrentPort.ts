import { PeerPort } from "../ports/PeerPort.ts";
import type { Access } from "./access.ts";

/**
 * The port of torrents, under `/api`, for the admin session only.
 *
 * - `GET /api/torrents/port`: the port and whether Hoard can use it, as `TorrentPort`
 * - `POST /api/torrents/port/check`: whether it is reached from the internet, as
 *   `PortCheck`. A site outside is asked to connect, which may take some seconds;
 *   502 `PortCheckFailed` with the reason when that says nothing
 */
export const torrentPortRoutes = (access: Access) =>
  access
    .guarded("admin")
    .get("/torrents/port", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        PeerPort.use((port) => port.state),
      );
      return result.ok ? result.value : status(result.code, result.body);
    })
    .post("/torrents/port/check", async ({ request, set, status }) => {
      const result = await access.authorize({ request, set }, "admin", () =>
        PeerPort.use((port) => port.check),
      );
      return result.ok ? result.value : status(result.code, result.body);
    });
