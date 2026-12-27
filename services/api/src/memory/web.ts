/** Web fetchers that reach nothing: they answer from what they are given (tests, the local server). */
import { publicFileUrl } from '../core/public-address';
import type { WebFetchErrorCode, WebFetchOptions, WebFetcher, WebFile } from '../ports';
import { WebFetchError } from '../ports';

/** What an address answers: its bytes, a whole answer, or why it gives nothing. */
export type WebAnswer = Uint8Array | { bytes: Uint8Array; contentType?: string; url?: string } | WebFetchErrorCode;

/**
 * Answers from a map of addresses, or from a function; an address that is not there is a 404. The rules an
 * address can be held to without a network (https, no port, no private name) hold here as well. `asked` keeps
 * every address that was asked for, in order.
 */
export class MemoryWebFetcher implements WebFetcher {
  readonly asked: string[] = [];

  constructor(private readonly answers: Map<string, WebAnswer> | ((url: string) => Promise<WebAnswer | undefined>) = new Map()) {}

  async get(address: string, opts: WebFetchOptions): Promise<WebFile> {
    this.asked.push(address);
    const url = publicFileUrl(address);
    if (typeof url === 'string') throw new WebFetchError(url);
    const found = typeof this.answers === 'function' ? await this.answers(url.href) : (this.answers.get(address) ?? this.answers.get(url.href));
    if (found === undefined) throw new WebFetchError('status', 404);
    if (typeof found === 'string') throw new WebFetchError(found, found === 'status' ? 500 : undefined);
    const file = found instanceof Uint8Array ? { bytes: found } : found;
    if (file.bytes.length > opts.maxBytes) throw new WebFetchError('too_large');
    return { url: ('url' in file && file.url) || url.href, contentType: ('contentType' in file && file.contentType) || null, bytes: file.bytes };
  }
}
