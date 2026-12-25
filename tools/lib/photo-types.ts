/* The shapes the photo step reads and writes (tools/photos.ts, tools/medialists.ts).
   `BasePhoto` (the family config's own pictures) is in workspace.ts. */

/** One image a researcher filed, as the build lists it in research/_raw-photos.json. */
export interface RawPhoto {
  branch: string;
  file?: string;
  people?: string[];
  kind?: string;
  caption?: string;
  year?: string | number | null;
  credit?: string;
  page_url?: string;
  rights?: string;
  image_url?: string;
  face_hint?: string;
  identity_confidence?: string;
}

/** A crop as fractions of the (upright) image: [left, top, right, bottom], each 0..1. */
export type CropBox = [number, number, number, number];

/** photos/overrides.json: { "<media id>": PhotoOverride }. Every field replaces the entry's own. */
export interface PhotoOverride {
  /** Leave the image out altogether. */
  skip?: boolean;
  /** Keep it in the manifest but out of the galleries. */
  hidden?: boolean;
  /** The part of the image to use as the portrait. */
  crop?: CropBox;
  /** Whose portrait it is; null takes the portrait away. */
  avatarFor?: string | null;
  precropped?: boolean;
  /** A file added by hand (an id that exists only here needs it). */
  src?: string;
  people?: string[];
  kind?: string;
  caption?: string;
  year?: string;
  credit?: string;
  page_url?: string;
  rights?: string;
}

/** An image on its way through the photo step: a base photo or a researcher's, with its overrides applied. */
export interface PhotoEntry extends PhotoOverride {
  id: string;
  face_hint?: string;
  conf?: string;
}

/** One line of photos/manifest.json (the build turns these into site/data/media.json). */
export interface ManifestEntry {
  id: string;
  /** "p/<hash>.jpg", under the site folder. */
  file: string;
  w: number;
  h: number;
  people: string[];
  kind: string;
  caption: string;
  year?: string;
  credit?: string;
  page_url?: string;
  rights?: string;
  hidden?: 1;
  avatarFor?: string;
  /** "p/a<hash>.jpg": the square portrait cut from this image. */
  avatar?: string;
}
