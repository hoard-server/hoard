import { describe, expect, test } from "bun:test";

import type { Removal } from "../components/model.ts";
import { removalWords } from "./RemoveDialog.ts";

const removal = (fields: Partial<Removal>): Removal => ({
  ids: ["a"],
  names: ["a.iso"],
  finishedIds: [],
  unfinishedIds: [],
  includeUnfinished: false,
  scope: "row",
  deleteFiles: false,
  ...fields,
});

describe("one row", () => {
  test("unfinished: it stops, and no box is offered", () => {
    expect(removalWords(removal({ unfinishedIds: ["a"] }))).toEqual({
      title: "Remove this download?",
      text: "a.iso is stopped and leaves the list. Its partly downloaded file is deleted.",
      confirm: "Remove download",
      deleteFiles: null,
      includeUnfinished: null,
      many: false,
    });
  });

  test("failed: nothing is left to stop, and its partial file goes", () => {
    expect(removalWords(removal({})).text).toBe(
      "a.iso leaves the list. Its partly downloaded file is deleted.",
    );
  });

  test("finished: it leaves the list, and the box offers its file", () => {
    const words = removalWords(removal({ finishedIds: ["a"] }));
    expect(words.text).toBe("a.iso leaves the list.");
    expect(words.deleteFiles).toBe("Also delete the file from the server");
  });
});

describe("Clear list", () => {
  const all = {
    ids: ["a", "b", "c", "d"],
    names: ["a", "b", "c", "d"],
    finishedIds: ["a", "b"],
    unfinishedIds: ["d"],
    scope: "view",
  } as const;

  test("leaves the unfinished ones, and says what goes and what stays", () => {
    expect(removalWords(removal(all))).toEqual({
      title: "Clear the list?",
      text: "3 downloads leave the list: 2 finished and 1 failed. 1 unfinished one stays. Finished files stay on the server. Partly downloaded files are deleted.",
      confirm: "Clear list",
      deleteFiles: "Also delete the finished files from the server",
      includeUnfinished:
        "Include the unfinished download (it is stopped and its partly downloaded file deleted)",
      many: true,
    });
  });

  test("with the boxes ticked it takes everything, and no file stays", () => {
    const words = removalWords(removal({ ...all, includeUnfinished: true, deleteFiles: true }));
    expect(words.text).toBe(
      "4 downloads leave the list: 2 finished, 1 failed, and 1 unfinished. The unfinished one is stopped. Partly downloaded files are deleted.",
    );
  });

  test("with only unfinished ones nothing goes until the box is ticked", () => {
    const only = removal({
      ids: ["a", "b"],
      names: ["a", "b"],
      unfinishedIds: ["a", "b"],
      scope: "view",
    });
    expect(removalWords(only).text).toBe(
      "Nothing here is finished or failed. 2 unfinished ones stay.",
    );
    expect(removalWords(only).includeUnfinished).toBe(
      "Include unfinished downloads (2 are stopped and their partly downloaded files deleted)",
    );
    expect(removalWords(only).deleteFiles).toBeNull();
  });

  test("without unfinished ones there is no box for them", () => {
    expect(
      removalWords(removal({ finishedIds: ["a"], scope: "view" })).includeUnfinished,
    ).toBeNull();
  });
});

test("Remove selected takes what is selected, unfinished ones too, without asking for them", () => {
  const words = removalWords(
    removal({
      ids: ["a", "b"],
      names: ["a", "b"],
      unfinishedIds: ["a", "b"],
      scope: "selected",
    }),
  );
  expect(words.title).toBe("Remove 2 selected downloads?");
  expect(words.text).toBe(
    "2 downloads leave the list: 2 unfinished. The unfinished ones are stopped. Partly downloaded files are deleted.",
  );
  expect(words.confirm).toBe("Remove 2 downloads");
  expect(words.includeUnfinished).toBeNull();
  expect(words.deleteFiles).toBeNull();
});
