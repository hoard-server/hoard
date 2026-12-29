import { plainName } from "../../domain/fileName.ts";

/** Longest name kept, in UTF-8 bytes. Leaves room for ` (9999)` and `.aria2`. */
const MAX_BYTES = 200;

/**
 * The same for disks that take shorter names than the usual 255 bytes, such as
 * an encrypted share with its 143.
 */
export const SHORT_NAME_BYTES = 120;

/** Names Windows keeps for devices, whatever their extension. */
const DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\s*(?:\.|$))/i;

const encoder = new TextEncoder();

/** Splits `name.ext`; an extension is at most 16 characters. */
const splitExtension = (name: string): readonly [stem: string, extension: string] => {
  const extension = /(?<=.)\.[^.]{1,16}$/.exec(name)?.[0] ?? "";
  return [name.slice(0, name.length - extension.length), extension];
};

/** Cuts the stem, on a character boundary, until the name fits. */
const truncate = (name: string, maxBytes: number): string => {
  if (encoder.encode(name).length <= maxBytes) return name;
  const [stem, extension] = splitExtension(name);
  let room = maxBytes - encoder.encode(extension).length;
  let kept = "";
  for (const character of stem) {
    room -= encoder.encode(character).length;
    if (room < 0) break;
    kept += character;
  }
  return kept + extension;
};

/**
 * Turns any string into a plain, visible file name that stays in its folder,
 * or `null` when nothing is left of it. Windows can show and open it too, as
 * the download folder may be shared.
 *
 * @param maxBytes - Longest name to keep, in UTF-8 bytes.
 */
export const sanitizeFileName = (raw: string, maxBytes: number = MAX_BYTES): string | null => {
  const clean = plainName(raw);
  const fit = (text: string) => truncate(text, maxBytes).replace(/[.\s]+$/, "");
  let name = fit(clean);
  // Of the name as it ends up: cutting it can leave a device's name.
  if (DEVICE.test(name)) name = fit(`_${name}`);
  return name === "" ? null : name;
};

/** `name (n).ext`, for a name that is already taken. */
export const numberedFileName = (name: string, n: number): string => {
  const [stem, extension] = splitExtension(name);
  return `${stem} (${n})${extension}`;
};
