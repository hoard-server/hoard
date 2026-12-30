/**
 * What the mock site offers, as data: its first page is made from this, and the
 * end-to-end test downloads every case with an {@link Ending} from a real Hoard
 * and compares. It is what Hoard does today, its weak spots included: change the
 * case together with Hoard.
 */

const KB = 1024;
const MB = 1024 * KB;

/** How a download of a case must end when it is given to Hoard as a plain address. */
export type Ending =
  | {
      readonly state: "done";
      /** The saved file, below the download folder. */
      readonly file: string;
      /** What is in it: this many bytes of `contentOf`, or this text. */
      readonly holds: number | string;
    }
  | { readonly state: "failed"; readonly error: string };

/** One row of the page. */
export interface MockCase {
  /**
   * The address, from the site's root. `{id}` is new each time the page is
   * loaded, so a case that counts requests starts afresh; `{until}` is a
   * minute later than that. {@link MAGNET} is no address: the page puts the link there.
   */
  readonly path: string;
  /** The link's text. */
  readonly name: string;
  /** What the site does. */
  readonly does: string;
  /** What Hoard does with it. */
  readonly expect: string;
  /** Sent by a form's button instead of a link. */
  readonly form?: true;
  readonly ending?: Ending;
}

/** A titled table of the page. */
export interface MockGroup {
  readonly title: string;
  readonly about: string;
  /** Needs the videos that ffmpeg makes. */
  readonly media?: true;
  /** Needs the client that shares the torrent, which is an aria2c. */
  readonly torrent?: true;
  readonly cases: ReadonlyArray<MockCase>;
}

/** Stands for the magnet link, which names the address the page was opened at. */
export const MAGNET = "{magnet}";

/** Sizes the site and its cases share. */
export const SIZES = {
  small: 64 * KB,
  file: 24 * MB,
  short: 6 * MB,
  fast: 100 * MB,
  huge: 4 * KB * MB,
} as const;

/** What the site sends instead of a file that needs a login. */
export const SIGN_IN_PAGE =
  '<!doctype html><html lang="en"><title>Sign in</title>Sign in first.</html>';

/** File names a site may send, by the number in their address. */
export const NAMES: ReadonlyArray<{
  readonly title: string;
  readonly header: string;
  readonly expect: string;
  readonly ending: Ending;
}> = [
  {
    title: "Japanese and an emoji",
    header: `attachment; filename="fallback.bin"; filename*=UTF-8''${encodeURIComponent("日本語 🎬 ファイル.bin")}`,
    expect: "Keeps the name as it is.",
    ending: { state: "done", file: "Programs/日本語 🎬 ファイル.bin", holds: SIZES.small },
  },
  {
    title: "Characters Windows refuses",
    header: `attachment; filename*=UTF-8''${encodeURIComponent('What? A "test": 1|2 <3>.bin')}`,
    expect: "Replaces them with their full-width twins.",
    ending: {
      state: "done",
      file: "Programs/What？ A ＂test＂： 1｜2 ＜3＞.bin",
      holds: SIZES.small,
    },
  },
  {
    title: "A path that leads out of the folder",
    header: `attachment; filename*=UTF-8''${encodeURIComponent("../../../escape.bin")}`,
    expect: "Ignores that name, and saves it inside the download folder as 3.",
    ending: { state: "done", file: "Other/3", holds: SIZES.small },
  },
  {
    title: "Three hundred characters",
    header: `attachment; filename="${"long-".repeat(59)}name.bin"`,
    expect: "Shortens the name to 200 bytes, and keeps its ending.",
    ending: {
      state: "done",
      file: `Programs/${"long-".repeat(39)}l.bin`,
      holds: SIZES.small,
    },
  },
  {
    title: "A hundred kanji",
    header: `attachment; filename*=UTF-8''${encodeURIComponent(`${"漢".repeat(100)}.bin`)}`,
    expect: "Shortens it too: each takes 3 bytes, so 65 of them and the ending fit in 200.",
    ending: { state: "done", file: `Programs/${"漢".repeat(65)}.bin`, holds: SIZES.small },
  },
  {
    title: "No ending",
    header: 'attachment; filename="README"',
    expect: "Saves it as README, in the folder for everything else.",
    ending: { state: "done", file: "Other/README", holds: SIZES.small },
  },
];

/** Small files of each kind, with the folder of their category. */
export const KINDS = [
  ["song.mp3", "Music"],
  ["clip.webm", "Video"],
  ["photo.jpg", "Images"],
  ["manual.pdf", "Documents"],
  ["archive.zip", "Compressed"],
  ["setup.exe", "Programs"],
  ["notes.xyz", "Other"],
] as const;

/** Every case, in the order of the page. */
export const GROUPS: ReadonlyArray<MockGroup> = [
  {
    title: "Files",
    about: "Files that arrive as they should, at different sizes and speeds.",
    cases: [
      {
        path: "/files/small.bin",
        name: "Small file, 64 KB",
        does: "Sends it at once.",
        expect: "Finishes immediately.",
        ending: { state: "done", file: "Programs/small.bin", holds: SIZES.small },
      },
      {
        path: "/files/empty.bin",
        name: "Empty file",
        does: "Sends a file of 0 bytes.",
        expect: "Finishes with an empty file.",
        ending: { state: "done", file: "Programs/empty.bin", holds: 0 },
      },
      {
        path: "/files/fast.bin",
        name: "Fast file, 100 MB",
        does: "Sends as fast as the connection allows, in as many parts as asked for.",
        expect: "Uses up to 16 connections; the parts bar fills in several places.",
        ending: { state: "done", file: "Programs/fast.bin", holds: SIZES.fast },
      },
      {
        path: "/files/huge.bin",
        name: "Huge file, 4 GB",
        does: "The same, larger.",
        expect: "Shows sizes in GB and a steady speed. Remove it when you have seen enough.",
      },
      {
        path: "/files/slow.bin",
        name: "Slow file, 24 MB at 480 KB/s",
        does: "Shares one speed between all connections. Takes about 50 seconds.",
        expect: "Pause, resume, a restart of Hoard and a speed limit can all be tried on it.",
      },
      {
        path: "/files/slow-connections.bin",
        name: "Slow connections, 24 MB",
        does: "Gives each connection 200 KB/s.",
        expect: "Is about 16 times as fast as one connection: over 2 MB/s.",
        ending: { state: "done", file: "Programs/slow-connections.bin", holds: SIZES.file },
      },
      {
        path: "/files/unknown-size.bin",
        name: "Unknown size, 6 MB",
        does: "Does not say how large the file is, and cannot continue one. Takes six seconds.",
        expect: "Downloads without a percentage, and finishes.",
        ending: { state: "done", file: "Programs/unknown-size.bin", holds: SIZES.short },
      },
      {
        path: "/files/no-resume.bin",
        name: "Cannot be resumed, 24 MB",
        does: "Always sends the whole file, over one connection, at 480 KB/s.",
        expect: "After a pause it starts over, and the job's log says so.",
      },
      {
        path: "/files/one-connection.bin?id={id}",
        name: "One connection only, 6 MB",
        does: "Answers 503 to a second connection while the first is open.",
        expect: "Finishes over the one connection it gets.",
        ending: { state: "done", file: "Programs/one-connection.bin", holds: SIZES.short },
      },
    ],
  },
  {
    title: "Queue",
    about:
      "Twelve slow files, 24 MB each. Add them all to see the queue, its order and how many run at once.",
    cases: Array.from({ length: 12 }, (_, index) => ({
      path: `/queue/file-${String(index + 1).padStart(2, "0")}.bin`,
      name: `File ${index + 1}`,
      does: "Sends 480 KB/s.",
      expect: "Waits for its turn.",
    })),
  },
  {
    title: "Names",
    about: "The address is only a number; the site's answer gives the file its name.",
    cases: NAMES.map(({ title, expect, ending }, index) => ({
      path: `/names/${index + 1}`,
      name: title,
      does: "Names the file in its answer.",
      expect,
      ending,
    })),
  },
  {
    title: "Categories",
    about: "Small files of each kind. Their content is not real, so they do not open.",
    cases: KINDS.map(([file, folder]) => ({
      path: `/kinds/${file}`,
      name: file,
      does: "Sends 64 KB.",
      expect: `Lands in ${folder}.`,
      ending: { state: "done" as const, file: `${folder}/${file}`, holds: SIZES.small },
    })),
  },
  {
    title: "Access",
    about: "Files that are not for everyone, or not at the address that was asked for.",
    cases: [
      {
        path: "/library",
        name: "Behind a login",
        does: "Opens a page that signs you in and links to the file. The file needs that cookie, and the page as referer.",
        expect: "Works from that page with Send cookies on; without the cookie the site refuses.",
      },
      {
        path: "/files/report.bin",
        name: "Behind a login, without signing in",
        does: "Answers 403.",
        expect: "Fails, and says that the server answered with an error.",
        ending: { state: "failed", error: "The server answered with an error" },
      },
      {
        path: "/access/password/file.bin",
        name: "Password asked by the browser",
        does: "Answers 401. The user name and the password are both mock.",
        expect: "Fails, and says that the server refused the login.",
        ending: { state: "failed", error: "The server refused the login" },
      },
      {
        path: "/access/no-browser/no-browser.bin",
        name: "Refuses a browser's name",
        does: "Answers 403 to anything that calls itself a browser.",
        expect: "Tries again under its own name, and finishes. The log says so.",
        ending: { state: "done", file: "Programs/no-browser.bin", holds: SIZES.small },
      },
      {
        path: "/access/redirect/3",
        name: "Three redirects, then another host",
        does: "Leads on three times. The file is on another address of this site.",
        expect: "Follows them, and takes the name from the last one.",
        ending: { state: "done", file: "Programs/redirected.bin", holds: SIZES.small },
      },
      {
        path: "/access/redirect/loop",
        name: "Redirects without end",
        does: "Leads to itself.",
        expect: "Gives up, and says so.",
        ending: { state: "failed", error: "Too many redirects" },
      },
      {
        path: "/access/redirect/private",
        name: "Redirect to a private address",
        does: "Leads to 10.255.255.1.",
        expect: "Refuses to go there, unless ALLOWED_HOSTS names that address.",
        ending: { state: "failed", error: "10.255.255.1 is a private or local address" },
      },
      {
        path: "/access/expires/expires.bin?until={until}",
        name: "Link that expires, 24 MB",
        does: "Works for a minute after this page was loaded, then answers 403.",
        expect:
          "Finishes when started at once. Paused, and resumed after that minute, it fails and its partial file is deleted.",
      },
      {
        path: "/access/once/once.bin?id={id}",
        name: "Link that works once",
        does: "Answers the first request, and 403 from then on.",
        expect:
          "Works when its address is added directly. Fails once anything has looked at it first, as Chrome and the download window do.",
        ending: { state: "done", file: "Programs/once.bin", holds: SIZES.small },
      },
      {
        path: "/access/form",
        name: "File from a form",
        does: "Sends the file as the answer to a POST.",
        expect: "Stays with Chrome: Hoard cannot ask for it again.",
        form: true,
      },
      {
        path: "/access/form-link",
        name: "Form that leads to a link",
        does: "Answers a POST with a redirect to a plain address.",
        expect: "Is taken over, with Capture downloads on.",
        form: true,
      },
    ],
  },
  {
    title: "Trouble",
    about: "Sites that misbehave. Hoard waits five seconds before it tries again.",
    cases: [
      {
        path: "/trouble/404/file.bin",
        name: "404, no such file",
        does: "Answers 404.",
        expect: "Fails at once.",
        ending: { state: "failed", error: "The server has no such file" },
      },
      {
        path: "/trouble/500/file.bin",
        name: "500, broken server",
        does: "Answers 500.",
        expect: "Fails at once.",
        ending: { state: "failed", error: "The server answered with an error" },
      },
      {
        path: "/trouble/503/file.bin",
        name: "503, always busy",
        does: "Answers 503 every time.",
        expect: "Tries five times, and then fails.",
        ending: { state: "failed", error: "The server is temporarily unavailable" },
      },
      {
        path: "/trouble/busy/busy.bin?id={id}",
        name: "503 twice, then the file",
        does: "Answers 503 to the first two requests.",
        expect: "Tries again by itself, and finishes.",
        ending: { state: "done", file: "Programs/busy.bin", holds: SIZES.small },
      },
      {
        path: "/trouble/429/limited.bin?id={id}",
        name: "429, too many requests, then the file",
        does: "Answers 429 to the first two requests, and asks to wait three seconds.",
        expect: "Waits five seconds, then ten, and finishes. The log says so.",
        ending: { state: "done", file: "Programs/limited.bin", holds: SIZES.small },
      },
      {
        path: "/trouble/drops/drops.bin",
        name: "Connections that drop, 6 MB",
        does: "Cuts every connection after 700 KB.",
        expect: "Continues where each one stopped, and finishes.",
        ending: { state: "done", file: "Programs/drops.bin", holds: SIZES.short },
      },
      {
        path: "/trouble/cut-short/cut-short.bin",
        name: "Always cut short, 6 MB",
        does: "Stops halfway every time, and cannot continue.",
        expect: "Starts over once, and then fails and says why.",
        ending: {
          state: "failed",
          error: "The connection broke, and the server can't continue a partial file",
        },
      },
      {
        path: "/trouble/stalls/stalls.bin",
        name: "Goes silent, 6 MB",
        does: "Sends 1 MB on each connection, then nothing, and keeps it open.",
        expect: "Waits a minute, asks for the rest, and finishes.",
      },
      {
        path: "/trouble/web-page/film.zip",
        name: "Web page instead of the file",
        does: "Answers a link to a .zip with a page that asks to sign in.",
        expect: "Saves the page as film.zip: it does not look inside files.",
        ending: { state: "done", file: "Compressed/film.zip", holds: SIGN_IN_PAGE },
      },
    ],
  },
  {
    title: "Torrents",
    about:
      "One torrent of five files, 27 MB, shared by one client on this computer at 1 MB/s. Its tracker is this site.",
    torrent: true,
    cases: [
      {
        path: "/torrent/series.torrent",
        name: "Torrent file",
        does: "Sends a .torrent file.",
        expect: "Shows its files to choose from, and downloads only those that are ticked.",
      },
      {
        path: MAGNET,
        name: "Magnet link",
        does: "Leads to the same torrent, without a file.",
        expect: "Asks the client for the list of files first, then shows the same choice.",
      },
    ],
  },
  {
    title: "Videos",
    about: "Pages that play a video. Turn on Find streams, and the button on videos, to try both.",
    media: true,
    cases: [
      {
        path: "/watch/page.html",
        name: "Video on a page",
        does: "Plays a small MP4 file.",
        expect: "The button on the video, and Send page to Hoard, both offer it.",
      },
      {
        path: "/stream/page.html",
        name: "HLS stream with subtitles",
        does: "Loads a stream from another host that only answers its own player.",
        expect: "The popup lists it. The film is saved with its subtitles beside it.",
      },
      {
        path: "/dash/page.html",
        name: "DASH stream with subtitles",
        does: "The same, with picture and sound in separate files.",
        expect: "The popup lists it. The film is saved with sound, and its subtitles beside it.",
      },
      {
        path: "/player/page.html",
        name: "Player in a frame in a frame",
        does: "Plays a film from another host, at an address with a token.",
        expect: "The popup lists it, named after this page, with its subtitle.",
      },
    ],
  },
];
