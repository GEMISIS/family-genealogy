/**
 * Attachments: scans and photographs a relative sends with a suggestion or with a report on a
 * "Help wanted" action.
 *
 * The browser never sends a file through the API. `create` hands back a presigned PUT into the
 * quarantine prefix of the private data bucket (`uploads/quarantine/<id>.<ext>`), with the content
 * type and the exact size signed into it; the file is then named by its upload id when the
 * suggestion is sent.
 *
 * When the suggestion is sent (`claim`) every file leaves quarantine for `uploads/attached/<id>.<ext>`:
 * a picture (JPEG, PNG, TIFF) is rewritten there by the image function without any of its metadata
 * (camera, capture time, GPS position: core/images.ts `stripMetadata`; same pixels, same size, same
 * format, turned upright), and the original is deleted in every stored version. A picture that
 * cannot be rewritten is not attached at all: the suggestion is refused with a message that says so,
 * and the original is deleted. Other files (PDF) are moved as they are. So the bytes a phone sent,
 * with the position of the place it was taken, are kept nowhere once the suggestion exists; the
 * quarantine prefix holds only uploads nobody has used yet, and expires them within days.
 *
 * Nothing uploaded is ever served from the site's origin: `fileUrl` answers with a short-lived
 * presigned link that forces a download. Until the suggestion is approved only the uploader and
 * admins may fetch a file; on approval it is copied to `uploads/approved/<suggestion>/` and any
 * signed-in relative may fetch that copy, and only that copy. A picture is copied only once it has
 * been rewritten: one still in quarantine (attached before this rewriting existed) is rewritten at
 * approval, and if that fails it is not copied and stays visible to its uploader and admins only.
 *
 * An assistant has no browser to upload with: it names a file by its web address, and `fetch` puts what is
 * there into the same quarantine, as an upload of the member it works for. From then on it is one, and
 * everything above holds for it. What it is is read from the bytes; what fetches it is ports.ts `WebFetcher`.
 *
 * Rows of `fh.attachment`. An upload attached to nothing is forgotten after two days (`expires_at`).
 */
import { randomBytes } from 'node:crypto';
import type { Db, Queryable, Row } from '../db/types';
import type { BlobStore, ImageProcessor, KV, WebFetcher } from '../ports';
import { ImageError, WebFetchError } from '../ports';
import { noteWebFetch } from './audit';
import { allowToday } from './rate';
import { SuggestionError } from './suggestions';
import type { Attachment, SessionUser } from './types';
import { asText, isId, isPlainObject } from './validate';
import { WAITING_LIMITS } from './waiting';
import { FETCH_MS, fetchRefusal, fileTypeOf, inTime, notAFile } from './web-files';

/** What may be attached: photographs, and the formats archives hand out for scans (TIFF, PDF). */
export const UPLOAD_TYPES: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/tiff': 'tif', 'application/pdf': 'pdf' };
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const UPLOADS_PER_DAY = 30;
export const MAX_ATTACHMENTS = 10;
/** The attachment types that are pictures: rewritten without metadata before anyone else can fetch them. PDF is not. */
export const ATTACHMENT_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/tiff']);
export const QUARANTINE_PREFIX = 'uploads/quarantine/';
/** Files of sent suggestions: clean copies of pictures, PDFs as they came. */
export const ATTACHED_PREFIX = 'uploads/attached/';
const UPLOAD_URL_SECONDS = 600;
/** Within the quarantine lifecycle rule (infra/lib/storage.ts, 3 days): a row never outlives its file. */
const UNATTACHED_DAYS = 2;

export interface UploadRecord {
  id: string;
  key: string;
  approvedKey: string | null;
  name: string;
  contentType: string;
  size: number;
  by: string;
  status: 'new' | 'attached' | 'approved' | 'rejected';
  suggestionId: string | null;
  hidden: boolean;
}

interface UploadRow extends Row {
  id: string;
  s3_key: string;
  approved_s3_key: string | null;
  name: string;
  content_type: string;
  bytes: number | string;
  uploaded_by: string;
  status: UploadRecord['status'];
  suggestion_id: string | null;
  expires_at: Date | string | null;
  hidden_at: Date | string | null;
}

const recordOf = (r: UploadRow): UploadRecord => ({ id: r.id, key: r.s3_key, approvedKey: r.approved_s3_key, name: r.name, contentType: r.content_type, size: Number(r.bytes), by: r.uploaded_by, status: r.status, suggestionId: r.suggestion_id, hidden: r.hidden_at !== null });

export interface UploadTicket {
  id: string;
  /** Where the browser sends the file: `PUT` with exactly these headers and exactly `size` bytes. */
  url: string;
  method: 'PUT';
  headers: Record<string, string>;
  name: string;
  type: string;
  size: number;
  /** Seconds the URL works for. */
  expiresIn: number;
}

/** A file to be fetched. `name`: what a scan is, in a few words (it becomes its file name). `scan`: it goes with a suggestion, as an attachment (a PDF is welcome); otherwise it is to be a picture of the gallery. */
export interface WebFileAsked {
  url: string;
  name: string;
  scan: boolean;
}
/** Why one of them cannot be taken: its place in the list, and words that say how to put it right. */
export interface WebFileFault {
  index: number;
  code: string;
  message: string;
}

export interface UploadService {
  /** Throws SuggestionError: 400 invalid_upload, 413 too_large, 429 too_many_uploads. */
  create(user: SessionUser, body: unknown): Promise<UploadTicket>;
  /**
   * Checks the upload ids a suggestion names: each must be the caller's own, attached to nothing, and
   * really uploaded at the agreed size. Throws SuggestionError(400 invalid_attachment).
   */
  claim(user: SessionUser, ids: unknown): Promise<Attachment[]>;
  /**
   * Fetches files from the open web as uploads of `user`, all of them or none: `ids` in the order asked, or what
   * is wrong with which. Each counts as one of the day's uploads, whatever comes of it. A scan has left
   * quarantine already (`claim` finds it done), so that one that cannot be read is known before anything is
   * sent. Every address asked is in the change log, whatever comes of it: who for, the host alone, and the outcome
   * ('fetched', or the code of the fault). `until` (`Date.now`): when the last of them has to be ready. Throws SuggestionError: 429
   * too_many_uploads, 503 unavailable.
   */
  fetch(user: SessionUser, files: readonly WebFileAsked[], until: number): Promise<{ ids: string[] } | { faults: WebFileFault[] }>;
  /** Deletes uploads of `user` that were attached to nothing after all, and their files. Never throws. */
  forget(user: SessionUser, ids: readonly string[]): Promise<void>;
  /** Ties the claimed uploads to a suggestion, inside the transaction that stores it. */
  attach(q: Queryable, user: SessionUser, list: Attachment[], suggestionId: string): Promise<void>;
  /** After an admin's decision: an approved attachment is copied out of quarantine. Never throws. */
  decided(list: Attachment[], suggestionId: string, status: 'approved' | 'rejected'): Promise<void>;
  /** A download link for one upload: `null` unknown, `'forbidden'` not the caller's to see. */
  fileUrl(user: SessionUser, id: string): Promise<string | null | 'forbidden'>;
  /** The upload as stored (admin uses: turning an approved scan into a source file). Null when unknown. */
  get(id: string): Promise<UploadRecord | null>;
  /**
   * Admin only (the caller checks): deletes the stored file for good — every version, in quarantine
   * and (once approved) its approved copy — and then the upload's own row, so nothing can be signed
   * for it again. Returns what went, without the file's name; `null` when there is no such upload.
   * Throws when the store refuses, leaving the row so the removal can be tried again.
   */
  remove(id: string): Promise<{ id: string; suggestionId?: string; versions: number } | null>;
}

const bad = (message: string): never => {
  throw new SuggestionError(400, 'invalid_upload', message);
};

/** A file name that is safe in a header and on any disk, with the extension its type implies. */
export function safeFileName(name: unknown, ext: string): string {
  const base = (asText(name, { max: 200 }) ?? '')
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[^A-Za-z0-9 _()-]+/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^[ _.-]+|[ _.-]+$/g, '')
    .slice(0, 80);
  return `${base || 'scan'}.${ext}`;
}

export function createUploadService(deps: { db: Db; kv: KV; blobs: BlobStore; images?: ImageProcessor; web?: WebFetcher; perDay?: number; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): UploadService {
  const { db, kv, blobs, now, perDay = UPLOADS_PER_DAY } = deps;
  const view = (u: UploadRow): Attachment => ({ id: u.id, name: u.name, type: u.content_type, size: Number(u.bytes) });
  const read = async (id: string): Promise<UploadRow | null> => {
    const row = (await db.query<UploadRow>('SELECT * FROM fh.attachment WHERE id = $1', [id]))[0];
    // an upload that was never attached to anything is forgotten after UNATTACHED_DAYS
    if (!row || (row.status === 'new' && row.expires_at !== null && new Date(row.expires_at).getTime() <= now())) return null;
    return row;
  };

  /**
   * Moves one upload out of quarantine to `uploads/attached/<id>.<ext>`: a picture through the image
   * function (rewritten without metadata, original deleted), anything else by copy and delete.
   * Idempotent: a row already under attached/ is left alone, and a move whose row update was lost
   * (the clean copy is there, the original is not) only finishes the update. Returns the row as it
   * is now. Throws ImageError when the picture cannot be rewritten (its original is gone then too),
   * anything else when the move could not be done (nothing changed that a retry cannot finish).
   */
  const prepare = async (item: UploadRow, images: ImageProcessor | undefined = deps.images): Promise<UploadRow> => {
    if (item.s3_key.startsWith(ATTACHED_PREFIX)) return item;
    const ext = UPLOAD_TYPES[item.content_type];
    if (!ext || !item.s3_key.startsWith(QUARANTINE_PREFIX)) throw new Error('UnexpectedUploadKey');
    const target = `${ATTACHED_PREFIX}${item.id}.${ext}`;
    const update = async (bytes: number) => {
      await db.execute('UPDATE fh.attachment SET s3_key = $2, bytes = $3, updated_at = $4 WHERE id = $1 AND s3_key = $5', [item.id, target, bytes, new Date(now()).toISOString(), item.s3_key]);
      return { ...item, s3_key: target, bytes };
    };
    const [source, done] = await Promise.all([blobs.head(item.s3_key), blobs.head(target)]);
    if (!source && done) return update(done.size);
    if (ATTACHMENT_IMAGE_TYPES.has(item.content_type)) {
      if (!images) throw new Error('NoImageProcessor');
      const result = await images.strip({ kind: 'strip', sourceKey: item.s3_key, targetKey: target, contentType: item.content_type });
      deps.log?.('attachment_stripped', { type: item.content_type, width: result.width, height: result.height });
      return update(result.bytes);
    }
    // not a picture (PDF): the bytes as they came, out of quarantine
    await blobs.copy(item.s3_key, target);
    const moved = await update(Number(item.bytes));
    await blobs.remove(item.s3_key);
    return moved;
  };

  const spend = async (user: SessionUser): Promise<void> => {
    if (await allowToday(kv, user.sub, 'upload', perDay, now())) return;
    throw new SuggestionError(429, 'too_many_uploads', `You have attached ${perDay} files today, which is the daily limit. Try again tomorrow.`);
  };

  /** Somebody who waits for an administrator to say who they are sends photographs of themselves (no scans: no TIFF), and fewer of them. */
  const spendWaiting = async (user: SessionUser, type: string, size: number): Promise<void> => {
    if (type !== 'image/jpeg' && type !== 'image/png') bad('Only JPEG and PNG pictures can be added.');
    const { uploadsPerDay, megabytesPerDay } = WAITING_LIMITS;
    if ((await allowToday(kv, user.sub, 'waiting-upload', uploadsPerDay, now())) && (await allowToday(kv, user.sub, 'waiting-upload-5mb', megabytesPerDay / 5, now(), Math.ceil(size / (5 * 1024 * 1024))))) return;
    throw new SuggestionError(429, 'too_many_uploads', 'That is enough pictures for today. You can add more tomorrow, or once an administrator has confirmed who you are.');
  };

  /** The row of a new upload in quarantine. Its file is still to come. */
  const announce = async (user: SessionUser, type: string, size: number, given: unknown): Promise<{ id: string; key: string; name: string }> => {
    const ext = UPLOAD_TYPES[type];
    const nowMs = now();
    const id = `u${nowMs.toString(36).padStart(9, '0')}${randomBytes(8).toString('hex')}`;
    const key = `${QUARANTINE_PREFIX}${id}.${ext}`;
    const name = safeFileName(given, ext);
    const at = new Date(nowMs).toISOString();
    // rows of uploads that were abandoned go as new ones arrive, and their files with them (the
    // quarantine lifecycle rule would take those within days anyway; a clean copy left under
    // attached/ by a suggestion that then failed is taken only here)
    const abandoned = await db.query<UploadRow>("SELECT * FROM fh.attachment WHERE uploaded_by = $1 AND status = 'new' AND expires_at < $2", [user.sub, at]);
    for (const old of abandoned) {
      try {
        await blobs.remove(old.s3_key);
        await db.execute("DELETE FROM fh.attachment WHERE id = $1 AND status = 'new'", [old.id]);
      } catch {
        // the row stays and names the file: tried again with the next upload
      }
    }
    await db.execute("INSERT INTO fh.attachment (id, s3_key, name, content_type, bytes, uploaded_by, status, expires_at, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 'new', $7, $8, $8)", [id, key, name, type, size, user.sub, new Date(nowMs + UNATTACHED_DAYS * 86400_000).toISOString(), at]);
    return { id, key, name };
  };

  const forget = async (user: SessionUser, ids: readonly string[]): Promise<void> => {
    for (const id of ids) {
      try {
        const row = (await db.query<UploadRow>("SELECT * FROM fh.attachment WHERE id = $1 AND uploaded_by = $2 AND status = 'new'", [id, user.sub]))[0];
        if (!row) continue;
        await blobs.remove(row.s3_key);
        await db.execute("DELETE FROM fh.attachment WHERE id = $1 AND status = 'new'", [id]);
      } catch (e) {
        // it expires by itself, like any upload nobody has used
        deps.log?.('upload_forget_failed', { name: e instanceof Error ? e.name : 'unknown' });
      }
    }
  };

  return {
    async create(user, body) {
      if (!isPlainObject(body)) return bad('Say what the file is: its name, type and size.');
      const type = typeof body.type === 'string' ? body.type.toLowerCase().trim() : '';
      const ext = UPLOAD_TYPES[type];
      if (!ext) return bad('Only JPEG and PNG pictures and PDF documents can be attached.');
      const size = body.size;
      if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) return bad('The file is empty.');
      if (size > MAX_UPLOAD_BYTES) throw new SuggestionError(413, 'too_large', `A file can be at most ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
      if (user.waiting) await spendWaiting(user, type, size);
      else await spend(user);
      const { id, key, name } = await announce(user, type, size, body.name);
      const url = await blobs.presignUpload(key, { expiresIn: UPLOAD_URL_SECONDS, contentType: type, contentLength: size });
      deps.log?.('upload_created', { type, size });
      return { id, url, method: 'PUT', headers: { 'Content-Type': type }, name, type, size, expiresIn: UPLOAD_URL_SECONDS };
    },

    async fetch(user, files, until) {
      const { web } = deps;
      const images = deps.images && inTime(deps.images, until);
      if (!web || !images) throw new SuggestionError(503, 'unavailable', 'Files cannot be fetched from the web at the moment: the family member can add them on the site.');
      // counted before anything is asked for: what is limited is how often this server fetches for somebody
      for (let i = 0; i < files.length; i++) await spend(user);
      const faults: WebFileFault[] = [];
      const ids: string[] = [];
      /** Fetches one and makes it an upload. Answers with the code of its fault, if there is one. */
      const fetchOne = async ({ url, name, scan }: WebFileAsked, index: number, cameFrom: (host: string) => void): Promise<string | undefined> => {
        const fault = (code: string, message: string): string => {
          // which rule it broke, never the address or the words
          deps.log?.('web_file_refused', { code, scan });
          faults.push({ index, code, message });
          return code;
        };
        let bytes: Uint8Array;
        try {
          const got = await web.get(url, { maxBytes: MAX_UPLOAD_BYTES, timeoutMs: FETCH_MS, accept: scan ? 'image/jpeg, image/png, image/tiff, application/pdf' : 'image/jpeg, image/png, image/tiff' });
          bytes = got.bytes;
          cameFrom(new URL(got.url).hostname);
        } catch (e) {
          if (!(e instanceof WebFetchError)) throw e;
          return fault(`fetch_${e.code}`, fetchRefusal(e, MAX_UPLOAD_BYTES));
        }
        const type = fileTypeOf(bytes);
        if (!type) return fault('wrong_file_type', notAFile(bytes, scan));
        if (!scan && !ATTACHMENT_IMAGE_TYPES.has(type)) return fault('wrong_file_type', 'the address answered with a PDF, not a picture: give the address of the image file itself, or send the PDF as a scan with a finding (`scans`).');
        const row = await announce(user, type, bytes.length, name);
        ids[index] = row.id;
        try {
          await blobs.putBytes(row.key, bytes, type);
          if (scan) await prepare((await read(row.id)) as UploadRow, images);
        } catch (e) {
          if (!(e instanceof ImageError)) {
            deps.log?.('web_file_failed', { type, name: e instanceof Error ? e.name : 'unknown' });
            return fault('unavailable', 'the file could not be stored just now: send the same call again in a minute.');
          }
          return fault(e.code, e.code === 'too_large' ? 'the picture is too large to prepare: give the address of a smaller copy.' : 'the file could not be read as a picture (it may be damaged): give the address of another copy.');
        }
        deps.log?.('web_file_fetched', { type, size: bytes.length, scan });
        return undefined;
      };
      const all = await Promise.allSettled(
        files.map(async (file, index) => {
          const settle = await noteWebFetch(db, now(), user, new URL(file.url).hostname);
          let outcome = 'failed';
          let from: string | undefined;
          try {
            outcome = (await fetchOne(file, index, (host) => { from = host; })) ?? 'fetched';
          } finally {
            await settle(outcome, from);
          }
        }),
      );
      const broken = all.find((r) => r.status === 'rejected');
      if (!faults.length && !broken) return { ids };
      await forget(user, ids.filter(Boolean));
      if (broken) throw broken.reason;
      return { faults: faults.sort((a, b) => a.index - b.index) };
    },

    forget,

    async claim(user, ids) {
      const refuse = (message: string): never => {
        throw new SuggestionError(400, 'invalid_attachment', message);
      };
      if (ids === undefined || ids === null) return [];
      if (!Array.isArray(ids)) return refuse('attachments must be a list of upload ids.');
      if (ids.length > MAX_ATTACHMENTS) refuse(`At most ${MAX_ATTACHMENTS} files can be attached.`);
      const found: UploadRow[] = [];
      const seen = new Set<string>();
      for (const raw of ids) {
        // an id, or the object the upload route returned
        const id = isPlainObject(raw) ? raw.id : raw;
        if (!isId(id)) return refuse('An attachment reference is not valid.');
        if (seen.has(id)) continue;
        seen.add(id);
        const item = await read(id);
        // someone else's upload answers exactly like one that does not exist
        if (!item || item.uploaded_by !== user.sub) return refuse('An attached file could not be found. Attach it again.');
        if (item.status !== 'new') return refuse(`“${item.name}” is already attached to another suggestion.`);
        const stored = await blobs.head(item.s3_key);
        if (!stored) return refuse(`“${item.name}” did not finish uploading. Attach it again.`);
        if (stored.size !== Number(item.bytes) || stored.size > MAX_UPLOAD_BYTES) return refuse(`“${item.name}” is not the file that was announced. Attach it again.`);
        found.push(item);
      }
      // Every file leaves quarantine before the suggestion exists; pictures are rewritten without
      // their metadata on the way. All at once (each picture is its own run of the image function).
      const moved = await Promise.allSettled(found.map((item) => prepare(item)));
      for (let i = 0; i < moved.length; i++) {
        const r = moved[i];
        if (r.status === 'fulfilled') continue;
        const item = found[i];
        if (r.reason instanceof ImageError) {
          // the original is already deleted; the row goes too, so the file cannot be named again
          await db.execute("DELETE FROM fh.attachment WHERE id = $1 AND status = 'new'", [item.id]);
          deps.log?.('attachment_refused', { type: item.content_type, code: r.reason.code });
          if (r.reason.code === 'too_large') refuse(`“${item.name}” is too large a picture to prepare (more than 80 million pixels), so nothing was sent. Attach a smaller copy of it.`);
          refuse(
            `“${item.name}” could not be read as a picture, so nothing was sent. Before a photograph can be shared, the site removes what the camera stored in it (such as where it was taken), and this file could not be prepared that way. Save it again as a JPEG, PNG or PDF file and attach it again.`,
          );
        }
        deps.log?.('attachment_prepare_failed', { type: item.content_type, name: r.reason instanceof Error ? r.reason.name : 'unknown' });
        throw new SuggestionError(503, 'attachment_unavailable', `“${item.name}” could not be prepared just now, so nothing was sent. Try again in a minute.`);
      }
      return moved.map((r) => view((r as PromiseFulfilledResult<UploadRow>).value));
    },

    async attach(q, user, list, suggestionId) {
      const at = new Date(now()).toISOString();
      for (let i = 0; i < list.length; i++) {
        // conditional on still being the caller's unattached upload: two suggestions cannot take one file
        const done = await q.execute("UPDATE fh.attachment SET status = 'attached', suggestion_id = $2, position = $3, expires_at = NULL, updated_at = $4 WHERE id = $1 AND uploaded_by = $5 AND status = 'new'", [list[i].id, suggestionId, i, at, user.sub]);
        if (!done) throw new SuggestionError(400, 'invalid_attachment', `“${list[i].name}” is already attached to another suggestion.`);
      }
    },

    async decided(list, suggestionId, status) {
      for (const a of list) {
        try {
          const item = await read(a.id);
          if (!item || item.suggestion_id !== suggestionId) continue;
          const at = new Date(now()).toISOString();
          if (status === 'approved') {
            const ext = UPLOAD_TYPES[item.content_type] ?? 'bin';
            const approvedKey = `uploads/approved/${suggestionId}/${item.id}.${ext}`;
            // A picture becomes visible to relatives only as its clean copy. One still in quarantine
            // (attached before pictures were rewritten) is rewritten now; if that fails the catch
            // below leaves it attached and unapproved: its uploader and admins only.
            const from = ATTACHMENT_IMAGE_TYPES.has(item.content_type) ? await prepare(item) : item;
            if (ATTACHMENT_IMAGE_TYPES.has(item.content_type) && !from.s3_key.startsWith(ATTACHED_PREFIX)) throw new Error('NotStripped');
            await blobs.copy(from.s3_key, approvedKey);
            await db.execute("UPDATE fh.attachment SET status = 'approved', approved_s3_key = $2, updated_at = $3 WHERE id = $1", [a.id, approvedKey, at]);
          } else {
            await db.execute("UPDATE fh.attachment SET status = 'rejected', updated_at = $2 WHERE id = $1", [a.id, at]);
          }
        } catch (e) {
          // the decision stands; the file stays where it is, visible to its uploader and admins only
          deps.log?.('attachment_copy_failed', { id: a.id, name: e instanceof Error ? e.name : 'unknown' });
        }
      }
    },

    async fileUrl(user, id) {
      if (!isId(id)) return null;
      const item = await read(id);
      if (!item) return null;
      // hidden: for administrators only, whoever uploaded it
      if (item.hidden_at !== null && !user.isAdmin) return null;
      // Anyone else: only the copy made at approval (for a picture, of its clean copy), never the
      // stored upload itself
      const own = item.uploaded_by === user.sub || user.isAdmin;
      if (!own && (item.status !== 'approved' || !item.approved_s3_key)) return 'forbidden';
      return blobs.presign(own ? (item.approved_s3_key ?? item.s3_key) : (item.approved_s3_key as string), {
        expiresIn: 300,
        signingDate: new Date(now()),
        // always a download, whatever the file is: nothing uploaded is shown as a page
        contentType: UPLOAD_TYPES[item.content_type] ? item.content_type : 'application/octet-stream',
        contentDisposition: `attachment; filename="${item.name.replace(/[^A-Za-z0-9 ._()-]/g, '_')}"`,
        cacheControl: 'private, no-store',
      });
    },

    async get(id) {
      if (!isId(id)) return null;
      const item = await read(id);
      return item ? recordOf(item) : null;
    },

    async remove(id) {
      if (!isId(id)) return null;
      const item = (await db.query<UploadRow>('SELECT * FROM fh.attachment WHERE id = $1', [id]))[0];
      if (!item) return null;
      // the files first: if the store refuses, the row still says where they are
      let versions = await blobs.remove(item.s3_key);
      if (item.approved_s3_key) versions += await blobs.remove(item.approved_s3_key);
      await db.execute('DELETE FROM fh.attachment WHERE id = $1', [id]);
      deps.log?.('attachment_removed', { id, versions });
      return item.suggestion_id ? { id, suggestionId: item.suggestion_id, versions } : { id, versions };
    },
  };
}
