/**
 * Lambda entry for the nightly export (an EventBridge schedule invokes it): every table of the
 * database as newline-delimited JSON under `exports/<date>/` in the private data bucket, where a
 * lifecycle rule keeps 35 days of them.
 *
 * Environment: DSQL_ENDPOINT, DSQL_DB_ROLE (fh_export: SELECT only), EXPORT_BUCKET, EXPORT_PREFIX.
 * The function's role may connect to the cluster and put objects under that prefix; nothing else.
 */
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { dsqlFromEnv, requireEnv } from './aws/index';
import { exportAll } from './db/export';
import type { DsqlDb } from './db/pg';

let db: DsqlDb | undefined;
let s3: S3Client | undefined;

export async function handler(): Promise<{ prefix: string; tables: Record<string, number>; bytes: number }> {
  const bucket = requireEnv(process.env, 'EXPORT_BUCKET');
  const prefix = process.env.EXPORT_PREFIX || 'exports/';
  db ??= dsqlFromEnv(process.env, 'fh_export');
  s3 ??= new S3Client({});
  const client = s3;
  const started = new Date();
  try {
    const result = await exportAll(db, (key, body, contentType) => client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType })).then(() => undefined), {
      prefix,
      date: started.toISOString().slice(0, 10),
      startedAt: started.toISOString(),
    });
    // counts only: never a row
    console.log(JSON.stringify({ event: 'export_done', prefix: result.prefix, bytes: result.bytes, tables: result.tables }));
    return result;
  } catch (e) {
    console.log(JSON.stringify({ event: 'export_failed', name: e instanceof Error ? e.name : 'unknown' }));
    throw e;
  }
}
