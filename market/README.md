# Writing a plugin

Some sites hide the video behind a player of their own, which yt-dlp does not know. A plugin is a
small program that finds the video there. [`plugins.json`](plugins.json) lists the ones shown in
Hoard's Plugin market; **Custom install** takes the address of any GitHub repository.

> A plugin runs on the server with Hoard's own rights, and gets the cookies sent for its sites.
> It is not sandboxed.

A plugin is a GitHub release with two files, tagged `v` and its version. `package.json` says what it
is for:

```json
{
  "version": "1.0.0",
  "main": "plugin.js",
  "description": "Finds the video of the example player",
  "hoard": {
    "api": 1,
    "id": "example-player",
    "name": "Example player",
    "match": ["player.example", "*.player.example"]
  }
}
```

`plugin.js` is one bundled file that Hoard runs with Bun, once per question. It reads one line of
JSON-RPC on its standard input and prints one line back:

| Method    | `params`                                                         | `result`                                                                                                                                                                                         |
| --------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `info`    | none                                                             | the `hoard` section and the `version`, the same as in `package.json`                                                                                                                             |
| `resolve` | `url`, `referer`, `userAgent`, `cookies` (each `name` + `value`) | `url`, `kind` (`file`, `hls` or `dash`), and optional `headers`, `title` + `id` (what tells this media from others, the same each time; a stopped download goes on only with the media it began) |

- A failure is an `error` with a `message`, which is shown on the download.
- It has 30 seconds to answer, and is asked again before each attempt, as such addresses expire.
- Its requests go through Hoard's proxy, which refuses addresses in your own network. A plugin that
  goes around the proxy is not stopped.
- To try one without a release, copy a folder with the two files into `PLUGINS_DIR` (`plugins` on the
  data volume unless set) and restart Hoard.
