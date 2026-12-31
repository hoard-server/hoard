# Hoard

A download manager you host yourself. Add downloads from its dashboard or straight from Chrome, and
your server fetches them: files, videos, streams and torrents.

<table>
  <tr>
    <td width="50%"><img src="showcases/downloads.webp" alt="The dashboard: running, waiting, paused and finished downloads in one list"><br><sub>All downloads in one list</sub></td>
    <td width="50%"><img src="showcases/add-video.webp" alt="Add URL showing a video's title, picture and the qualities to choose from"><br><sub>A video, with its qualities and subtitles</sub></td>
  </tr>
  <tr>
    <td><img src="showcases/add-torrent.webp" alt="Add URL showing the files of a torrent, each with a box to tick"><br><sub>A torrent, with the files to take</sub></td>
    <td><img src="showcases/peers.webp" alt="The Peers tab: a picture of the peers around Hoard, and a list of them"><br><sub>Who a torrent comes from</sub></td>
  </tr>
  <tr>
    <td><img src="showcases/speed.webp" alt="The Speed tab: a graph of the download and upload speed over time"><br><sub>Speed over time</sub></td>
    <td><img src="showcases/categories.webp" alt="The Categories settings: each category with its file types and folder"><br><sub>Categories and their folders</sub></td>
  </tr>
  <tr>
    <td><img src="showcases/extension.webp" alt="The extension's window offering the qualities of the video on a page"><br><sub>The Chrome extension's window</sub></td>
    <td><img src="showcases/extension-progress.webp" alt="The extension's window while a file downloads, with the parts that have arrived"><br><sub>The same window while it downloads</sub></td>
  </tr>
</table>

## What it does

- **Files** over up to 16 connections at once, with pause, resume and a queue you can reorder.
- **Videos and music** from YouTube and the other sites yt-dlp knows, in the quality you pick, with subtitles.
- **Streams** (HLS and DASH) that the extension finds on the page you are watching.
- **Torrents** from a magnet link or a `.torrent` file, with a choice of files.
- **Chrome extension**: right-click a link, use the button on a video, or let Hoard take over Chrome's downloads.
- **Categories** that sort finished files into folders.
- **Plugins** for sites whose player yt-dlp does not know.
- **Limits** for speed and for how many downloads run at once.
- **Your own login**: a username and password, or your OpenID Connect provider ([how](deploy/README.md#login-with-oidc)).

## Install

Run the Docker image [`deckyfx/hoard`](https://hub.docker.com/r/deckyfx/hoard) as
[deploy/README.md](deploy/README.md) says. On the first start its log shows a setup key: open
`/setup`, paste the key and choose a username and a password.

> The first release is not out yet. Until then, build both from this repository:
> `cd deploy && docker compose build && docker compose up -d` for the server, and
> `bun install && bun run build:extension` for the extension, in `dist/extension`.

For the extension, download `hoard-extension-<version>.zip` from the
[releases](https://github.com/hoard-server/hoard/releases) and unpack it. In `chrome://extensions`,
turn on **Developer mode**, choose **Load unpacked** and pick the folder. Then enter the server's
address and an API key, made on the dashboard, in the extension's settings.

Hoard has no TLS of its own. Beyond your own machine, put it behind an HTTPS proxy.
[deploy/README.md](deploy/README.md) covers that too, with backups of the secret, forgotten
passwords, private addresses and upgrades.

## Torrents

Paste a magnet link into **Add URL**, or drop a `.torrent` file on it. A torrent stops when its files
are complete; to go on uploading until a ratio is reached, see **Settings → Torrents**. Opening port
52413 to the internet lets more peers reach Hoard
([how](deploy/README.md#torrents)).

> **Peers see your internet address.** Hoard has no VPN of its own.
>
> **Peers are not checked against your home network.** Hoard refuses to download from private
> addresses, but it contacts peers and UDP trackers directly, so a torrent can make it try to
> connect to an address in your own network.

## Plugins

**Settings → Plugin market** installs the plugins picked by Hoard's makers, or one from any GitHub
repository. To write your own, see [market/README.md](market/README.md).

> A plugin runs on your server with Hoard's own rights, and gets the cookies sent for its sites.
> It is not sandboxed. Install only what you trust.

## API

Every API key may add and control downloads. Only `url` is required:

```sh
curl -X POST http://127.0.0.1:3000/api/jobs \
  -H "Authorization: Bearer hk_..." -H "Content-Type: application/json" \
  -d '{"url":"https://example.org/file.iso"}'
```

Add `"engine":"ytdlp"` for a video page, or `"engine":"auto"` to let Hoard decide.
`"media":{"kind":"video","maxHeight":720}` sets the quality, and `{"kind":"audio","maxHeight":null}`
takes the sound only.

| Request                       | What it does                                                                |
| ----------------------------- | --------------------------------------------------------------------------- |
| `GET /api/health`             | Says that Hoard runs, without a key                                         |
| `POST /api/jobs/resolve`      | Looks a `url` up without downloading it                                     |
| `POST /api/jobs/:id/move`     | Moves a waiting download: `{"before":"<id>"}`, or `null` for the end        |
| `POST /api/jobs/:id/category` | Changes the category: `{"category":"music"}`                                |
| `DELETE /api/jobs/:id`        | Removes a download; a finished file stays unless you add `?deleteFile=true` |

## Development

Needs Bun 1.5.0 or newer.

```sh
bun install
src/scripts/fetch-tools.sh   # aria2, yt-dlp, ffmpeg and QuickJS into .tools/
bun run dev                  # http://127.0.0.1:3000; the setup key is in the log
bun check && bun lint && bun fmt
bun run test
bun run build                # dist/hoard
bun run e2e --build          # the built server and extension in a real Chromium
bun run mock                 # a site with every kind of download, http://127.0.0.1:5070
```

- The end-to-end test needs a Chromium: `bunx playwright-core install chromium`.
- Hoard refuses private addresses. To download from the mock site, start Hoard with
  `ALLOWED_HOSTS=127.0.0.1,localhost`.
- To release, set `version` in `package.json`, merge it to main and push the tag `v<version>`. GitHub
  runs the checks, then publishes the Docker image and the extension.

## License

[MIT](LICENSE.txt). The programs Hoard runs (aria2, yt-dlp, ffmpeg, QuickJS-NG and Deno) keep their
own licenses.
