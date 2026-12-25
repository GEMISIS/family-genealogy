/**
 * Attachments: scans and photographs a relative sends with a suggestion or with a report on a
 * "Help wanted" action.
 *
 * The browser never sends a file through the API. `create` hands back a presigned PUT into the
 * quarantine prefix of the private data bucket (`uploads/quarantine/<id>.<ext>`), with the content
 * type and the exact size signed into it; the file is then named by its upload id when the
 * suggestion is sent. Nothing uploaded is ever served from the site's origin: `fileUrl` answers with
 * a short-lived presigned link that forces a download. Until the suggestion is approved only the
 * uploader and admins may fetch a file; on approval it is copied to `uploads/approved/<suggestion>/`
 * (the quarantine prefix expires on its own) and any signed-in relative may fetch it.
 *
 * Rows of `fh.attachment`. An upload attached to nothing is forgotten after a week (`expires_at`).
 */
import { randomBytes } from 'node:crypto';
import type { Db, Queryable, Row } from '../db/types';
import type { BlobStore, KV } from '../ports';
import { allowToday } from './rate';
import { SuggestionError } from './suggestions';
import type { Attachment, SessionUser } from './types';
import { asText, isId, isPlainObject } from './validate';

/** What may be attached: photographs, and the formats archives hand out for scans (TIFF, PDF). */
export const UPLOAD_TYPES: Readonly<Record<string, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/tiff': 'tif', 'application/pdf': 'pdf' };
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const UPLOADS_PER_DAY = 30;
export const MAX_ATTACHMENTS = 10;
const UPLOAD_URL_SECONDS = 600;
const UNATTACHED_DAYS = 7;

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

export interface UploadService {
  /** Throws SuggestionError: 400 invalid_upload, 413 too_large, 429 too_many_uploads. */
  create(user: SessionUser, body: unknown): Promise<UploadTicket>;
  /**
   * Checks the upload ids a suggestion names: each must be the caller's own, attached to nothing, and
   * really uploaded at the agreed size. Throws SuggestionError(400 invalid_attachment).
   */
  claim(user: SessionUser, ids: unknown): Promise<Attachment[]>;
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

export function createUploadService(deps: { db: Db; kv: KV; blobs: BlobStore; now: () => number; log?: (event: string, fields?: Record<string, unknown>) => void }): UploadService {
  const { db, kv, blobs, now } = deps;
  const view = (u: UploadRow): Attachment => ({ id: u.id, name: u.name, type: u.content_type, size: Number(u.bytes) });
  const read = async (id: string): Promise<UploadRow | null> => {
    const row = (await db.query<UploadRow>('SELECT * FROM fh.attachment WHERE id = $1', [id]))[0];
    // an upload that was never attached to anything is forgotten after a week
    if (!row || (row.status === 'new' && row.expires_at !== null && new Date(row.expires_at).getTime() <= now())) return null;
    return row;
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
      if (!(await allowToday(kv, user.sub, 'upload', UPLOADS_PER_DAY, now()))) {
        throw new SuggestionError(429, 'too_many_uploads', `You have attached ${UPLOADS_PER_DAY} files today, which is the daily limit. Try again tomorrow.`);
      }
      const nowMs = now();
      const id = `u${nowMs.toString(36).padStart(9, '0')}${randomBytes(8).toString('hex')}`;
      const key = `uploads/quarantine/${id}.${ext}`;
      const name = safeFileName(body.name, ext);
      const at = new Date(nowMs).toISOString();
      // rows of uploads that were abandoned go as new ones arrive (their files expire with the quarantine prefix)
      await db.execute("DELETE FROM fh.attachment WHERE uploaded_by = $1 AND status = 'new' AND expires_at < $2", [user.sub, at]);
      await db.execute("INSERT INTO fh.attachment (id, s3_key, name, content_type, bytes, uploaded_by, status, expires_at, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, 'new', $7, $8, $8)", [id, key, name, type, size, user.sub, new Date(nowMs + UNATTACHED_DAYS * 86400_000).toISOString(), at]);
      const url = await blobs.presignUpload(key, { expiresIn: UPLOAD_URL_SECONDS, contentType: type, contentLength: size });
      deps.log?.('upload_created', { type, size });
      return { id, url, method: 'PUT', headers: { 'Content-Type': type }, name, type, size, expiresIn: UPLOAD_URL_SECONDS };
    },

    async claim(user, ids) {
      const refuse = (message: string): never => {
        throw new SuggestionError(400, 'invalid_attachment', message);
      };
      if (ids === undefined || ids === null) return [];
      if (!Array.isArray(ids)) return refuse('attachments must be a list of upload ids.');
      if (ids.length > MAX_ATTACHMENTS) refuse(`At most ${MAX_ATTACHMENTS} files can be attached.`);
      const out: Attachment[] = [];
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
        out.push(view(item));
      }
      return out;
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
            await blobs.copy(item.s3_key, approvedKey);
            await db.execute("UPDATE fh.attachment SET status = 'approved', approved_s3_key = $2, updated_at = $3 WHERE id = $1", [a.id, approvedKey, at]);
          } else {
            await db.execute("UPDATE fh.attachment SET status = 'rejected', updated_at = $2 WHERE id = $1", [a.id, at]);
          }
        } catch (e) {
          // the decision stands; the file is still in quarantine and can be copied by hand
          deps.log?.('attachment_copy_failed', { name: e instanceof Error ? e.name : 'unknown' });
        }
      }
    },

    async fileUrl(user, id) {
      if (!isId(id)) return null;
      const item = await read(id);
      if (!item) return null;
      // hidden: for administrators only, whoever uploaded it
      if (item.hidden_at !== null && !user.isAdmin) return null;
      if (item.uploaded_by !== user.sub && !user.isAdmin && item.status !== 'approved') return 'forbidden';
      return blobs.presign(item.approved_s3_key ?? item.s3_key, {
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
