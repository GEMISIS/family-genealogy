/**
 * DynamoDB implementation of KV: one table (`pk`/`sk`), TTL attribute `ttl` (epoch seconds),
 * one index `gsi1` (`gsi1pk`/`gsi1sk`).
 *
 * DynamoDB deletes expired items lazily (it can take days), so every read here drops items whose
 * `ttl` has passed. That makes expiry exact and identical to the in-memory implementation.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { KV, KVConsumeOptions, KVItem, KVQueryOptions } from '../ports';

export const GSI1 = 'gsi1';

function isConditionFailure(e: unknown): boolean {
  return e !== null && typeof e === 'object' && (e as { name?: unknown }).name === 'ConditionalCheckFailedException';
}

export class DynamoKV implements KV {
  private readonly doc: DynamoDBDocumentClient;

  constructor(
    private readonly table: string,
    client?: DynamoDBClient,
    private readonly now: () => number = Date.now,
  ) {
    this.doc = DynamoDBDocumentClient.from(client ?? new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    });
  }

  private live<T extends KVItem>(item: T | undefined): item is T {
    return item !== undefined && !(typeof item.ttl === 'number' && item.ttl <= Math.floor(this.now() / 1000));
  }

  async get<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null> {
    const out = await this.doc.send(new GetCommand({ TableName: this.table, Key: { pk, sk }, ConsistentRead: true }));
    const item = out.Item as T | undefined;
    return this.live(item) ? item : null;
  }

  async put(item: KVItem, opts?: { ifNotExists?: boolean }): Promise<boolean> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.table,
          Item: item,
          ...(opts?.ifNotExists
            ? {
                // an expired item that DynamoDB has not removed yet does not count as existing
                ConditionExpression: 'attribute_not_exists(pk) OR (attribute_exists(#ttl) AND #ttl <= :now)',
                ExpressionAttributeNames: { '#ttl': 'ttl' },
                ExpressionAttributeValues: { ':now': Math.floor(this.now() / 1000) },
              }
            : {}),
        }),
      );
      return true;
    } catch (e) {
      if (opts?.ifNotExists && isConditionFailure(e)) return false;
      throw e;
    }
  }

  async update(pk: string, sk: string, attrs: Record<string, unknown>): Promise<boolean> {
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};
    const sets: string[] = [];
    const removes: string[] = [];
    let i = 0;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'pk' || k === 'sk') continue;
      const n = `#a${i}`;
      names[n] = k;
      if (v === null || v === undefined) removes.push(n);
      else {
        values[`:v${i}`] = v;
        sets.push(`${n} = :v${i}`);
      }
      i++;
    }
    if (!sets.length && !removes.length) return (await this.get(pk, sk)) !== null;
    const expression = [sets.length ? `SET ${sets.join(', ')}` : '', removes.length ? `REMOVE ${removes.join(', ')}` : ''].filter(Boolean).join(' ');
    try {
      await this.doc.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk, sk },
          UpdateExpression: expression,
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: names,
          ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}),
        }),
      );
      return true;
    } catch (e) {
      if (isConditionFailure(e)) return false;
      throw e;
    }
  }

  async delete(pk: string, sk: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { pk, sk } }));
  }

  private async run<T extends KVItem>(index: string | undefined, pkName: string, skName: string, pk: string, opts: KVQueryOptions): Promise<T[]> {
    const limit = Math.min(1000, Math.max(1, opts.limit ?? 200));
    const out: T[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const page = await this.doc.send(
        new QueryCommand({
          TableName: this.table,
          IndexName: index,
          KeyConditionExpression: opts.prefix ? '#pk = :pk AND begins_with(#sk, :prefix)' : '#pk = :pk',
          ExpressionAttributeNames: opts.prefix ? { '#pk': pkName, '#sk': skName } : { '#pk': pkName },
          ExpressionAttributeValues: opts.prefix ? { ':pk': pk, ':prefix': opts.prefix } : { ':pk': pk },
          ScanIndexForward: !opts.reverse,
          ConsistentRead: index === undefined, // not available on a global secondary index
          ExclusiveStartKey: start,
          Limit: Math.min(1000, limit - out.length + 25),
        }),
      );
      for (const item of (page.Items ?? []) as T[]) {
        if (this.live(item)) out.push(item);
        if (out.length >= limit) return out;
      }
      start = page.LastEvaluatedKey;
    } while (start);
    return out;
  }

  query<T extends KVItem = KVItem>(pk: string, opts: KVQueryOptions = {}): Promise<T[]> {
    return this.run<T>(undefined, 'pk', 'sk', pk, opts);
  }

  queryIndex<T extends KVItem = KVItem>(gsi1pk: string, opts: KVQueryOptions = {}): Promise<T[]> {
    return this.run<T>(GSI1, 'gsi1pk', 'gsi1sk', gsi1pk, opts);
  }

  async consume<T extends KVItem = KVItem>(pk: string, sk: string, opts: KVConsumeOptions): Promise<T | null> {
    const names: Record<string, string> = { '#c': opts.counter, '#m': opts.max, '#e': opts.expires };
    let condition = 'attribute_exists(pk) AND #c < #m AND #e > :now';
    if (opts.absent) {
      names['#x'] = opts.absent;
      condition += ' AND attribute_not_exists(#x)';
    }
    try {
      const out = await this.doc.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { pk, sk },
          UpdateExpression: 'SET #c = #c + :one',
          ConditionExpression: condition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: { ':one': 1, ':now': opts.now },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return (out.Attributes as T | undefined) ?? null;
    } catch (e) {
      if (isConditionFailure(e)) return null;
      throw e;
    }
  }

  async take<T extends KVItem = KVItem>(pk: string, sk: string): Promise<T | null> {
    const out = await this.doc.send(new DeleteCommand({ TableName: this.table, Key: { pk, sk }, ReturnValues: 'ALL_OLD' }));
    const item = out.Attributes as T | undefined;
    return this.live(item) ? item : null;
  }
}
