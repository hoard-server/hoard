import { join } from "node:path";

/** The subtitle file that the mock videos come with. */
export const SUBTITLES = "WEBVTT\n\n00:00.000 --> 00:02.000\nHello\n";

/** Runs ffmpeg in `folder`; its message is the error when it fails. */
const ffmpegIn = async (
  ffmpeg: string,
  folder: string,
  args: ReadonlyArray<string>,
  signal: AbortSignal | undefined,
) => {
  const child = Bun.spawn([ffmpeg, "-y", "-loglevel", "error", ...args], {
    cwd: folder,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
    ...(signal ? { signal } : {}),
  });
  const said = await new Response(child.stderr).text();
  if ((await child.exited) !== 0) throw new Error(`ffmpeg could not make the videos: ${said}`);
};

/**
 * Makes the mock videos in `folder`: `clip.mp4` (three seconds), the same clip
 * as an HLS stream (`master.m3u8`) and as a DASH stream (`film.mpd`, picture and
 * sound apart), and `film.mp4`, the clip made as large as a film. No ffmpeg is
 * left running when it ends, also when it fails or `signal` stops it.
 */
export const makeMedia = async (
  ffmpeg: string,
  folder: string,
  signal?: AbortSignal,
): Promise<void> => {
  const run = (args: ReadonlyArray<string>) => ffmpegIn(ffmpeg, folder, args, signal);
  await run([
    ...["-f", "lavfi", "-i", "testsrc=duration=3:size=320x240:rate=25"],
    ...["-f", "lavfi", "-i", "sine=duration=3"],
    ...["-c:v", "libx264", "-c:a", "aac", "-shortest", "clip.mp4"],
  ]);
  const cuts = await Promise.allSettled([
    run([
      ...["-i", "clip.mp4", "-c", "copy", "-f", "hls", "-hls_time", "1", "-hls_list_size", "0"],
      ...["-master_pl_name", "master.m3u8", "quality.m3u8"],
    ]),
    run([...["-i", "clip.mp4", "-c", "copy", "-f", "dash", "-seg_duration", "1", "film.mpd"]]),
  ]);
  for (const cut of cuts) if (cut.status === "rejected") throw cut.reason;
  // MP4 allows an empty box at its end. A small file would pass for a preview.
  const padding = Buffer.alloc(1_500_000);
  padding.writeUInt32BE(padding.length, 0);
  padding.write("free", 4, "latin1");
  const clip = await Bun.file(join(folder, "clip.mp4")).arrayBuffer();
  await Bun.write(join(folder, "film.mp4"), new Blob([clip, padding]));
};
