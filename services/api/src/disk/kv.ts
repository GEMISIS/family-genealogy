/** The KV port in `state.sqlite`: the same conditional writes and exact expiry as the DynamoDB one (aws/dynamo.ts). */
import type { KV, KVConsumeOptions, KVItem, KVQueryOptions } from '../ports';
import type { Hider } from '../identity/keys';
import type { State } from './state';

const LIVE = '(ttl IS NULL OR ttl > ?)';

export class SqliteKV implements KV {
  /** `hider`: an attribute called `secret` is stored hidden (the authenticator key that a sign-in is setting up: routes/auth.ts). */
  constructor(private readonly state: State, private readonly now: () => number = Date.now, private readonly hider?: Hider) {}

  private opened(text: string): KVItem {
    const item = JSON.parse(text) as KVItem;
    if (this.hider && typeof item.secret === 'string') item.secret = this.hider.show(item.secret, `${item.pk} ${item.sk}`);
    return item;
  }

  private seconds(): number {
    return Math.floor(this.now() / 1000);
  }

  private read(pk: string, sk: string): KVItem | null {
    const row = this.state.get<{ item: string }>(`SELECT item FROM kv WHERE pk = ? AND sk = ? AND ${LIVE}`, pk, sk, this.seconds());
    return row ? this.opened(row.item) : null;
  }

  private write(item: KVItem): void {
    // (undefined values are dropped, as the DynamoDB document client does)
    this.state.run(
      'INSERT OR REPLACE INTO kv (pk, sk, ttl, gsi1pk, gsi1sk, item) VALUES (?, ?, ?, ?, ?, ?)',
      item.pk, item.sk, typeof item.ttl === 'number' ? Math.floor(item.ttl) : null, item.gsi1pk ?? null, item.gsi1sk ?? null, JSON.stringify(this.hider && typeof item.secret === 'string' ? { ...item, secret: this.hider.hide(item.secret, `${item.pk} ${item.sk}`) } : item),
    );
  }

  async get<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null> {
    return this.read(pk, sk) as T | null;
  }

  async put(item: KVItem, opts?: { ifNotExists?: boolean }): Promise<boolean> {
    return this.state.tx(() => {
      if (opts?.ifNotExists && this.read(item.pk, item.sk)) return false;
      this.write(item);
      return true;
    });
  }

  async update(pk: string, sk: string, attrs: Record<string, unknown>): Promise<boolean> {
    return this.state.tx(() => {
      const item = this.read(pk, sk);
      if (!item) return false;
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'pk' || k === 'sk') continue;
        if (v === null || v === undefined) delete item[k];
        else item[k] = v;
      }
      this.write(item);
      return true;
    });
  }

  async delete(pk: string, sk: string): Promise<void> {
    this.state.run('DELETE FROM kv WHERE pk = ? AND sk = ?', pk, sk);
  }

  private list<T extends KVItem>(part: 'pk' | 'gsi1pk', sort: 'sk' | 'gsi1sk', value: string, opts: KVQueryOptions): T[] {
    const prefix = opts.prefix ?? '';
    const limit = Math.min(1000, Math.max(1, opts.limit ?? 200));
    // (the prefix by the start of the text and not by LIKE, which has letters of its own; `>=` lets the index find the place)
    const rows = this.state.all<{ item: string }>(
      `SELECT item FROM kv WHERE ${part} = ? AND ${sort} >= ? AND substr(${sort}, 1, length(?)) = ? AND ${LIVE} ORDER BY ${sort} ${opts.reverse ? 'DESC' : 'ASC'} LIMIT ?`,
      value, prefix, prefix, prefix, this.seconds(), limit,
    );
    return rows.map((r) => this.opened(r.item) as T);
  }

  async query<T extends KVItem = KVItem>(pk: string, opts: KVQueryOptions = {}): Promise<T[]> {
    return this.list<T>('pk', 'sk', pk, opts);
  }

  async queryIndex<T extends KVItem = KVItem>(gsi1pk: string, opts: KVQueryOptions = {}): Promise<T[]> {
    return this.list<T>('gsi1pk', 'gsi1sk', gsi1pk, opts);
  }

  async consume<T extends KVItem = KVItem>(pk: string, sk: string, opts: KVConsumeOptions): Promise<T | null> {
    return this.state.tx(() => {
      const item = this.read(pk, sk);
      const count = item?.[opts.counter], max = item?.[opts.max], expires = item?.[opts.expires];
      if (!item || typeof count !== 'number' || typeof max !== 'number' || typeof expires !== 'number') return null;
      if (!(count < max) || !(expires > opts.now) || (opts.absent && item[opts.absent] !== undefined)) return null;
      const next = { ...item, [opts.counter]: count + 1 };
      this.write(next);
      return next as KVItem as T;
    });
  }

  async take<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null> {
    return this.state.tx(() => {
      const item = this.read(pk, sk);
      this.state.run('DELETE FROM kv WHERE pk = ? AND sk = ?', pk, sk);
      return item as T | null;
    });
  }

  /** Drops what has run out: it is never handed out, and this is what makes room. */
  sweep(): number {
    return this.state.run('DELETE FROM kv WHERE ttl IS NOT NULL AND ttl <= ?', this.seconds());
  }
}
