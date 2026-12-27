/* A member's own story (api mode only): the shapes the API answers with and the typed calls.

   The shapes are those of services/api/src/core/story.ts (`Story`, `StoryEvent`, `StoryPicture`) and
   `Crop` of services/api/src/ports.ts; the routes are those of services/api/src/routes/setup.ts
   (`/api/me/story*`, `/api/story/pictures/{id}/file`). Everything here is about the member's own person
   and needs a settled identity.

   A picture travels in three steps: `POST /api/uploads` (the API answers with a signed PUT that fixes the
   type and the exact size), the file itself straight to storage, then `POST /api/me/story/pictures` with
   the upload's id. The image function re-encodes it there (upright, metadata dropped, at most
   `STORED_MAX` pixels a side, JPEG) and cuts the square portrait; the upload is deleted. */
import { api, enc } from './store.ts';
import { yearIn } from './year.ts';
import type { StoreError, UploadTicket } from './types.ts';

/** The kinds a member may add. A residence is a place lived in (it has its own section on the page). */
export type StoryEventKind = 'residence' | 'birth' | 'baptism' | 'work' | 'military' | 'migration' | 'marriage' | 'other';
/** Who can see an entry. `pending`: the member and the administrators only, until an administrator approves it. */
export type StoryReview = 'pending' | 'approved';
/** What became of the contribution an entry was sent with: `pending` (waiting), `approved`, or `declined`
    (changing a declined entry sends it again: it then reads `pending`). */
export type StoryStatus = 'pending' | 'approved' | 'declined';
export type StoryMode = 'approve-first' | 'publish-then-review';

export interface StoryEvent {
  id: string;
  kind: StoryEventKind | string;
  /** The date as written ("about 1998", "3 May 2001"); '' when only years were given. */
  date: string;
  year: number | null;
  /** The last year of a stay or a spell of work. */
  endYear: number | null;
  /** The town, as written. */
  place: string;
  text: string;
  review: StoryReview;
  status: StoryStatus;
  /** A change asked for to an entry the family sees waits to be agreed to: until then it stays as it is. */
  waiting?: true;
}

/** The square a portrait is cut from, in pixels of the stored (re-encoded) picture: `x`, `y` its top left corner, `size` its side. */
export interface Crop {
  x: number;
  y: number;
  size: number;
}

export interface StoryPicture {
  id: string;
  /** Where the picture and its square portrait are fetched: a redirect to a five-minute signed link. */
  url: string;
  avatarUrl: string;
  /** The stored picture's size in pixels (the units of `crop`). */
  width: number | null;
  height: number | null;
  caption: string;
  /** When it was taken, as written. */
  takenDate: string;
  takenYear: number | null;
  place: string;
  /** Who is in it (ids from the tree; the member is always one of them). */
  people: string[];
  profile: boolean;
  crop: Crop | null;
  review: StoryReview;
  status: StoryStatus;
  /** A change asked for to an entry the family sees waits to be agreed to: until then it stays as it is. */
  waiting?: true;
}

/** The member's newest contribution (the one waiting, when one is): what the administrators decide. An entry
    says what became of its own contribution in `status`; the administrator's note is carried here only. */
export interface StoryContribution {
  id: string;
  /** pending, approved or declined. */
  status: string;
  /** The administrator's note; '' when there is none. */
  note: string;
}

export interface Story {
  personId: string;
  events: StoryEvent[];
  pictures: StoryPicture[];
  contribution: StoryContribution | null;
  mode: StoryMode;
}

/** `POST|PATCH /api/me/story/events`. null empties a field (on a change); `fromYear` and `toYear` are whole years from 1850 to this year.
    A PATCH of an entry the family does not see yet sends the changed one in its place, under a new id, with
    whatever else is waiting; one of an entry the family sees goes by the rules of the page (`Changed.waiting`). */
export interface StoryEventInput {
  kind: StoryEventKind;
  date?: string | null;
  fromYear?: number | null;
  toYear?: number | null;
  place?: string | null;
  text?: string | null;
}

/** `PATCH /api/me/story/pictures/{id}`: a new `crop` cuts the portrait again. The same goes for it as for an entry (above). */
export interface StoryPicturePatch {
  takenDate?: string | null;
  place?: string | null;
  caption?: string | null;
  people?: string[];
  profile?: boolean;
  crop?: Crop;
}

/** `POST /api/me/story/pictures`. */
export interface StoryPictureInput extends StoryPicturePatch {
  uploadId: string;
}

/** What became of a change or a removal. `waiting`: it (or a part of it) waits for an administrator, and what the family sees stays as it was. */
export interface Changed { waiting: boolean }

export const storyApi = {
  get: (): Promise<Story> => api<Story>('GET', '/api/me/story'),
  addEvent: (body: StoryEventInput): Promise<StoryEvent> => api<{ event: StoryEvent }>('POST', '/api/me/story/events', body).then((j) => j.event),
  updateEvent: (id: string, body: StoryEventInput): Promise<Changed & { event: StoryEvent }> => api('PATCH', '/api/me/story/events/' + enc(id), body),
  removeEvent: (id: string): Promise<Changed> => api('DELETE', '/api/me/story/events/' + enc(id)),
  addPicture: (body: StoryPictureInput): Promise<StoryPicture> => api<{ picture: StoryPicture }>('POST', '/api/me/story/pictures', body).then((j) => j.picture),
  updatePicture: (id: string, body: StoryPicturePatch): Promise<Changed & { picture: StoryPicture }> => api('PATCH', '/api/me/story/pictures/' + enc(id), body),
  removePicture: (id: string): Promise<Changed> => api('DELETE', '/api/me/story/pictures/' + enc(id)),
};

/* The address a picture is shown from (the `src` of an <img>): the API answers with a redirect to a signed
   link. `fresh` is a number that changes when the portrait has been cut again, so the browser asks anew. */
export function pictureSrc(id: string, o?: { avatar?: boolean; fresh?: number }): string {
  const q: string[] = [];
  if (o && o.avatar) q.push('avatar=1');
  if (o && o.fresh) q.push('v=' + o.fresh);
  return '/api/story/pictures/' + enc(id) + '/file' + (q.length ? '?' + q.join('&') : '');
}

/* ---------- choosing a picture: what is refused before anything is sent ---------- */

/** The cap of `POST /api/uploads` (services/api/src/core/uploads.ts, MAX_UPLOAD_BYTES). */
export const PICTURE_MAX_BYTES = 15 * 1024 * 1024;
/** The longest side of a stored picture (services/api/src/core/images.ts, IMAGE_MAX). */
export const STORED_MAX = 2400;
/** What a file input for a picture accepts. */
export const PICTURE_ACCEPT = 'image/jpeg,image/png';
/** Said for anything that is not a JPEG or a PNG, before upload and when the API answers `not_an_image`. */
export const PICTURE_REFUSAL = 'Choose a JPEG or PNG picture. HEIC pictures (the iPhone default) cannot be read here: export or share the picture as JPEG first.';

export function megabytes(bytes: number): string { return (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0) + ' MB'; }

/** Why this file cannot be a picture here; '' when it can be sent. Checked before anything is uploaded. */
export function pictureProblem(file: File): string {
  const type = file.type.toLowerCase();
  /* a HEIC file often comes with no type at all, so its name is looked at too */
  if (/\.hei[cf]s?$/i.test(file.name) || /^image\/hei[cf]/.test(type) || (type !== 'image/jpeg' && type !== 'image/png')) return PICTURE_REFUSAL;
  if (!file.size) return 'That file is empty. Choose another picture.';
  if (file.size > PICTURE_MAX_BYTES) return 'That picture is ' + megabytes(file.size) + '; the limit is ' + megabytes(PICTURE_MAX_BYTES) + '. Choose a smaller copy of it.';
  return '';
}

/* A place that reads like a street address (the test of services/api/src/core/story.ts, `looksLikeStreetAddress`):
   kept with the other rules for places, in place-text.ts */
export { looksLikeStreetAddress } from './place-text.ts';

/* the year read out of a date as written (year.ts; the API's is services/api/src/db/records.ts, `yearIn`) */
export { yearIn };

/* ---------- sending a picture, with its progress ---------- */

function fail(status: number, code: string, message: string): StoreError { return Object.assign(new Error(message), { status, code }); }

export interface PictureSending {
  /** The upload's id, for `POST /api/me/story/pictures`. */
  done: Promise<string>;
  /** Stops the transfer; `done` then rejects with the code `cancelled`. */
  cancel(): void;
}

/* One picture to storage: `POST /api/uploads`, then the file straight to the signed address. The file never
   passes through the API, and storage is another origin, so no cookies go with it. `progress` is called with
   the part sent so far, 0 to 1. */
export function sendPicture(file: File, progress: (part: number) => void): PictureSending {
  let xhr: XMLHttpRequest | null = null, stopped = false;
  const done = api<{ upload: UploadTicket }>('POST', '/api/uploads', { name: file.name, type: file.type, size: file.size }).then((j) => new Promise<string>((resolve, reject) => {
    const up = j.upload;
    if (stopped) { reject(fail(0, 'cancelled', 'The picture was not sent.')); return; }
    const x = xhr = new XMLHttpRequest();
    x.open(up.method || 'PUT', up.url);
    const headers = up.headers || {};
    Object.keys(headers).forEach((k) => { x.setRequestHeader(k, headers[k]); });
    x.upload.addEventListener('progress', (e) => { if (e.lengthComputable && e.total) progress(Math.min(1, e.loaded / e.total)); });
    x.addEventListener('load', () => {
      if (x.status >= 200 && x.status < 300) { progress(1); resolve(up.id); }
      else reject(fail(x.status, 'upload_failed', 'The picture could not be stored (' + x.status + '). Try again.'));
    });
    x.addEventListener('error', () => { reject(fail(0, 'network', 'The picture could not be sent. Check your connection and try again.')); });
    x.addEventListener('abort', () => { reject(fail(0, 'cancelled', 'The picture was not sent.')); });
    x.send(file);
  }));
  return { done, cancel: () => { stopped = true; if (xhr) xhr.abort(); } };
}
