/**
 * End-to-end test: extension -> compiled Hoard -> aria2 -> disk.
 *
 * A headless Chromium loads the built extension, which sends a download from a
 * login on the mock site (`../mock/`) to the compiled `dist/hoard`, which hands it to
 * aria2. The run starts with no `HOARD_SECRET` and sets the server up as a
 * person does (setup key, admin, key). It then covers cookie and referer
 * hand-over, pause, resume, a restart mid-download, a byte-for-byte match,
 * removing a download from the window, a refused 30 MB body without a key, key deletion closing a live
 * stream while the key's download still completes intact, removing jobs with
 * and without their files, a speed limit set through the settings API that
 * reaches aria2 and slows the download, a streaming-site job that runs yt-dlp
 * (skipped without yt-dlp and ffmpeg in `.tools/`), every kind of download the
 * mock site lists with an ending, a torrent of which only some files are taken,
 * one that a second Hoard gets from a first, and that no cookie or key
 * reaches the server log or the database.
 *
 * Run it with `bun run e2e`; add `--build` to build `dist/hoard` and
 * `dist/extension` first. Without it a missing build ends the run at once.
 * Needs a Chromium (`HOARD_E2E_CHROME`, else Playwright's cache) and an aria2c
 * (`ARIA2C_PATH`, else `.tools/aria2/aria2c`, else the PATH).
 *
 * This is a test harness, not production code: it spawns processes, binds
 * loopback ports and serves the mock site. Everything lives in a fresh
 * temporary folder that is removed at the end; set `HOARD_E2E_KEEP=1` to keep it.
 * It is named `run.ts` so that `bun test` does not pick it up.
 */
import { Database } from "bun:sqlite";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chromium,
  type BrowserContext,
  type Locator,
  type Page,
  type Worker,
} from "playwright-core";
import packageJson from "../../../package.json" with { type: "json" };
import { checkCases } from "./cases.ts";
import { SIZES } from "../mock/cases.ts";
import { contentOf } from "../mock/content.ts";
import { makeMedia, SUBTITLES } from "../mock/media.ts";
import { MockSite } from "../mock/site.ts";
import { TORRENT_FILES } from "../mock/torrent.ts";
import {
  aria2Running,
  containsText,
  E2eFailure,
  fail,
  findAria2,
  findChrome,
  findMediaTools,
  freePort,
  hideSecret,
  HoardProcess,
  note,
  redact,
  requireBuilds,
  step,
  stopAria2,
  stopYtdlp,
  type Builds,
  type MediaTools,
  waitForAria2Exit,
} from "./harness.ts";
import { type OwnHoard, shareBetween } from "./share.ts";
import { SIMULTANEOUS } from "../../domain/Settings.ts";
import { LANDSCAPE_PROGRESS } from "../../extension/shared/windowSize.ts";

const FILE_PATH = "/files/report.bin";

/** What the test reads from the `jobs` table. */
interface JobRow {
  readonly state: string;
  readonly cookies: string | null;
}

/** The part of the manifest the test edits. */
interface Manifest {
  readonly host_permissions?: readonly string[];
  readonly permissions: readonly string[];
}

/** The permission bits of a file. */
const modeOf = (path: string): number => statSync(path).mode & 0o777;

/** The admin the run makes through the setup page. */
const ADMIN = { username: "e2e-admin", password: `e2e-${crypto.randomUUID()}` } as const;

/** What setup leaves the run: the extension's key and the admin's session cookie. */
interface Access {
  readonly key: string;
  /** The `Cookie` header of the admin's session. */
  readonly session: string;
}

/**
 * Sets the server up as a person does on a first start: reads the setup key
 * from the data folder, sends a wrong one and then the right one with this
 * server's `Origin`, signs in, and makes the extension's key.
 */
const setUpAndMakeKey = async (
  address: string,
  dataDir: string,
  hoard: HoardProcess,
): Promise<Access> => {
  const keyFile = join(dataDir, "setup-key");
  const secretFile = join(dataDir, "secret.key");
  for (const file of [keyFile, secretFile]) {
    if (!existsSync(file)) fail(`the first start did not make ${file}`);
    // File modes mean nothing on Windows, which Hoard does not run on.
    if (process.platform !== "win32" && modeOf(file) !== 0o600) {
      fail(`${file} is not readable by its owner alone`);
    }
  }
  hideSecret(readFileSync(secretFile, "utf8").trim());
  const setupKey = readFileSync(keyFile, "utf8").trim();
  hideSecret(setupKey);
  if (!hoard.output.includes(setupKey)) fail("the setup key was not logged at the first start");
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    fetch(`${address}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: address, ...headers },
      body: JSON.stringify(body),
    });

  const status = await fetch(`${address}/api/auth`).then((r) => r.json());
  if (JSON.stringify(status) !== '{"adminConfigured":false,"passwords":true,"oidc":null}')
    fail("the server already has an admin");
  const wrong = await post("/api/setup", { setupKey: "not-the-key", ...ADMIN });
  if (wrong.status !== 403) fail(`a wrong setup key answered ${wrong.status}, not 403`);
  const foreign = await post(
    "/api/setup",
    { setupKey, ...ADMIN },
    { origin: "http://evil.example" },
  );
  if (foreign.status !== 403) fail(`a setup from another site answered ${foreign.status}`);
  const made = await post("/api/setup", { setupKey, ...ADMIN });
  if (made.status !== 200) fail(`setup answered ${made.status}`);
  const cookie = new Bun.CookieMap(made.headers.get("set-cookie") ?? "").get("hoard_session");
  if (!cookie) fail("setup set no session cookie");
  hideSecret(cookie ?? "");
  if (existsSync(keyFile)) fail("the setup key file is still there after setup");
  if ((await post("/api/setup", { setupKey, ...ADMIN })).status !== 409) {
    fail("a second setup was not refused with 409");
  }
  const session = { cookie: `hoard_session=${cookie}` };
  const me = await fetch(`${address}/api/me`, { headers: session }).then((r) => r.json());
  if (JSON.stringify(me) !== JSON.stringify({ kind: "admin", username: ADMIN.username })) {
    fail("the session from setup is not the new admin's");
  }
  const created = await post("/api/keys", { name: "e2e" }, session);
  if (created.status !== 200) fail(`making the extension key answered ${created.status}`);
  const key = ((await created.json()) as { secret: string }).secret;
  hideSecret(key);
  if (!key.startsWith("hk_")) fail("the new key is not a Hoard key");
  return { key, session: session.cookie };
};

/**
 * The command line of this run's aria2c processes, one per line. Reads `ps -ax
 * -o command=`, which prints full command lines on Linux and macOS alike;
 * `pgrep -a` does not (on macOS `-a` means ancestors, and only pids are printed).
 */
const aria2Commands = (folder: string): string =>
  Bun.spawnSync(["ps", "-ax", "-o", "command="])
    .stdout.toString()
    .split("\n")
    .filter((line) => {
      const program = line.indexOf("aria2c");
      return program !== -1 && line.indexOf(folder, program) !== -1;
    })
    .join("\n");

/** Opens the options page, connects to the server, and turns cookies on. */
const configureExtension = async (
  context: BrowserContext,
  base: string,
  address: string,
  key: string,
): Promise<void> => {
  const options = context.pages().find((page) => page.url().includes("/options/"));
  const page = options ?? (await context.newPage());
  if (!options) await page.goto(`${base}/options/index.html`);
  await page.getByRole("textbox", { name: "Server address" }).fill(address);
  await page.getByLabel("API key", { exact: true }).fill(key);
  await page.getByRole("button", { name: "Test connection" }).click();
  await page.getByRole("status").filter({ hasText: 'Connected as key "e2e"' }).waitFor();
  await page.getByRole("switch", { name: "Send cookies" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Settings saved." }).waitFor();
};

/**
 * Fires the "Download with Hoard" context menu for a link, as a click would,
 * and returns the confirmation window it opens.
 */
const clickDownload = async (
  context: BrowserContext,
  worker: Worker,
  link: string,
  pageUrl: string,
): Promise<Page> => {
  const opened = context.waitForEvent("page", { timeout: 10_000 });
  await worker.evaluate(
    async ({ link, pageUrl }) => {
      const [tab] = await chrome.tabs.query({ url: "http://127.0.0.1/library*" });
      // `dispatch` exists on Chrome's events at run time but not in `@types/chrome`.
      const clicked = chrome.contextMenus.onClicked as typeof chrome.contextMenus.onClicked & {
        dispatch(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void;
      };
      clicked.dispatch(
        { menuItemId: "download-with-hoard", linkUrl: link, pageUrl, editable: false },
        tab,
      );
    },
    { link, pageUrl },
  );
  const popup = await opened;
  await popup.waitForLoadState();
  return popup;
};

/**
 * Copies the server's capture rules, turns "Capture downloads" on and clicks a
 * plain link, as a person does. Returns the window Hoard opens for it.
 */
const takeOver = async (context: BrowserContext, base: string, library: string): Promise<Page> => {
  const options = await context.newPage();
  await options.goto(`${base}/options/index.html`);
  const sync = options.getByRole("button", { name: "Sync from Hoard" });
  await sync.click();
  await options.getByRole("status").filter({ hasText: "Copied from Hoard" }).waitFor();
  const capture = options.getByRole("switch", { name: "Capture downloads" });
  await capture.click();
  await options.getByRole("switch", { name: "Capture downloads", checked: true }).waitFor();
  // Playwright saves downloads itself, past the extension; this gives them back to Chrome.
  const session = await context.newCDPSession(options);
  await session.send("Browser.setDownloadBehavior", { behavior: "default" });

  const site = await context.newPage();
  await site.goto(library);
  const opened = context.waitForEvent("page", { timeout: 10_000 });
  await site.getByRole("link", { name: "report" }).click();
  const window = await opened;
  await window.getByRole("button", { name: "Let Chrome download it" }).first().waitFor();
  // The window opens first; Chrome lets go of the download just after.
  const inChrome = () => options.evaluate(() => chrome.downloads.search({}));
  let left = await inChrome();
  for (let tries = 0; tries < 25 && left.length > 0; tries += 1) {
    await Bun.sleep(200);
    left = await inChrome();
  }
  if (left.length > 0) fail(`Chrome kept the download: ${JSON.stringify(left)}`);
  await site.close();
  await capture.click();
  await options.getByRole("switch", { name: "Capture downloads", checked: false }).waitFor();
  await options.close();
  return window;
};

/**
 * Sends the mock site's torrent from the extension with some of its files
 * unticked, and checks that just the others are saved, byte for byte. Then
 * asks what its magnet link holds, which only the client that shares it can say.
 */
const takeSomeOfTorrent = async (input: {
  readonly context: BrowserContext;
  readonly worker: Worker;
  readonly address: string;
  readonly key: string;
  readonly siteUrl: string;
  readonly downloads: string;
}): Promise<void> => {
  const { context, worker, address, key, siteUrl, downloads } = input;
  const window = await clickDownload(
    context,
    worker,
    `${siteUrl}/torrent/series.torrent`,
    `${siteUrl}/library`,
  );
  for (const name of ["Everything in Season 1", "Read me.txt"]) {
    await window.getByRole("checkbox", { name }).click();
  }
  await window.getByRole("button", { name: /^Download 3\.0 MB/ }).click();
  await window.getByRole("status").filter({ hasText: "Done" }).waitFor({ timeout: 60_000 });
  await window.close();

  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  const jobs: ReadonlyArray<{ engine: string; folder: string; fileName: string }> = await fetch(
    `${address}/api/jobs`,
    { headers },
  ).then((r) => r.json());
  const job = jobs.find(({ engine }) => engine === "torrent");
  if (job === undefined) return fail("the torrent is no job");
  const saved = join(downloads, job.folder, job.fileName);
  const found = readdirSync(saved, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(saved.length + 1))
    .toSorted();
  const wanted = TORRENT_FILES.filter(({ path }) => path.startsWith("Extras/"));
  if (
    found.join() !==
    wanted
      .map(({ path }) => path)
      .toSorted()
      .join()
  ) {
    fail(`the torrent saved ${found.join(", ")}`);
  }
  for (const { path, bytes } of wanted) {
    if (Buffer.compare(await Bun.file(join(saved, path)).bytes(), bytes) !== 0) {
      fail(`${path} of the torrent differs from what is shared`);
    }
  }

  const page = await fetch(siteUrl).then((r) => r.text());
  const magnet = /href="(magnet:[^"]+)"/.exec(page)?.[1]?.replaceAll("&amp;", "&");
  const asked = await fetch(`${address}/api/torrents/inspect`, {
    method: "POST",
    headers,
    body: JSON.stringify({ magnet }),
  });
  if (!asked.ok) fail(`the magnet link answered ${asked.status}: ${await asked.text()}`);
  const { info } = (await asked.json()) as { info: { files: ReadonlyArray<{ path: string }> } };
  if (info.files.length !== TORRENT_FILES.length) {
    fail(`the magnet link lists ${JSON.stringify(info.files)}`);
  }
};

/** Turns both switches for the end of a download on, downloads a page's video, and waits for them. */
const finishByItself = async (
  context: BrowserContext,
  worker: Worker,
  base: string,
  link: string,
  pageUrl: string,
): Promise<void> => {
  const options = await context.newPage();
  await options.goto(`${base}/options/index.html`);
  const names = ["Close when finished", "Notify when finished"];
  for (const name of names) {
    await options.getByRole("switch", { name }).click();
    await options.getByRole("switch", { name, checked: true }).waitFor();
  }
  const window = await clickDownload(context, worker, link, pageUrl);
  const closed = window.waitForEvent("close", { timeout: 60_000 });
  await window.getByRole("button", { name: /^Download / }).click();
  await closed;
  const shown = await options.evaluate(() => chrome.notifications.getAll());
  if (Object.keys(shown).length !== 1) fail(`notifications shown: ${JSON.stringify(shown)}`);
  for (const name of names) {
    await options.getByRole("switch", { name }).click();
    await options.getByRole("switch", { name, checked: false }).waitFor();
  }
  await options.close();
};

/**
 * Drags the button to another place of the video, and checks that it is kept
 * for the site and found there after a reload. Its small shape has a known size.
 */
const moveVideoButton = async (
  context: BrowserContext,
  base: string,
  site: Page,
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): Promise<void> => {
  const options = await context.newPage();
  await options.goto(`${base}/options/index.html`);
  await options.getByRole("switch", { name: "Small button" }).click();
  await options.getByRole("switch", { name: "Small button", checked: true }).waitFor();
  const places = () => options.evaluate(() => chrome.storage.local.get("buttonPlaces"));
  await site.bringToFront();
  await site.waitForTimeout(500);
  // From the right: the edge, padding, close, gap, download, gap and half the handle.
  await site.mouse.move(box.x + box.width - (10 + 3 + 28 + 2 + 28 + 2 + 8), box.y + 10 + 17);
  await site.mouse.down();
  const [x, y] = [box.x + box.width / 3, box.y + box.height / 2];
  await site.mouse.move(x, y, { steps: 5 });
  await site.mouse.up();
  await site.waitForTimeout(500);
  const kept = JSON.stringify(await places());
  if (!/"site":"127\.0\.0\.1"/.test(kept)) return fail(`the button's place: ${kept}`);
  // Moved by a key, and made anew for another shape before that is kept.
  await site.keyboard.press("ArrowLeft");
  await options.evaluate(async () => {
    const { features } = await chrome.storage.local.get<{ features: object }>("features");
    await chrome.storage.local.set({ features: { ...features, smallButton: false } });
    // Long enough for the page to see it, and shorter than a move by keys waits.
    await new Promise((done) => setTimeout(done, 150));
    await chrome.storage.local.set({ features: { ...features, smallButton: true } });
  });
  await site.waitForTimeout(1000);
  const moved = JSON.stringify(await places());
  if (moved === kept) return fail("a move by a key was lost when the button changed its shape");
  await site.reload();
  await site.locator("hoard-video-button").waitFor({ state: "attached" });
  // In place a moment after that, once the video has its size.
  await site.waitForTimeout(500);
  const opened = context.waitForEvent("page", { timeout: 10_000 });
  await site.mouse.click(x - 15 + 8 + 2 + 14, y);
  await (await opened).close();
  await options.close();
};

/** Turns the button on videos on, and presses it on a page's video. Returns the window it opens. */
const pressVideoButton = async (
  context: BrowserContext,
  base: string,
  url: string,
): Promise<Page> => {
  const site = await context.newPage();
  await site.goto(url);
  const options = await context.newPage();
  await options.goto(`${base}/options/index.html`);
  await options.getByRole("switch", { name: "Download button on videos" }).click();
  await options.getByRole("switch", { name: "Download button on videos", checked: true }).waitFor();
  await options.close();
  await site.bringToFront();
  // The page was open already: the button comes without a reload.
  await site.locator("hoard-video-button").waitFor({ state: "attached" });
  // In place a moment after that, once the video has its size.
  await site.waitForTimeout(500);
  const box = await site.locator("video").boundingBox();
  if (box === null) return fail("the page shows no video");
  const opened = context.waitForEvent("page", { timeout: 10_000 });
  // Its inside is closed to the page, and so to Playwright: pressed by where it is.
  await site.mouse.click(box.x + box.width - 80, box.y + 26);
  const window = await opened;
  await moveVideoButton(context, base, site, box);
  await site.close();
  return window;
};

/**
 * Turns "Find streams" on, opens a page that plays one, and downloads it from
 * the popup. Paused, as the step before leaves it, nothing is found.
 */
const findStream = async (context: BrowserContext, base: string, url: string): Promise<void> => {
  const options = await context.newPage();
  await options.goto(`${base}/options/index.html`);
  await options.getByRole("switch", { name: "Find streams" }).click();
  await options.getByRole("switch", { name: "Find streams", checked: true }).waitFor();
  await options.close();

  // Opened as a page, the popup asks for the active tab, which is then the site's.
  const popup = await context.newPage();
  await popup.goto(`${base}/popup/index.html`);
  const site = await context.newPage();
  const visit = async () => {
    await site.goto(url);
    await site.locator("body[data-loaded]").waitFor();
    await site.bringToFront();
  };
  const lists = (text: string) => reopened(popup, popup.getByText(text), text);
  await visit();
  // Nothing is to come, so there is only a while to wait.
  await site.waitForTimeout(500);
  await popup.reload();
  await popup.getByText("No videos yet").waitFor();
  await popup.getByRole("switch", { name: "Catch downloads automatically" }).click();
  await popup
    .getByRole("switch", { name: "Catch downloads automatically", checked: true })
    .waitFor();

  await visit();
  await lists("Other addresses (1)");
  await popup.getByRole("button", { name: "Clear", exact: true }).click();
  await popup.getByText("No videos yet").waitFor();

  await visit();
  await lists("Other addresses (1)");
  // The next video without a new page: what was asked for just before would be its own.
  await site.waitForTimeout(5500);
  await site.evaluate(() => history.pushState(null, "", "?next"));
  await lists("No videos yet");

  await visit();
  await lists("Other addresses (1)");
  // Pausing forgets what was found; the page finds it again.
  const capture = popup.getByRole("switch", { name: "Catch downloads automatically" });
  await capture.click();
  await popup
    .getByRole("switch", { name: "Catch downloads automatically", checked: false })
    .waitFor();
  await lists("No videos yet");
  await capture.click();
  await popup
    .getByRole("switch", { name: "Catch downloads automatically", checked: true })
    .waitFor();
  await visit();
  await lists("Other addresses (1)");
  const opened = context.waitForEvent("page", { timeout: 10_000 });
  await popup.getByRole("button", { name: "Download master.m3u8" }).click();
  const window = await opened;
  await window.getByRole("radio", { name: "Video", exact: true }).waitFor({ timeout: 60_000 });
  await window.getByRole("checkbox", { name: "en.vtt", checked: true }).waitFor();
  await window.getByRole("button", { name: /^Download / }).click();
  await window.getByRole("status").filter({ hasText: "Done" }).waitFor({ timeout: 60_000 });
  for (const page of [window, site, popup]) await page.close();
};

/** The popup reads the list once, and the worker writes it a little later: opens it until it shows `what`. */
const reopened = async (popup: Page, what: Locator, name: string): Promise<void> => {
  for (let tries = 0; tries < 20; tries += 1) {
    await popup.reload();
    const shown = await what.waitFor({ timeout: 500 }).then(
      () => true,
      () => false,
    );
    if (shown) return;
  }
  fail(`the popup never showed "${name}"`);
};

/** What {@link saveFound} downloads. */
interface Found {
  readonly url: string;
  /** The player's document, once it has loaded everything. */
  readonly loaded: (site: Page) => Locator;
  /** The file or stream the popup lists. */
  readonly name: string;
  readonly subtitle: string;
}

/**
 * Opens a page that plays a video, and downloads that from the popup with its
 * subtitle. "Find streams" is on already.
 */
const saveFound = async (context: BrowserContext, base: string, found: Found): Promise<void> => {
  const site = await context.newPage();
  await site.goto(found.url);
  await found.loaded(site).waitFor({ timeout: 10_000 });
  const popup = await context.newPage();
  await popup.goto(`${base}/popup/index.html`);
  // The popup opened as a page asks for the active tab, which must be the site's.
  await site.bringToFront();
  const button = popup.getByRole("button", { name: `Download ${found.name}` });
  await reopened(popup, button, found.name);
  const opened = context.waitForEvent("page", { timeout: 10_000 });
  await button.click({ timeout: 10_000 });
  const window = await opened;
  await window
    .getByRole("checkbox", { name: found.subtitle, checked: true })
    .waitFor({ timeout: 60_000 });
  await window.getByRole("button", { name: /^(Download|Start)/ }).click();
  await window.getByRole("status").filter({ hasText: "Done" }).waitFor({ timeout: 60_000 });
  for (const page of [window, site, popup]) await page.close();
};

/** Waits until the page's title, which Chrome shows on the window, reads `title`. */
const titled = (page: Page, title: string) =>
  page.waitForFunction((expected) => document.title === expected, title, { timeout: 10_000 });

/** Sizes of the partial files aria2 keeps for unfinished jobs, for the log. */
const partialSizes = async (downloads: string): Promise<string[]> => {
  const root = join(downloads, ".hoard/partial");
  if (!existsSync(root)) return [];
  const sizes: string[] = [];
  for (const job of readdirSync(root)) {
    for (const file of readdirSync(join(root, job))) {
      sizes.push(`${file} ${Bun.file(join(root, job, file)).size}`);
    }
  }
  return sizes;
};

/** Counts the unfinished jobs' folders, which must be empty after a removal. */
const partialJobs = (downloads: string): string[] => {
  const root = join(downloads, ".hoard/partial");
  return existsSync(root) ? readdirSync(root) : [];
};

/** What the run needs from the machine, all checked before anything is started. */
interface Tools {
  readonly builds: Builds;
  readonly chrome: string;
  readonly aria2: string;
  /** `null` skips the streaming-site step. */
  readonly media: MediaTools | null;
}

/** Runs every check. Throws on the first failure. */
const scenario = async (workdir: string, tools: Tools) => {
  const { builds } = tools;
  const downloads = join(workdir, "downloads");
  const databasePath = join(workdir, "data/hoard.db");
  const cwd = join(workdir, "cwd");
  mkdirSync(cwd);

  const data = contentOf(0, SIZES.file);
  // Real videos for the streaming-site steps; without ffmpeg they are skipped.
  const media = join(workdir, "media");
  mkdirSync(media);
  if (tools.media) await makeMedia(tools.media.ffmpeg, media);
  // Outside `workdir`, whose aria2c processes are Hoard's: the run checks that they stop.
  const shared = mkdtempSync(join(tmpdir(), "hoard-seed-"));
  const site = new MockSite({
    share: { aria2c: tools.aria2, folder: shared },
    ...(tools.media ? { media } : {}),
  });
  hideSecret(site.cookieValue);
  const siteUrl = await site.start();
  /** The requests for the file behind the login, so far. */
  const fileRequests = () => site.seen.filter((request) => request.path === FILE_PATH);

  const port = freePort();
  const address = `http://127.0.0.1:${port}`;
  // Copied next to the working folder, so the run needs nothing from the source tree.
  const executable = join(workdir, "hoard");
  cpSync(builds.executable, executable);
  const environment = {
    PATH: Bun.env["PATH"] ?? "",
    HOME: Bun.env["HOME"] ?? workdir,
    SERVER_HOST: "127.0.0.1",
    SERVER_PORT: String(port),
    DOWNLOAD_DIR: downloads,
    DATABASE_PATH: databasePath,
    ARIA2C_PATH: tools.aria2,
    ...(tools.media
      ? {
          YTDLP_PATH: tools.media.ytdlp,
          FFMPEG_PATH: tools.media.ffmpeg,
          QJS_PATH: tools.media.qjs,
        }
      : {}),
    ALLOWED_HOSTS: "127.0.0.1,localhost",
    TORRENT_PORT: String(freePort()),
  };
  const hoard = new HoardProcess(executable, cwd, environment, address);
  const jobs = (): JobRow[] => {
    const database = new Database(databasePath, { readonly: true });
    try {
      return database.query<JobRow, []>("select state, cookies from jobs").all();
    } finally {
      database.close();
    }
  };

  /** Hoards of the sharing step, stopped at the end like the first. */
  const others: HoardProcess[] = [];
  /** A Hoard more, set up in a folder of its own. */
  const another = async (name: string): Promise<OwnHoard> => {
    const folder = join(workdir, name);
    mkdirSync(folder);
    const own = { downloads: join(folder, "downloads"), data: join(folder, "data") };
    const at = freePort();
    const started = new HoardProcess(
      executable,
      folder,
      {
        ...environment,
        SERVER_PORT: String(at),
        DOWNLOAD_DIR: own.downloads,
        DATABASE_PATH: join(own.data, "hoard.db"),
        TORRENT_PORT: String(freePort()),
      },
      `http://127.0.0.1:${at}`,
    );
    others.push(started);
    await started.start();
    const { session } = await setUpAndMakeKey(started.address, own.data, started);
    return { address: started.address, session, downloads: own.downloads };
  };

  let context: BrowserContext | undefined;
  try {
    // No HOARD_SECRET and no key made beforehand: a first start has nothing to prepare.
    await hoard.start();
    step("compiled server is up on an empty folder, with no HOARD_SECRET");
    const health = await fetch(`${address}/api/health`).then((r) => r.json());
    const expected = { status: "ok", name: "hoard", version: packageJson.version };
    if (JSON.stringify(health) !== JSON.stringify(expected)) {
      fail(`health answered ${JSON.stringify(health)}`);
    }
    const built = await Bun.file(join(builds.extension, "manifest.json")).json();
    if (built.version !== packageJson.version) fail(`the extension is ${built.version}`);
    step(`the executable and the built extension both carry version ${packageJson.version}`);
    const dataDir = join(workdir, "data");
    const { key, session: adminSession } = await setUpAndMakeKey(address, dataDir, hoard);
    step("first-run setup: setup key, wrong key and foreign origin refused, admin made, key made");
    if (!(await (await fetch(`${address}/`)).text()).includes("<title>Hoard</title>")) {
      fail("the web page is not served");
    }
    step("web page is served from the executable");

    // The extension is only allowed the hosts the test needs, so copy it with
    // all hosts granted instead of answering Chrome's permission prompt.
    const extension = join(workdir, "extension");
    cpSync(builds.extension, extension, { recursive: true });
    const manifestPath = join(extension, "manifest.json");
    const manifest: Manifest = await Bun.file(manifestPath).json();
    await Bun.write(
      manifestPath,
      JSON.stringify({
        ...manifest,
        permissions: [...manifest.permissions, "downloads", "notifications"],
        optional_permissions: [],
        host_permissions: ["http://*/*", "https://*/*"],
      }),
    );
    // Playwright's own headless mode cannot load extensions; the new headless
    // mode can, hence `headless: false` plus the flag.
    // Should Chrome save a file after all, it lands in the test's own folder.
    mkdirSync(join(workdir, "profile/Default"), { recursive: true });
    await Bun.write(
      join(workdir, "profile/Default/Preferences"),
      JSON.stringify({ download: { default_directory: join(workdir, "chrome-downloads") } }),
    );
    context = await chromium.launchPersistentContext(join(workdir, "profile"), {
      executablePath: tools.chrome,
      headless: false,
      viewport: null,
      args: [
        "--headless=new",
        // Room for the wide download window; the default screen gets the tall one.
        "--screen-info={1920x1080}",
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
      ],
    });
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker", { timeout: 10_000 }));
    const base = `chrome-extension://${new URL(worker.url()).host}`;
    await configureExtension(context, base, address, key);
    step("extension connected to the real server");

    // The toolbar's popup, opened as a page: Chrome gives no way to click the action.
    const toolbar = await context.newPage();
    await toolbar.goto(`${base}/popup/index.html`);
    await toolbar
      .getByRole("status")
      .filter({ hasText: `Connected · v${packageJson.version}` })
      .waitFor();
    const settingsPage = context.pages().find((page) => page.url().includes("/options/"));
    if ((await settingsPage?.title()) !== "Hoard Extension Settings") {
      fail(`the options page is titled ${await settingsPage?.title()}`);
    }
    await toolbar.close();
    step(`the popup reads "Connected · v${packageJson.version}"`);

    const library = await context.newPage();
    await library.goto(`${siteUrl}/library`);
    const link = `${siteUrl}${FILE_PATH}`;
    let popup = await clickDownload(context, worker, link, `${siteUrl}/library`);
    await popup.getByRole("textbox", { name: "File name" }).waitFor();
    await titled(popup, "Download with Hoard");
    await popup.getByRole("button", { name: "Start download" }).click();
    const status = (window: Page) => window.getByRole("status");
    await status(popup).filter({ hasText: "Downloading" }).waitFor();
    await titled(popup, "Hoard is Downloading…");
    const sizeOf = (window: Page) =>
      window.evaluate(async () => {
        const { width, height } = await chrome.windows.getCurrent();
        return `${width}x${height}`;
      });
    const lower = `${LANDSCAPE_PROGRESS.width}x${LANDSCAPE_PROGRESS.height}`;
    for (let tries = 0; tries < 20 && (await sizeOf(popup)) !== lower; tries += 1) {
      await Bun.sleep(100);
    }
    note(`window while downloading: ${await sizeOf(popup)}`);
    if ((await sizeOf(popup)) !== lower) fail(`the window did not become ${lower}`);
    const progress = async (window: Page) =>
      (await window.locator("section p span").allTextContents()).join(" | ");
    const first = await progress(popup);
    await popup.waitForTimeout(3000);
    const second = await progress(popup);
    note(`progress: ${first} -> ${second}`);
    if (first === second) fail("the window shows no live progress");
    if (fileRequests().length === 0 || fileRequests().some((request) => !request.authorised)) {
      fail(`requests without cookie or referer: ${JSON.stringify(fileRequests())}`);
    }
    step("downloading behind the login with cookie and referer");

    await popup.getByRole("button", { name: "Pause" }).click();
    await status(popup).filter({ hasText: "Paused" }).waitFor();
    await titled(popup, "Hoard: Paused");
    await popup.waitForTimeout(1500);
    const beforeResume = fileRequests().length;
    await popup.waitForTimeout(1500);
    if (fileRequests().length !== beforeResume) fail("the site was asked for data while paused");
    note(`partial after pause: ${(await partialSizes(downloads)).join(", ")}`);
    step("pause stops the transfer");

    await popup.getByRole("button", { name: "Resume" }).click();
    await status(popup).filter({ hasText: "Downloading" }).waitFor();
    await popup.waitForTimeout(3000);
    const resumed = fileRequests().slice(beforeResume);
    if (!resumed.some((request) => request.range && !request.range.startsWith("bytes=0-"))) {
      fail(`resume did not use a range: ${JSON.stringify(resumed)}`);
    }
    step("resume continues from the partial file");

    const exitCode = await hoard.stop();
    note(`server exit code: ${exitCode}`);
    if (aria2Running(workdir)) fail("aria2c survived the server");
    note(
      `state while stopped: ${jobs()
        .map((row) => row.state)
        .join(",")}`,
    );
    for (const file of [databasePath, `${databasePath}-wal`]) {
      if (existsSync(file) && containsText(await Bun.file(file).bytes(), site.cookieValue)) {
        fail(`plaintext cookie in ${file}`);
      }
    }
    // Counted after the stop, so only the restarted server's requests are checked.
    const beforeRestart = fileRequests().length;
    const secretBefore = readFileSync(join(dataDir, "secret.key"), "utf8");
    await hoard.start();
    if (readFileSync(join(dataDir, "secret.key"), "utf8") !== secretBefore) {
      fail("the restart replaced the secret");
    }
    if (existsSync(join(dataDir, "setup-key"))) fail("the restart issued a setup key again");
    await popup.reload();
    await status(popup)
      .filter({ hasText: /Downloading|Done|Finished/ })
      .waitFor({ timeout: 20_000 });
    step("restart mid-download: job resumes");
    await status(popup)
      .filter({ hasText: /Done|Finished|Complete/ })
      .waitFor({ timeout: 120_000 });
    note(`final window status: ${await status(popup).textContent()}`);
    await titled(popup, "Hoard: Downloaded");
    step("the window's title follows the download: confirm, downloading, paused, downloaded");
    if (
      !fileRequests()
        .slice(beforeRestart)
        .some((r) => r.range && !r.range.startsWith("bytes=0-"))
    ) {
      fail("the restart did not use a range");
    }
    const saved = await Bun.file(join(downloads, "Programs/report.bin")).bytes();
    if (Bun.hash(saved) !== Bun.hash(data)) fail(`the file differs (${saved.length} bytes)`);
    step("finished file matches the source byte for byte");
    const [row] = jobs();
    note(
      `stored cookies after done: ${row?.cookies === null ? "none" : "kept"} | state: ${row?.state}`,
    );
    if (row?.cookies !== null) fail("cookies kept after the job was done");
    await popup.close();

    popup = await clickDownload(context, worker, link, `${siteUrl}/library`);
    await popup.getByText("Already in your list.").waitFor();
    await popup.getByRole("button", { name: "Download again" }).click();
    await status(popup).filter({ hasText: "Downloading" }).waitFor();
    await popup.waitForTimeout(2000);
    await popup.getByRole("button", { name: "Remove" }).click();
    // The job is gone from the server: the window finds it removed.
    await status(popup).filter({ hasText: "Removed" }).waitFor({ timeout: 15_000 });
    await popup.waitForTimeout(1000);
    const left = partialJobs(downloads);
    note(`download folder: ${readdirSync(downloads).join(", ")} | partial: ${left.join(", ")}`);
    if (left.length > 0) fail("partial files left after removing from the window");
    if (jobs().some((job) => job.state !== "done")) fail("the removed job is still stored");
    step("removing from the window stops the download, deletes its partial files and the job");
    await popup.close();

    // Removed elsewhere, as from the dashboard: the window says so instead of failing.
    popup = await clickDownload(context, worker, link, `${siteUrl}/library`);
    await popup.getByText("Already in your list.").waitFor();
    await popup.getByRole("button", { name: "Download again" }).click();
    await status(popup).filter({ hasText: "Downloading" }).waitFor();
    const removedId = new URL(popup.url()).searchParams.get("job");
    if (removedId === null) fail("the window does not name its job");
    const removal = await fetch(`${address}/api/jobs/${removedId}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${key}` },
    });
    if (!removal.ok) fail(`removing the job answered ${removal.status}`);
    await status(popup).filter({ hasText: "Removed" }).waitFor();
    await titled(popup, "Hoard: Removed");
    if ((await popup.getByRole("alert").count()) > 0) fail("a removed job shows as an error");
    step("a job removed elsewhere shows as removed in its window");

    const post = (body: BodyInit) =>
      fetch(`${address}/api/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
    const huge = await post(new Uint8Array(30 * 1024 * 1024).fill(32)).then(
      (response) => response.status,
      (error: Error & { code?: string }) => error.code ?? error.message,
    );
    note(`30 MB body without a key: ${huge}`);
    if (huge !== 413) fail(`a 30 MB body without a key answered ${huge}, not 413`);
    const small = await post('{"x":1}');
    if (small.status !== 401) fail(`a small POST without a key answered ${small.status}`);
    step("requests without a key are turned away before their body is read");

    const temp = hoard.key("create", "temp");
    const authorization = `Bearer ${temp}`;
    // A job the site lets through, then paused: a failed or finished job would
    // end its stream by itself and prove nothing about the revocation.
    const session = {
      domain: "127.0.0.1",
      path: "/",
      name: "session",
      value: site.cookieValue,
      secure: false,
      httpOnly: true,
      hostOnly: true,
    };
    const created = await fetch(`${address}/api/jobs`, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({
        url: link,
        fileName: "revoke.bin",
        referer: `${siteUrl}/`,
        cookies: [session],
      }),
    });
    if (!created.ok) fail(`adding a job with the temporary key answered ${created.status}`);
    const added: { id: string } = await created.json();
    await Bun.sleep(1500);
    const paused = await fetch(`${address}/api/jobs/${added.id}/pause`, {
      method: "POST",
      headers: { authorization },
    });
    const pausedJob: { state: string } = await paused.json();
    if (pausedJob.state !== "paused") fail(`the temporary job is ${pausedJob.state}, not paused`);
    const events = await fetch(`${address}/api/jobs/${added.id}/events`, {
      headers: { authorization },
    });
    // An error answer also has a body that ends, so only a live stream counts.
    const type = events.headers.get("content-type") ?? "";
    if (events.status !== 200 || !type.startsWith("text/event-stream")) {
      fail(`the event stream answered ${events.status} ${type}`);
    }
    const stream = events.body?.getReader() ?? fail("the event stream has no body");
    if ((await stream.read()).done) fail("the event stream sent nothing");
    // Keep reading for the whole second: a frame can arrive in several chunks, and
    // the stream must not end before the key is deleted.
    let pending = stream.read();
    for (const until = Date.now() + 1000; Date.now() < until;) {
      const read = await Promise.race([pending, Bun.sleep(until - Date.now()).then(() => null)]);
      if (read === null) break;
      if (read.done) fail("the event stream closed before the key was deleted");
      pending = stream.read();
    }
    hoard.key("delete", "temp");
    const ended = await Promise.race([
      (async () => {
        while (!(await pending).done) pending = stream.read();
        return true;
      })(),
      Bun.sleep(12_000).then(() => false),
    ]);
    if (!ended) fail("the stream stayed open after the key was deleted");
    step("deleting a key from the command line closes its open stream");

    // The job outlives its key: another key resumes it and watches it finish.
    const revived = await fetch(`${address}/api/jobs/${added.id}/resume`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
    });
    if (!revived.ok) fail(`resuming the deleted key's job answered ${revived.status}`);
    step("another key resumes the deleted key's paused job");
    type Finished = {
      state: string;
      fileName: string | null;
      folder: string;
      createdBy: string | null;
      error: string | null;
    };
    let finished: Finished | undefined;
    for (let waited = 0; waited < 120_000; waited += 500) {
      const response = await fetch(`${address}/api/jobs/${added.id}`, {
        headers: { authorization: `Bearer ${key}` },
      });
      finished = await response.json();
      // Any unfinished state (queued, resolving, downloading, post-processing) keeps waiting.
      if (finished?.state === "done" || finished?.state === "failed") break;
      await Bun.sleep(500);
    }
    note(
      `deleted key's job: ${finished?.state} as ${finished?.fileName} by ${finished?.createdBy}` +
        (finished?.error ? ` (${finished.error})` : ""),
    );
    if (finished?.state !== "done" || !finished.fileName) {
      fail(`the deleted key's job ended as ${finished?.state}`);
    }
    if (finished?.createdBy !== "temp") fail("the job does not name the key that added it");
    const again = await Bun.file(
      join(downloads, finished?.folder ?? "", finished?.fileName ?? ""),
    ).bytes();
    if (Bun.hash(again) !== Bun.hash(data)) fail(`the file differs (${again.length} bytes)`);
    step("the deleted key's download still completes and matches byte for byte");

    const asKey = { authorization: `Bearer ${key}` };
    /** Removes a job and returns the server's answer. */
    const remove = async (id: string, deleteFile?: boolean) => {
      const query = deleteFile === undefined ? "" : `?deleteFile=${deleteFile}`;
      const response = await fetch(`${address}/api/jobs/${id}${query}`, {
        method: "DELETE",
        headers: asKey,
      });
      if (!response.ok) fail(`removing job ${id} answered ${response.status}`);
      return (await response.json()) as { removed: boolean; file: string };
    };
    type Listed = { id: string; fileName: string | null; state: string };
    const listed: Listed[] = await fetch(`${address}/api/jobs`, { headers: asKey }).then((r) =>
      r.json(),
    );
    const finishedFile = join(downloads, finished?.folder ?? "", finished?.fileName ?? "");
    const deletion = await remove(added.id, true);
    if (deletion.file !== "deleted") fail(`removing with its file answered ${deletion.file}`);
    if (existsSync(finishedFile)) fail("the finished file is still there after removing its job");
    const gone = await fetch(`${address}/api/jobs/${added.id}`, { headers: asKey });
    if (gone.status !== 404) fail(`a removed job answered ${gone.status}, not 404`);
    step("removing a finished job with deleteFile deletes its file and the job");
    const report = listed.find((job) => job.fileName === "report.bin" && job.state === "done");
    if (!report) fail("the first download is not listed as done");
    const keeping = await remove(report?.id ?? "");
    if (keeping.file !== "kept") fail(`removing without deleteFile answered ${keeping.file}`);
    if (!existsSync(join(downloads, "Programs/report.bin")))
      fail("removing a job deleted its file");
    step("removing a finished job without deleteFile keeps its file");

    // The admin sets a low limit through the settings API, as the dashboard will.
    const LIMIT = 64 * 1024;
    const asAdmin = { cookie: adminSession, origin: address, "content-type": "application/json" };
    const setLimit = (downloadSpeedLimit: number | null) =>
      fetch(`${address}/api/settings`, {
        method: "PATCH",
        headers: asAdmin,
        body: JSON.stringify({ downloadSpeedLimit }),
      });
    const limitedByKey = await fetch(`${address}/api/settings`, {
      method: "PATCH",
      headers: { ...asKey, "content-type": "application/json" },
      body: JSON.stringify({ downloadSpeedLimit: LIMIT }),
    });
    if (limitedByKey.status !== 401) fail(`a key set the speed limit: ${limitedByKey.status}`);
    const limited = await setLimit(LIMIT);
    if (!limited.ok) fail(`setting the speed limit answered ${limited.status}`);
    const slow = await fetch(`${address}/api/jobs`, {
      method: "POST",
      headers: { ...asKey, "content-type": "application/json" },
      body: JSON.stringify({
        url: link,
        fileName: "limited.bin",
        referer: `${siteUrl}/`,
        cookies: [session],
      }),
    });
    if (!slow.ok) fail(`adding the limited job answered ${slow.status}`);
    const slowJob: { id: string } = await slow.json();
    /** The limited job's bytes so far: a finite count from a successful answer, or the run fails. */
    const doneBytes = async (): Promise<number> => {
      const response = await fetch(`${address}/api/jobs/${slowJob.id}`, { headers: asKey });
      if (!response.ok) fail(`reading the limited job answered ${response.status}`);
      const { doneBytes: bytes } = (await response.json()) as { doneBytes?: unknown };
      if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
        fail(`the limited job reported ${String(bytes)} bytes done`);
      }
      return Number(bytes);
    };
    await Bun.sleep(2000);
    if (!aria2Commands(workdir).includes(`--max-download-limit=${LIMIT}`)) {
      fail(`aria2 runs without the limit: ${redact(aria2Commands(workdir))}`);
    }
    const from = await doneBytes();
    await Bun.sleep(4000);
    const rate = ((await doneBytes()) - from) / 4;
    note(`limited to ${LIMIT} B/s: ${Math.round(rate)} B/s (the site alone sends about 480 KB/s)`);
    // It must move, or a stalled transfer would pass, and stay near the limit.
    if (!(rate > 0)) fail(`the limited download made no progress (${rate} B/s)`);
    if (rate > LIMIT * 1.5) fail(`the limited download ran at ${Math.round(rate)} B/s`);
    step("a speed limit set through the settings API reaches aria2 and slows the download");

    if (!(await setLimit(null)).ok) fail("turning the speed limit off failed");
    const applied = await fetch(`${address}/api/settings/apply`, {
      method: "POST",
      headers: asAdmin,
    });
    if (!applied.ok) fail(`applying the settings answered ${applied.status}`);
    const restarted = (await applied.json()) as { restarted?: unknown };
    if (restarted.restarted !== 1)
      fail(`applying restarted ${String(restarted.restarted)} downloads`);
    await Bun.sleep(1500);
    if (aria2Commands(workdir).includes("--max-download-limit")) {
      fail("aria2 still runs with the limit after it was turned off and applied");
    }
    const beforeApply = await doneBytes();
    await Bun.sleep(2000);
    const faster = ((await doneBytes()) - beforeApply) / 2;
    note(`after the limit was turned off and applied: ${Math.round(faster)} B/s`);
    if (!Number.isFinite(faster) || !(faster > LIMIT * 2)) {
      fail(`the download did not speed up once the limit was off (${faster} B/s)`);
    }
    step("applying the settings restarts the running download without the limit");

    if ((await remove(slowJob.id, false)).file !== "partial-deleted") {
      fail("removing the running job did not report its partial files as deleted");
    }
    await Bun.sleep(500);
    if (aria2Running(workdir)) fail("aria2 kept running after its job was removed");
    if (partialJobs(downloads).includes(slowJob.id)) fail("the removed job left partial files");
    if (existsSync(join(downloads, "Programs/limited.bin"))) fail("the removed job left a file");
    step("removing a running job stops aria2 and deletes its partial files");

    const caught = await takeOver(context, base, `${siteUrl}/library`);
    await caught.getByRole("textbox", { name: "File name" }).fill("caught.bin");
    await caught.getByRole("button", { name: "Start download" }).click();
    await caught.getByRole("status").filter({ hasText: "Downloading" }).waitFor();
    await caught.close();
    const caughtJobs: Array<{ id: string; fileName: string | null }> = await fetch(
      `${address}/api/jobs`,
      { headers: asKey },
    ).then((r) => r.json());
    const caughtJob = caughtJobs.find((job) => job.fileName === "caught.bin");
    if (caughtJob === undefined) fail("the download taken over from Chrome is no job");
    else await remove(caughtJob.id, true);
    step("a link clicked in Chrome is taken over, with the rules synced from the server");

    if (tools.media === null) {
      note("skipped the streaming-site step: run src/scripts/fetch-tools.sh for yt-dlp and ffmpeg");
    } else {
      const streamed = await fetch(`${address}/api/jobs`, {
        method: "POST",
        headers: { ...asKey, "content-type": "application/json" },
        body: JSON.stringify({
          url: `${siteUrl}/watch/clip.mp4`,
          engine: "ytdlp",
          media: { kind: "video", maxHeight: 720 },
        }),
      });
      if (!streamed.ok) fail(`adding a streaming-site job answered ${streamed.status}`);
      const { id } = (await streamed.json()) as { id: string };
      let state = "queued";
      for (let tries = 0; tries < 300 && state !== "done" && state !== "failed"; tries += 1) {
        await Bun.sleep(200);
        const now = await fetch(`${address}/api/jobs/${id}`, { headers: asKey }).then((r) =>
          r.json(),
        );
        state = (now as { state: string; error: string | null }).state;
        if (state === "failed")
          fail(`the streaming-site job failed: ${(now as { error: string }).error}`);
      }
      if (state !== "done") fail(`the streaming-site job did not finish: ${state}`);
      if (!existsSync(join(downloads, "Video/clip.mp4")))
        fail("the streaming-site job saved no Video/clip.mp4");
      step(
        "a streaming-site job runs yt-dlp from the compiled server, through the guard proxy, and saves the video",
      );

      // "Send page to Hoard", as the right-click on a page fires it, with capture paused:
      // a page sent by hand is never paused.
      const pageUrl = `${siteUrl}/watch/page.html`;
      const video = await context.newPage();
      await video.goto(pageUrl);
      const popupPage = await context.newPage();
      await popupPage.goto(`${base}/popup/index.html`);
      // The switch shows the stored state, which is read again after the click.
      await popupPage.getByRole("switch", { name: "Catch downloads automatically" }).click();
      await popupPage
        .getByRole("switch", { name: "Catch downloads automatically", checked: false })
        .waitFor();
      await popupPage.close();
      const opened = context.waitForEvent("page", { timeout: 10_000 });
      await worker.evaluate(async (url) => {
        const [tab] = await chrome.tabs.query({ url });
        const clicked = chrome.contextMenus.onClicked as typeof chrome.contextMenus.onClicked & {
          dispatch(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void;
        };
        clicked.dispatch({ menuItemId: "send-page-to-hoard", pageUrl: url, editable: false }, tab);
      }, pageUrl);
      const sentWindow = await opened;
      await sentWindow.waitForLoadState();
      // The server looked the page up with yt-dlp: its choices are offered.
      await sentWindow
        .getByRole("radio", { name: "Video", exact: true })
        .waitFor({ timeout: 60_000 });
      await sentWindow.getByRole("radio", { name: "Audio only" }).waitFor();
      await sentWindow.getByRole("button", { name: /^Download / }).click();
      await sentWindow.getByRole("status").filter({ hasText: "Done" }).waitFor({ timeout: 60_000 });
      const pageJobs: Array<{ engine: string; fileName: string | null; state: string }> =
        await fetch(`${address}/api/jobs`, { headers: asKey }).then((r) => r.json());
      const pageJob = pageJobs.find((job) => job.fileName?.startsWith("Mock concert"));
      if (pageJob?.engine !== "ytdlp" || pageJob.state !== "done") {
        fail(`the sent page's job is ${JSON.stringify(pageJob)}`);
      }
      if (!existsSync(join(downloads, "Video", pageJob?.fileName ?? "")))
        fail("the sent page saved no file");
      await sentWindow.close();
      await video.close();
      step(
        'with capture paused, "Send page to Hoard" looks the page up, offers its choices and saves the video',
      );

      await finishByItself(context, worker, base, `${pageUrl}?again`, `${siteUrl}/library`);
      step("with the switches on, a finished download shows a notification and closes its window");

      await findStream(context, base, `${siteUrl}/stream/page.html`);
      const saved = join(downloads, "Video/Mock film");
      if (!existsSync(`${saved}.mp4`)) fail("the stream saved no video");
      for (let tries = 0; tries < 50 && !existsSync(`${saved}.en.vtt`); tries += 1) {
        await Bun.sleep(200);
      }
      if ((await Bun.file(`${saved}.en.vtt`).text()) !== SUBTITLES) {
        fail("the stream's subtitles were not saved beside it");
      }
      step("a stream found on a page is saved from the popup, with its subtitles beside it");

      await saveFound(context, base, {
        url: `${siteUrl}/dash/page.html`,
        loaded: (page) => page.locator("body[data-loaded]"),
        name: "film.mpd",
        subtitle: "en.vtt",
      });
      const series = join(downloads, "Video/Mock series");
      if (!existsSync(`${series}.mp4`)) fail("the DASH stream saved no video");
      for (let tries = 0; tries < 50 && !existsSync(`${series}.en.vtt`); tries += 1) {
        await Bun.sleep(200);
      }
      if ((await Bun.file(`${series}.en.vtt`).text()) !== SUBTITLES) {
        fail("the DASH stream's subtitles were not saved beside it");
      }
      // ffmpeg names a file's streams, and then complains that it was given nothing to do.
      const about = Bun.spawnSync([tools.media.ffmpeg, "-i", `${series}.mp4`]).stderr.toString();
      for (const kind of ["Video:", "Audio:"]) {
        if (!about.includes(kind)) fail(`the DASH stream was saved without ${kind} ${about}`);
      }
      step("a DASH stream, picture and sound apart, is saved with its subtitles beside it");

      // The player is a frame in a frame on another host.
      await saveFound(context, base, {
        url: `${siteUrl}/player/page.html`,
        loaded: (page) =>
          page.frameLocator("iframe").frameLocator("iframe").locator("body[data-loaded]"),
        name: "film.mp4",
        subtitle: "ENG.srt",
      });
      // Named without the site's own name, which the page's title ends with.
      const show = join(downloads, "Video/Mock show");
      if (!existsSync(`${show}.mp4`)) fail("the video file was not saved under its page's title");
      for (let tries = 0; tries < 50 && !existsSync(`${show}.ENG.srt`); tries += 1) {
        await Bun.sleep(200);
      }
      if ((await Bun.file(`${show}.ENG.srt`).text()) !== SUBTITLES) {
        fail("the video file's subtitle was not saved beside it");
      }
      step("a video file in a player's frame is saved from the popup, with its subtitle beside it");

      const pressed = await pressVideoButton(context, base, pageUrl);
      await pressed.getByRole("button", { name: /^(Download|Start) / }).waitFor();
      const shown = await pressed.locator("form").innerText();
      if (!shown.includes("/watch/clip.mp4")) fail(`the video button offers: ${shown}`);
      await pressed.close();
      step("the button on a video opens the window for that video, and stays where it is dragged");
    }

    await takeSomeOfTorrent({ context, worker, address, key, siteUrl, downloads });
    step("of a torrent only the ticked files are saved, whole; its magnet link lists the same");

    const quick = await fetch(`${address}/api/settings`, {
      method: "PATCH",
      headers: asAdmin,
      body: JSON.stringify({ simultaneousDownloads: SIMULTANEOUS.max }),
    });
    if (!quick.ok) fail(`setting how many downloads run at once answered ${quick.status}`);
    const checked = await checkCases({ address, key, siteUrl, downloads });
    step(`${checked} kinds of downloads end as the mock site's page says`);

    const [giver, taker] = await Promise.all([another("giver"), another("taker")]);
    await shareBetween({
      first: giver,
      second: taker,
      siteUrl,
      closeFirst: () => site.stopSharing(),
    });
    step("a Hoard goes on uploading a finished torrent, and another gets all of it from there");

    const secret = readFileSync(join(dataDir, "secret.key"), "utf8").trim();
    for (const secretText of [site.cookieValue, key, temp, secret, ADMIN.password]) {
      if (hoard.output.includes(secretText)) fail("a cookie or key is in the server log");
    }
    step("no cookie or key in the server log");
    note(`server log: ${hoard.output.trim()}`);
  } catch (error) {
    // Redacted before it is cut, so no secret is left half shown.
    for (const { output } of [hoard, ...others]) {
      note(`server log (tail): ${redact(output).slice(-2000)}`);
    }
    note(`fixture saw: ${JSON.stringify(site.seen.slice(-8))}`);
    throw error;
  } finally {
    await context?.close().catch(() => undefined);
    for (const started of [hoard, ...others]) started.kill();
    // A yt-dlp of this run, and what it started, does not stop with a killed Hoard.
    stopYtdlp(workdir);
    // The folder is removed next, so wait for the aria2 that the killed Hoard leaves behind.
    if (!(await waitForAria2Exit(workdir))) stopAria2(workdir);
    await site.close();
    rmSync(shared, { recursive: true, force: true });
  }
};

/** Checks the prerequisites, runs the scenario in a fresh temporary folder, and cleans up. */
const main = async (): Promise<void> => {
  let workdir: string | undefined;
  try {
    const tools = {
      builds: requireBuilds(Bun.argv.includes("--build")),
      chrome: findChrome(),
      aria2: findAria2(),
      media: findMediaTools(),
    };
    workdir = mkdtempSync(join(tmpdir(), "hoard-e2e-"));
    await scenario(workdir, tools);
    console.log("e2e passed");
  } catch (error) {
    console.error(
      `not ok - ${redact(error instanceof E2eFailure ? error.message : String(error))}`,
    );
    process.exitCode = 1;
  } finally {
    if (workdir && Bun.env["HOARD_E2E_KEEP"]) console.log(`kept ${workdir}`);
    else if (workdir) rmSync(workdir, { recursive: true, force: true });
  }
};

await main();
// Nothing the run started may keep it alive after the result is printed.
process.exit();
