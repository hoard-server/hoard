import { describe, expect, test } from "bun:test";
import { Effect, type Scope } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story } from "effect/ui/testing";

import { BUILT_IN_CATEGORIES } from "../../../domain/Category.ts";
import { TEST_FILE, TEST_PAGE } from "../../../server/jobs/testKit.testing.ts";
import { TEST_MAGNET, TEST_TORRENT } from "../../../server/torrents/fakeTorrents.testing.ts";
import { readTorrent } from "../../../server/torrents/metainfo.ts";
import {
  AddFormMessage,
  AddFormNoDeps,
  AddJob,
  AddTorrent,
  AddValidation,
  LookUpAddress,
  ReadTorrentFile,
} from "./AddForm.ts";

const role = HtmlLocator.role;
const PROPS = {
  offered: null,
  open: true,
  categories: BUILT_IN_CATEGORIES,
  sortsIntoFolders: true,
};

const story = <E>(program: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program));

describe("Add dialog: the steps", () => {
  test("Continue looks the address up; the answer's name fills the form, the address is kept", () =>
    story(
      Effect.gen(function* () {
        const s = yield* Story.make(AddFormNoDeps, PROPS);
        s.keepPending("disk");
        s.send(AddFormMessage.ChangedField({ name: "url", value: " https://files.example/a.bin " }))
          .send(AddFormMessage.SubmittedAddress())
          .expectExact(LookUpAddress.make({ url: "https://files.example/a.bin" }));
        expect(s.model.looking).toBe(true);
        s.resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({
            url: "https://files.example/a.bin",
            resolved: TEST_FILE,
          }),
        );
        expect(s.model.step).toBe("details");
        s.send(AddFormMessage.SubmittedForm())
          .expectExact(
            AddJob.make({
              url: "https://files.example/a.bin",
              fileName: "file.bin",
              category: "programs",
              engine: "aria2",
              media: null,
            }),
          )
          .resolve(AddJob, AddFormMessage.FailedAddJob({ status: 500, reason: "Down" }));
        // Back keeps the address.
        s.send(AddFormMessage.ClickedBack()).send(AddFormMessage.SubmittedAddress());
        expect(s.model.step).toBe("address");
        s.resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({
            url: "https://files.example/a.bin",
            resolved: TEST_FILE,
          }),
        );
        expect(AddValidation.validate(s.model.form).fields.url.value).toBe(
          "https://files.example/a.bin",
        );
      }),
    ));

  test("a video takes its chosen height and subtitles; a refused lookup stays on step 1", () =>
    story(
      Effect.gen(function* () {
        const url = "https://video.example/watch?v=1";
        const s = yield* Story.make(AddFormNoDeps, PROPS);
        s.keepPending("disk");
        s.send(AddFormMessage.ChangedField({ name: "url", value: url }))
          .send(AddFormMessage.SubmittedAddress())
          .resolve(LookUpAddress, AddFormMessage.FailedLookup({ status: 422, reason: "No." }));
        expect(s.model.step).toBe("address");
        expect(s.model.notice).toEqual({ _tag: "Refused", reason: "No." });
        s.send(AddFormMessage.SubmittedAddress()).resolve(
          LookUpAddress,
          AddFormMessage.SucceededLookup({ url, resolved: TEST_PAGE }),
        );
        s.send(AddFormMessage.ChoseHeight({ height: 2160 }))
          .send(AddFormMessage.ToggledSubtitle({ lang: "en", auto: false }))
          .send(AddFormMessage.SubmittedForm())
          .expectExact(
            AddJob.make({
              url,
              fileName: "A concert",
              category: "video",
              engine: "ytdlp",
              media: { kind: "video", maxHeight: 2160, subtitles: [{ lang: "en", auto: false }] },
            }),
          )
          .resolve(AddJob, AddFormMessage.FailedAddJob({ status: 500, reason: "Down" }));
      }),
    ));

  test("the category follows the name until one is chosen; a new lookup starts afresh", () =>
    story(
      Effect.gen(function* () {
        const s = yield* Story.make(AddFormNoDeps, PROPS);
        s.keepPending("disk");
        const url = "https://files.example/a.bin";
        const found = AddFormMessage.SucceededLookup({ url, resolved: TEST_FILE });
        const job = { url, fileName: "a.iso", engine: "aria2", media: null } as const;
        const failed = AddFormMessage.FailedAddJob({ status: 500, reason: "Down" });
        s.send(AddFormMessage.ChangedField({ name: "url", value: url }))
          .send(AddFormMessage.SubmittedAddress())
          .resolve(LookUpAddress, found)
          .send(AddFormMessage.ChangedField({ name: "fileName", value: "a.iso" }))
          .send(AddFormMessage.SubmittedForm())
          .expectExact(AddJob.make({ ...job, category: "compressed" }))
          .resolve(AddJob, failed)
          .send(AddFormMessage.ChoseCategory({ category: "video" }))
          .send(AddFormMessage.SubmittedForm())
          .expectExact(AddJob.make({ ...job, category: "video" }))
          .resolve(AddJob, failed)
          .send(AddFormMessage.ClickedBack())
          .send(AddFormMessage.SubmittedAddress())
          .resolve(LookUpAddress, found);
        expect(s.model.category).toBeNull();
      }),
    ));
});

describe("Add dialog: the room on the disk", () => {
  test("warns when the chosen quality does not fit, and still lets it be added", () =>
    story(
      Effect.gen(function* () {
        const url = "https://video.example/watch?v=1";
        const s = yield* HtmlScene.make(AddFormNoDeps, PROPS);
        const space = Locator.attr("data-space");
        const warning = Locator.attr("data-space", "low");
        s.loaded("disk", { freeBytes: 300_000_000, totalBytes: 1_000_000_000 });
        s.type(role("textbox", { name: "Address or magnet link" }), url);
        s.click(role("button", { name: "Continue" }));
        s.resolve(LookUpAddress, AddFormMessage.SucceededLookup({ url, resolved: TEST_PAGE }));
        s.expect(warning).toHaveText(
          "Not enough space: this needs about 420 MB, and the server has 300 MB free.",
        );
        s.expect(role("button", { name: "Download 1080p MP4" })).toHaveAttribute("disabled", false);
        s.click(role("radio", { name: /^720p/ }));
        s.expect(warning).toBeAbsent();
        s.expect(space).toHaveText("Needs about 210 MB · 300 MB free on the server");
        // Its size is not known, so nothing can be said of whether it fits.
        s.click(role("radio", { name: /^480p/ }));
        s.expect(space).toHaveText("Size unknown · 300 MB free on the server");
        s.loaded("disk", { freeBytes: null, totalBytes: null });
        s.expect(space).toBeAbsent();
      }),
    ));
});

describe("Add dialog: a torrent", () => {
  const info = readTorrent(TEST_TORRENT);
  const offer = { info, metainfo: Buffer.from(TEST_TORRENT).toString("base64") };
  const file = new File([Buffer.from(TEST_TORRENT)], "series.torrent");
  const dropped = Locator.className("torrent-drop");
  const field = role("textbox", { name: "Address or magnet link" });
  const press = (name: string) => role("button", { name });

  test("a chosen file leads to its files, and only the ticked ones are sent", () =>
    story(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AddFormNoDeps, PROPS);
        s.loaded("disk", { freeBytes: 500_000, totalBytes: 1_000_000 });
        s.change(Locator.inside(dropped, Locator.tag("input")), { files: [file] });
        s.expectExact(ReadTorrentFile.make({ file }));
        s.resolve(
          ReadTorrentFile,
          AddFormMessage.FoundTorrent({ source: "series.torrent", offer }),
        );
        s.expect(role("heading", { name: "Download torrent" })).toExist();
        s.expect(Locator.attr("data-address")).toHaveText("series.torrent");
        s.expect(Locator.attr("data-chosen")).toHaveText("4 of 4 files · 703 KB");
        s.expect(Locator.attr("data-saved-as")).toHaveText("Saved as the folder Video/A series");
        s.expect(Locator.attr("data-space", "low")).toExist();
        s.click(role("checkbox", { name: "Episode 1.mkv" }));
        s.expect(Locator.attr("data-chosen")).toHaveText("3 of 4 files · 303 KB");
        s.expect(Locator.attr("data-space")).toHaveText(
          "Needs about 303 KB · 500 KB free on the server",
        );
        s.click(press("Download 303 KB"));
        s.expectExact(
          AddTorrent.make({
            source: { metainfo: offer.metainfo },
            files: [2, 3, 4],
            category: "video",
          }),
        );
        s.resolve(AddTorrent, AddFormMessage.FailedAddJob({ status: 409, reason: "Is there." }));
        s.expect(Locator.text("Is there.")).toExist();
        // Nothing ticked, nothing to download.
        s.click(role("checkbox", { name: "All files" }));
        s.click(role("checkbox", { name: "All files" }));
        s.expect(press("Choose a file")).toHaveAttribute("disabled", "");
        s.click(press("Back"));
        s.expect(field).toExist();
      }),
    ));

  test("where it is saved is not told while its category's folder is not known", () =>
    story(
      Effect.gen(function* () {
        for (const [sortsIntoFolders, told] of [
          [true, null],
          [false, "Saved as the folder A series"],
        ] as const) {
          const props = { ...PROPS, categories: null, sortsIntoFolders };
          const s = yield* HtmlScene.make(AddFormNoDeps, props);
          s.keepPending("disk");
          s.change(Locator.inside(dropped, Locator.tag("input")), { files: [file] });
          s.resolve(ReadTorrentFile, AddFormMessage.FoundTorrent({ source: file.name, offer }));
          const saved = s.expect(Locator.attr("data-saved-as"));
          if (told === null) saved.toBeAbsent();
          else saved.toHaveText(told);
        }
      }),
    ));

  test("a downloaded torrent that is opened ends what was being looked up before", () =>
    story(
      Effect.gen(function* () {
        const offered = { id: "j1", source: "series.torrent", offer };
        const s = yield* Story.make(AddFormNoDeps, { ...PROPS, offered });
        s.keepPending("disk");
        s.send(AddFormMessage.ChangedField({ name: "url", value: "https://files.example/a.bin" }))
          .send(AddFormMessage.SubmittedAddress())
          .keepPending(LookUpAddress);
        s.send(AddFormMessage.OpenedOffer());
        expect(s.interrupted.map(({ name }) => name)).toEqual(["downloads/LookUpAddress"]);
        expect(s.model.torrent?.source).toBe("series.torrent");

        const other = yield* Story.make(AddFormNoDeps, { ...PROPS, offered });
        other.keepPending("disk");
        other.send(AddFormMessage.ChoseFiles({ files: [file] })).keepPending(ReadTorrentFile);
        other.send(AddFormMessage.OpenedOffer());
        expect(other.interrupted.map(({ name }) => name)).toEqual(["downloads/ReadTorrentFile"]);
      }),
    ));

  test("a file dropped on the dialog is read on step 1 only", () =>
    story(
      Effect.gen(function* () {
        const s = yield* Story.make(AddFormNoDeps, PROPS);
        s.keepPending("disk");
        s.send(AddFormMessage.DraggedIn());
        expect(s.model.over).toBe(true);
        s.send(AddFormMessage.ChoseFiles({ files: [file] }));
        expect(s.model.over).toBe(false);
        s.resolve(ReadTorrentFile, AddFormMessage.FoundTorrent({ source: file.name, offer }));
        s.send(AddFormMessage.ChoseFiles({ files: [file] }));
        expect(s.model.looking).toBe(false);
      }),
    ));

  test("asking for a magnet link's files can be stopped, or cut short to take them all", () =>
    story(
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AddFormNoDeps, PROPS);
        s.keepPending("disk");
        const all = AddTorrent.make({
          source: { magnet: TEST_MAGNET },
          files: null,
          category: null,
        });
        s.type(field, TEST_MAGNET);
        s.click(press("Continue")).keepPending(LookUpAddress);
        s.expect(Locator.attr("data-magnet-wait")).toExist();
        s.expect(dropped).toBeAbsent();
        s.click(press("Cancel"));
        expect(s.interrupted.map(({ name }) => name)).toEqual(["downloads/LookUpAddress"]);
        s.expect(dropped).toExist();
        s.expect(field).toHaveValue(TEST_MAGNET);
        s.click(press("Continue")).keepPending(LookUpAddress);
        s.click(press("Take every file now"));
        s.expectExact(all);
        s.resolve(AddTorrent, AddFormMessage.FailedAddJob({ status: 500, reason: "Down." }));
        s.click(press("Continue"));
        s.resolve(LookUpAddress, AddFormMessage.FailedLookup({ status: 424, reason: "" }));
        s.expect(role("status")).toHaveText(/Nobody has sent the list of files yet\./);
        s.expect(press("Ask again")).toExist();
        s.click(press("Take every file"));
        s.expectExact(all);
        s.resolve(AddTorrent, AddFormMessage.FailedAddJob({ status: 500, reason: "Down." }));
      }),
    ));
});
