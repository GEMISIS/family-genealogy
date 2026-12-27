/** Which square of a picture is its portrait. In a file of its own: the API asks it too, and may not load what cuts one (core/images.ts). */
import type { Crop } from '../ports';

/** The square a portrait is cut from: the one asked for, kept inside the picture; by default the middle. */
export function squareIn(width: number, height: number, crop?: Crop): Crop {
  const side = Math.min(width, height);
  const whole = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
  if (!crop || !whole(crop.x) || !whole(crop.y) || !whole(crop.size)) return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), size: side };
  const size = Math.max(16, Math.min(side, Math.round(crop.size)));
  return { x: Math.max(0, Math.min(width - size, Math.round(crop.x))), y: Math.max(0, Math.min(height - size, Math.round(crop.y))), size };
}
