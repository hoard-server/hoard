import { expect, test } from "bun:test";

import { DEFAULT_CAPTURE_RULES, isVideoPage } from "./captureMatch.ts";

const is = (url: string) => isVideoPage(DEFAULT_CAPTURE_RULES.pageSites, url);

test("a page of a video site is told from its lists", () => {
  for (const url of [
    "https://www.youtube.com/watch?v=abc",
    "https://m.youtube.com/shorts/abc",
    "https://youtu.be/abc",
    "https://x.com/someone/status/123",
    "https://www.instagram.com/reel/abc/",
    "https://www.facebook.com/watch/?v=1",
    "https://vimeo.com/channels/staffpicks/123",
    "https://www.twitch.tv/someone",
    "https://soundcloud.com/someone/a-song",
  ]) {
    expect([url, is(url)]).toEqual([url, true]);
  }
  for (const url of [
    "https://www.youtube.com/",
    "https://www.youtube.com/feed/subscriptions",
    "https://www.youtube.com/results?search_query=a",
    "https://x.com/home",
    "https://www.twitch.tv/directory/all",
    "https://soundcloud.com/",
    "https://films.example/watch/7",
    "about:blank",
  ]) {
    expect([url, is(url)]).toEqual([url, false]);
  }
});
