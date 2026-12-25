/** In-process KV with the same semantics as the DynamoDB one (ttl filtering, conditional writes). */
import type { KV, KVConsumeOptions, KVItem, KVQueryOptions } from '../ports';

export class MemoryKV implements KV {
  private readonly parts = new Map<string, Map<string, KVItem>>();

  constructor(private readonly now: () => number = Date.now) {}

  private live(item: KVItem | undefined): item is KVItem {
    return item !== undefined && !(typeof item.ttl === 'number' && item.ttl <= Math.floor(this.now() / 1000));
  }

  private static clean(item: KVItem): KVItem {
    // drop undefined values like the DynamoDB document client does, and detach from the caller
    return JSON.parse(JSON.stringify(item)) as KVItem;
  }

  async get<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null> {
    const item = this.parts.get(pk)?.get(sk);
    return this.live(item) ? (MemoryKV.clean(item) as T) : null;
  }

  async put(item: KVItem, opts?: { ifNotExists?: boolean }): Promise<boolean> {
    let part = this.parts.get(item.pk);
    if (!part) this.parts.set(item.pk, (part = new Map()));
    if (opts?.ifNotExists && this.live(part.get(item.sk))) return false;
    part.set(item.sk, MemoryKV.clean(item));
    return true;
  }

  async update(pk: string, sk: string, attrs: Record<string, unknown>): Promise<boolean> {
    const part = this.parts.get(pk);
    const item = part?.get(sk);
    if (!part || !this.live(item)) return false;
    const next: KVItem = { ...item };
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'pk' || k === 'sk') continue;
      if (v === null || v === undefined) delete next[k];
      else next[k] = v;
    }
    part.set(sk, MemoryKV.clean(next));
    return true;
  }

  async delete(pk: string, sk: string): Promise<void> {
    this.parts.get(pk)?.delete(sk);
  }

  async query<T extends KVItem = KVItem>(pk: string, opts: KVQueryOptions = {}): Promise<T[]> {
    const part = this.parts.get(pk);
    if (!part) return [];
    let items = [...part.values()].filter((i) => this.live(i) && (!opts.prefix || i.sk.startsWith(opts.prefix)));
    items.sort((a, b) => (a.sk < b.sk ? -1 : a.sk > b.sk ? 1 : 0));
    if (opts.reverse) items.reverse();
    items = items.slice(0, Math.min(1000, Math.max(1, opts.limit ?? 200)));
    return items.map((i) => MemoryKV.clean(i) as T);
  }

  async queryIndex<T extends KVItem = KVItem>(gsi1pk: string, opts: KVQueryOptions = {}): Promise<T[]> {
    let items: KVItem[] = [];
    for (const part of this.parts.values()) {
      for (const i of part.values()) {
        if (i.gsi1pk === gsi1pk && typeof i.gsi1sk === 'string' && this.live(i) && (!opts.prefix || i.gsi1sk.startsWith(opts.prefix))) items.push(i);
      }
    }
    items.sort((a, b) => (a.gsi1sk! < b.gsi1sk! ? -1 : a.gsi1sk! > b.gsi1sk! ? 1 : 0));
    if (opts.reverse) items.reverse();
    items = items.slice(0, Math.min(1000, Math.max(1, opts.limit ?? 200)));
    return items.map((i) => MemoryKV.clean(i) as T);
  }

  async consume<T extends KVItem = KVItem>(pk: string, sk: string, opts: KVConsumeOptions): Promise<T | null> {
    const part = this.parts.get(pk);
    const item = part?.get(sk);
    if (!part || !this.live(item)) return null;
    const count = item[opts.counter];
    const max = item[opts.max];
    const expires = item[opts.expires];
    if (typeof count !== 'number' || typeof max !== 'number' || typeof expires !== 'number') return null;
    if (!(count < max) || !(expires > opts.now)) return null;
    if (opts.absent && item[opts.absent] !== undefined) return null;
    const next = { ...item, [opts.counter]: count + 1 };
    part.set(sk, next);
    return MemoryKV.clean(next) as T;
  }

  async take<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null> {
    const part = this.parts.get(pk);
    const item = part?.get(sk);
    if (!part || item === undefined) return null;
    part.delete(sk);
    return this.live(item) ? (MemoryKV.clean(item) as T) : null;
  }
}
