/* The names a picture's file may have: one rule, read by the data build (tools/build.ts), the API (the address
   /api/media/file/<name>), the image function, the local server and scripts/publish-data.ts, so that a name one of
   them takes is never one another passes over. A name is part of an address and of a key in the bucket. */
const NAME = '[a-z0-9][a-z0-9_-]{0,63}\\.jpg';

export const MEDIA_NAME_RE = new RegExp(`^${NAME}$`);
/** A picture's key in the data bucket; the group is its file name. */
export const MEDIA_KEY_RE = new RegExp(`^media/(${NAME})$`);
/** The rule in words, for whoever has a file to rename. */
export const MEDIA_NAME_RULE = 'a name is lower-case letters, digits, "-" and "_" (the first a letter or a digit), at most 64 of them, then ".jpg"';
