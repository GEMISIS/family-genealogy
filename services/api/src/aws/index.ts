/** Wires the AWS implementations from the Lambda environment (see docs/spec.md, contract table). */
import type { BaseDeps, Logger } from '../deps';
import { CognitoAuthProvider, CognitoIdTokenVerifier } from './cognito';
import { DsqlDb } from '../db/pg';
import { lambdaCopyStarter } from './copier';
import { requireEnv } from './env';
import { LambdaImageProcessor } from './images';
import { SesMailer } from './mail';
import { DynamoKV } from './dynamo';
import { S3BlobStore } from './s3';
import { createWebFetcher } from '../core/web-fetch';

export { requireEnv };

/** One JSON object per line; CloudWatch Logs Insights can query the fields. */
export const jsonLog: Logger = (event, fields) => {
  console.log(JSON.stringify({ event, ...(fields ?? {}) }));
};

/**
 * The Aurora DSQL cluster named by the environment: `DSQL_ENDPOINT` (the cluster's host name) and
 * `DSQL_DB_ROLE` (the database role this function's IAM role is mapped to). Opening it makes no
 * network call; the first query connects, and a warm function keeps the connection.
 */
export function dsqlFromEnv(env: NodeJS.ProcessEnv, defaultRole: string): DsqlDb {
  const endpoint = requireEnv(env, 'DSQL_ENDPOINT');
  if (!/^[a-z0-9]+\.dsql\.[a-z0-9-]+\.on\.aws$/.test(endpoint)) throw new Error('DSQL_ENDPOINT must be a cluster endpoint (<id>.dsql.<region>.on.aws)');
  const role = env.DSQL_DB_ROLE || defaultRole;
  if (role === 'admin') throw new Error('The service never signs in to the database as admin');
  return new DsqlDb({ endpoint, region: endpoint.split('.')[2], user: role });
}

export function awsBaseDeps(env: NodeJS.ProcessEnv = process.env): BaseDeps {
  const userPoolId = requireEnv(env, 'USER_POOL_ID');
  const clientId = requireEnv(env, 'USER_POOL_CLIENT_ID');
  const siteOrigin = requireEnv(env, 'SITE_ORIGIN').replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+$/.test(siteOrigin)) throw new Error('SITE_ORIGIN must be an https origin');
  return {
    config: {
      siteOrigin,
      extraOrigins: [],
      siteTitle: env.SITE_TITLE || 'Family history',
      ...(env.SITE_SHORT_NAME ? { siteShortName: env.SITE_SHORT_NAME } : {}),
      ...(env.SITE_TAGLINE ? { siteTagline: env.SITE_TAGLINE } : {}),
      shareCard: env.SHARE_CARD === '1',
      ...(env.SITE_CREDIT ? { siteCredit: env.SITE_CREDIT } : {}),
      emailCodes: env.EMAIL_CODES === '1',
      secureCookies: true,
      // without it (a stack deployed before this existed) every viewer counts as the CloudFront address they came through
      ...(env.EDGE_KEY ? { edgeKey: env.EDGE_KEY } : {}),
      selfContributions: env.SELF_CONTRIBUTIONS === 'publish-then-review' ? 'publish-then-review' : 'approve-first',
    },
    // EMAIL_CODES=1: the pool sends through SES, so emailed sign-in codes can be offered
    auth: new CognitoAuthProvider(userPoolId, clientId, undefined, { emailCodes: env.EMAIL_CODES === '1', log: jsonLog }),
    verifier: new CognitoIdTokenVerifier(userPoolId, clientId),
    kv: new DynamoKV(requireEnv(env, 'TABLE_NAME')),
    db: dsqlFromEnv(env, 'fh_api'),
    // without it (a stack deployed before the image function existed) pictures cannot be added
    images: env.IMAGE_FUNCTION ? new LambdaImageProcessor(env.IMAGE_FUNCTION) : undefined,
    blobs: new S3BlobStore(requireEnv(env, 'DATA_BUCKET')),
    // optional so a stack deployed before the archive grant existed keeps working (copies then answer 404)
    archive: env.ARCHIVE_BUCKET ? new S3BlobStore(env.ARCHIVE_BUCKET) : undefined,
    // security notices go out through SES from the stack's verified domain; without EMAIL_FROM (a stack
    // deployed before this existed) they are logged as not sent
    mailer: env.EMAIL_FROM ? new SesMailer(env.EMAIL_FROM, { configurationSet: env.EMAIL_CONFIGURATION_SET || undefined }) : undefined,
    // pictures and scans an assistant names by their web address: straight out to the internet, no role and no bucket
    web: createWebFetcher(),
    // without it (a stack deployed before the copy function existed) nothing is asked for
    startCopies: env.COPY_FUNCTION ? lambdaCopyStarter(env.COPY_FUNCTION) : undefined,
    log: jsonLog,
  };
}
