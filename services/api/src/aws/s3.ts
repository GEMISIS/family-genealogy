/** S3 implementation of BlobStore: the private data bucket (`data/*.json`, `media/*`) and the archive bucket (`sources/*`). */
import { CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { BlobJson, BlobStore, PresignOptions, UploadOptions } from '../ports';

export class S3BlobStore implements BlobStore {
  private readonly client: S3Client;
  /** Presigns uploads. Without the SDK's default checksum a browser can send the file as it is. */
  private readonly uploader: S3Client;

  constructor(
    readonly bucket: string,
    client?: S3Client,
  ) {
    this.client = client ?? new S3Client({});
    this.uploader = new S3Client({ requestChecksumCalculation: 'WHEN_REQUIRED' });
  }

  async getJson<T>(key: string, ifNoneMatch?: string): Promise<BlobJson<T>> {
    try {
      const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, IfNoneMatch: ifNoneMatch }));
      const text = out.Body ? await out.Body.transformToString('utf-8') : '';
      return { notModified: false, etag: out.ETag ?? '', data: JSON.parse(text) as T };
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
      if (ifNoneMatch && status === 304) return { notModified: true, etag: ifNoneMatch };
      throw e;
    }
  }

  presign(key: string, opts: PresignOptions): Promise<string> {
    // The response headers are part of the signed URL. By default (media): the browser may keep the
    // image privately (no longer than its address can be asked for again: routes/tree.ts signs one for two hours at
    // most, and nothing can take it back from the browser: another origin), and it is always treated as an image, whatever the object's stored metadata
    // says. A saved source copy names its own type and disposition (core/copies.ts), so stored HTML
    // is downloaded, never rendered.
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseCacheControl: opts.cacheControl ?? 'private, max-age=7200',
      ResponseContentType: opts.contentType ?? 'image/jpeg',
      ResponseContentDisposition: opts.contentDisposition,
    });
    return getSignedUrl(this.client, command, { expiresIn: opts.expiresIn, signingDate: opts.signingDate });
  }

  presignUpload(key: string, opts: UploadOptions): Promise<string> {
    // Content-Type and Content-Length are signed headers: S3 refuses a PUT whose type or size differs
    // from what the API agreed to, so the size cap and the type list cannot be sidestepped.
    const command = new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: opts.contentType, ContentLength: opts.contentLength });
    return getSignedUrl(this.uploader, command, { expiresIn: opts.expiresIn, signableHeaders: new Set(['content-type', 'content-length']) });
  }

  async head(key: string): Promise<{ size: number } | null> {
    try {
      const out = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: out.ContentLength ?? 0 };
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
      if (status === 404 || status === 403) return null;
      throw e;
    }
  }

  async copy(from: string, to: string): Promise<void> {
    const source = `${this.bucket}/${from.split('/').map(encodeURIComponent).join('/')}`;
    await this.client.send(new CopyObjectCommand({ Bucket: this.bucket, Key: to, CopySource: source }));
  }

  async importFrom(source: BlobStore, fromKey: string, toKey: string): Promise<void> {
    if (!(source instanceof S3BlobStore)) throw new Error('importFrom needs another S3 store');
    const from = `${source.bucket}/${fromKey.split('/').map(encodeURIComponent).join('/')}`;
    await this.client.send(new CopyObjectCommand({ Bucket: this.bucket, Key: toKey, CopySource: from }));
  }

  async getBytes(key: string): Promise<Uint8Array> {
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!out.Body) throw new Error('NoSuchKey');
    return out.Body.transformToByteArray();
  }

  async putBytes(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: bytes, ContentType: contentType }));
  }

  async remove(key: string): Promise<number> {
    // The bucket is versioned: a plain delete only adds a marker and leaves the bytes. List every
    // version and delete marker of exactly this key (the listing is by prefix) and delete each by id.
    let removed = 0;
    let keyMarker: string | undefined;
    let versionIdMarker: string | undefined;
    do {
      const page = await this.client.send(new ListObjectVersionsCommand({ Bucket: this.bucket, Prefix: key, KeyMarker: keyMarker, VersionIdMarker: versionIdMarker }));
      const objects = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]
        .filter((v) => v.Key === key && v.VersionId)
        .map((v) => ({ Key: key, VersionId: v.VersionId }));
      if (objects.length) {
        const out = await this.client.send(new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: objects, Quiet: true } }));
        if (out.Errors?.length) throw new Error(`DeleteFailed:${out.Errors[0]?.Code ?? 'unknown'}`);
        removed += objects.length;
      }
      keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      versionIdMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
    } while (keyMarker);
    return removed;
  }
}
