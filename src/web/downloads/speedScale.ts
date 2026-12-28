/** The numbers behind the speed graph: its scale and its points. Pure, apart from drawing. */

/** Steps a scale may end on, in one unit of bytes. */
const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1024] as const;

/** The least a scale ends on, so a stalled download is not drawn as noise. */
const LEAST = 1024;

/**
 * Where the scale ends for a highest value of `value` bytes per second: the
 * next round number in the unit it reads in, such as 5 MiB/s for 3.2 MiB/s.
 */
export const scaleEnd = (value: number): number => {
  const highest = Math.max(value, LEAST);
  const unit = 1024 ** Math.floor(Math.log2(highest) / 10);
  const step = STEPS.find((one) => one * unit >= highest) ?? 1024;
  return step * unit;
};

/** The point under `x`, for a plot from `left` that is `width` wide; `null` with nothing to show. */
export const indexAt = (x: number, left: number, width: number, count: number): number | null =>
  count === 0 || width <= 0
    ? null
    : Math.min(count - 1, Math.max(0, Math.round(((x - left) / width) * (count - 1))));

/** Where point `index` of `count` lies along the plot, from 0 to 1. */
export const placeOf = (index: number, count: number): number =>
  count <= 1 ? 1 : index / (count - 1);
