import { join } from 'node:path';
import { Annotations, Aws, CfnOutput, Duration, Fn, Stack, type StackProps } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as lambda from 'aws-cdk-lib/aws-lambda';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { Api } from './api';
import { Auth } from './auth';
import { type DeployConfig, REPO_ROOT } from './config';
import { Database } from './database';
import { Mail } from './email';
import { Firewall } from './firewall';
import { Monitoring } from './monitoring';
import { addNagSuppressions } from './nag';
import { serviceFunction } from './service-function';
import { Site, hasShareCard } from './site';
import { EXPORT_PREFIX, Storage } from './storage';

export interface FamilyHistoryStackProps extends StackProps {
  config: DeployConfig;
  /** Override web/ (tests only). */
  webDir?: string;
}

/** Database roles the Lambdas connect as. Created and mapped to their IAM roles by scripts/db-migrate.ts. */
export const API_DB_ROLE = 'fh_api';
export const EXPORT_DB_ROLE = 'fh_export';
export const COPIER_DB_ROLE = 'fh_copier';

function roleArn(fn: lambda.IFunction): string {
  if (!fn.role) throw new Error(`${fn.node.path} has no execution role`);
  return fn.role.roleArn;
}

export class FamilyHistoryStack extends Stack {
  constructor(scope: Construct, id: string, props: FamilyHistoryStackProps) {
    super(scope, id, props);
    const { config } = props;
    const siteOrigin = `https://${config.domainName}`;
    const webDir = props.webDir ?? join(REPO_ROOT, 'web');

    // --- DNS zone -------------------------------------------------------------------------------
    // Offline (CI / no credentials): placeholder zone so synth needs no AWS calls. Never deploy that.
    const hostedZone = config.offline
      ? route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
          hostedZoneId: 'Z00000000OFFLINE00000',
          zoneName: config.hostedZoneName,
        })
      : route53.HostedZone.fromLookup(this, 'Zone', { domainName: config.hostedZoneName });
    if (config.offline) {
      Annotations.of(this).addWarningV2('fh:offline', 'Offline synth: placeholder hosted zone. Do not deploy this template.');
    }

    // --- storage (RETAIN): buckets and the table for things that expire --------------------------
    const storage = new Storage(this, 'Storage');

    // --- database (RETAIN): the tree, in Aurora DSQL -----------------------------------------------
    const database = new Database(this, 'Database', { recoveryDays: config.dbRecoveryDays });

    // --- email: an SES domain identity, verified by three DKIM CNAME records in the zone ---------
    const mail = new Mail(this, 'Mail', { hostedZone, fromAddress: config.emailFrom });

    // --- auth: user pool (no self sign-up), client, admins group ---------------------------------
    const auth = new Auth(this, 'Auth', {
      siteTitle: config.siteTitle,
      siteUrl: siteOrigin,
      // only once the domain is verified and SES is out of its sandbox (docs/deploy.md)
      sesEmail: config.emailViaSes ? { fromAddress: mail.fromAddress, domain: mail.domain } : undefined,
    });
    if (config.emailViaSes) auth.userPool.node.addDependency(mail.identity);

    // What CloudFront shows the API: without it the function refuses a request (services/api/src/handler.ts), and with it
    // believes what is said of the viewer's address (services/api/src/core/caller.ts). It is the last part of this stack's
    // own id: never published, the same for as long as the stack lives (so the two always agree, whichever is deployed
    // first), and not in the repository. It is no password: who can read the account can read it, and all it opens is the
    // way past the firewall's limits per address, with every sign-in still to be made.
    const edgeKey = Fn.select(2, Fn.split('/', Aws.STACK_ID));

    // --- api Lambda -------------------------------------------------------------------------------
    const apiFn = serviceFunction(this, 'ApiFn', {
      entry: 'services/api/src/handler.ts',
      description: 'Family history API, MCP server and OAuth server',
      memorySize: 1024, // keeps the tree in memory between requests
      // a cold start loads the tree from the database; API Gateway gives up at 30 s
      timeout: Duration.seconds(29),
      maxConcurrency: config.apiMaxConcurrency,
      environment: {
        TABLE_NAME: storage.table.tableName,
        DATA_BUCKET: storage.dataBucket.bucketName,
        ARCHIVE_BUCKET: storage.archiveBucket.bucketName,
        DSQL_ENDPOINT: database.endpoint,
        DSQL_DB_ROLE: API_DB_ROLE,
        USER_POOL_ID: auth.userPool.userPoolId,
        USER_POOL_CLIENT_ID: auth.client.userPoolClientId,
        SITE_ORIGIN: siteOrigin,
        SITE_TITLE: config.siteTitle,
        ...(config.siteShortName ? { SITE_SHORT_NAME: config.siteShortName } : {}),
        // what the site's own link preview says and whether it has a card: a share link (/s/*) whose preview is over says the same
        ...(config.siteTagline ? { SITE_TAGLINE: config.siteTagline } : {}),
        SHARE_CARD: hasShareCard(webDir) ? '1' : '0',
        // one line for the foot of the signed-in pages (the public sign-in page does not carry it)
        ...(config.siteCredit ? { SITE_CREDIT: config.siteCredit } : {}),
        // '1': mail goes out from the site's own domain, to anyone: sign-in codes by email are the second factor unless
        // somebody chooses an app, and the site can send invitations itself
        EMAIL_CODES: config.emailViaSes ? '1' : '0',
        // how what members add about themselves is published (approve-first | publish-then-review)
        SELF_CONTRIBUTIONS: config.selfContributions,
        // the security notices (password reset, second step, admin rights, account disabled …) come from here
        EMAIL_FROM: mail.fromAddress,
        EMAIL_CONFIGURATION_SET: mail.configurationSet.configurationSetName,
        EDGE_KEY: edgeKey,
      },
    });
    // the database: may connect, as the database role scripts/db-migrate.ts maps to this IAM role
    database.grantConnect(apiFn);
    // things that expire (tokens, OAuth codes, rate counters, sign-ins waiting for a second factor)
    storage.table.grantReadWriteData(apiFn);

    const dataObjects = (prefix: string) => storage.dataBucket.arnForObjects(prefix);
    const archiveObjects = (prefix: string) => storage.archiveBucket.arnForObjects(prefix);
    const allow = (actions: string[], resources: string[]) => apiFn.addToRolePolicy(new iam.PolicyStatement({ actions, resources }));
    // Pictures: presigned image URLs are signed with this role.
    storage.dataBucket.grantRead(apiFn, 'media/*');
    // Attachments (scans sent with a suggestion or a report). The browser PUTs each file straight to
    // uploads/quarantine/ with a URL this role presigns (content type and exact length are signed into it);
    // the Lambda checks that the object arrived, moves a PDF to uploads/attached/ when the suggestion is sent
    // (pictures go there through the image function), hands out presigned download links, and copies an
    // approved file to uploads/approved/. That prefix only; no ACLs.
    storage.dataBucket.grantRead(apiFn, 'uploads/*');
    allow(['s3:PutObject'], [dataObjects('uploads/*')]);
    // the upload is a cross-origin PUT from the site's own pages, and from nowhere else
    storage.dataBucket.addCorsRule({ allowedMethods: [s3.HttpMethods.PUT], allowedOrigins: [siteOrigin], allowedHeaders: ['content-type'], maxAge: 3000 });
    // the lifecycle of uploads/ (quarantine: days; attached: six months) is in lib/storage.ts
    // Saved copies of sources: GET /api/sources/{n}/copy presigns one object under sources/ with this role;
    // cache/ is page text saved by hand (research/<branch>/cache).
    storage.archiveBucket.grantRead(apiFn, 'sources/*');
    storage.archiveBucket.grantRead(apiFn, 'cache/*');
    // web/ is what the copy function (below) fetched of the pages cited by sources that were added on the site.
    storage.archiveBucket.grantRead(apiFn, 'web/*');
    // An approved scan becomes a source file: a copy from uploads/approved/ in the data bucket (readable
    // above) to sources/ in the archive bucket.
    allow(['s3:PutObject'], [archiveObjects('sources/*')]);
    // An admin's "remove" deletes an upload, a picture or a source file for good, which in a versioned
    // bucket means deleting each version and delete marker by id (listing the versions is part of
    // grantRead's s3:List*). These prefixes only: not exports/, and nothing else in either bucket.
    allow(['s3:DeleteObject', 's3:DeleteObjectVersion'], [dataObjects('uploads/*'), dataObjects('media/*'), archiveObjects('sources/*'), archiveObjects('cache/*'), archiveObjects('web/*')]);
    auth.grantApiAccess(apiFn);
    // security notices and invitations: ses:SendEmail from the site's own address on its verified domain identity, nothing else
    mail.grantSend(apiFn);

    // --- image Lambda: re-encodes every picture a member uploads, before it is ever served ----------
    // Invoked by the api function only (never by a browser). It has no database, no user pool and no
    // other bucket: it reads one upload from quarantine, writes the re-encoded picture and its
    // portrait crop under media/ (or, for a picture attached to a suggestion, the same picture
    // without its metadata under uploads/attached/), and deletes the upload in every stored version.
    // It also draws the card of a share link's preview, from files deployed with it and a picture under media/.
    const imageFn = serviceFunction(this, 'ImageFn', {
      entry: 'services/api/src/imageHandler.ts',
      description: 'Family history: re-encodes uploaded pictures (strips metadata, resizes, cuts the portrait)',
      memorySize: 1536, // decoding a large photograph takes memory; sharp is fast with it
      timeout: Duration.seconds(60),
      environment: { DATA_BUCKET: storage.dataBucket.bucketName },
      sharp: true,
      assets: 'services/api/assets/card', // the photograph and the fonts of a link preview's card
    });
    imageFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:DeleteObject', 's3:DeleteObjectVersion'], resources: [dataObjects('uploads/quarantine/*')] }));
    imageFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:GetObject', 's3:PutObject'], resources: [dataObjects('media/*')] }));
    // the clean copy of an attached picture: written, never read or deleted, by this function
    imageFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [dataObjects('uploads/attached/*')] }));
    // deleting an upload for good means listing its versions first: that prefix only
    imageFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:ListBucketVersions'], resources: [storage.dataBucket.bucketArn], conditions: { StringLike: { 's3:prefix': ['uploads/quarantine/*'] } } }));
    // the api function may invoke exactly this function (its unqualified ARN: no versions, no aliases)
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [imageFn.functionArn] }));
    apiFn.addEnvironment('IMAGE_FUNCTION', imageFn.functionName);

    // --- copy Lambda: keeps a copy of each web page cited by a source that was added on the site --------
    // Invoked by the api function when such a source has just been added (it does not wait), and four times
    // a day for what is still wanted. It reaches the open web, at addresses members give, so it holds as
    // little as it can: the database as a role that sees sources and their files only, and PutObject under
    // one prefix. No user pool, no table, no VPC (Lambda's own way out to the internet costs nothing).
    const copyFn = serviceFunction(this, 'CopyFn', {
      entry: 'services/api/src/copyHandler.ts',
      description: 'Family history: saves a copy of each web page cited as a source on the site',
      memorySize: 512, // a PDF of 15 MB, or a page of 5 MB read into text
      timeout: Duration.minutes(5), // a run begins no new page after 200 s (services/api/src/core/web-copies.ts)
      environment: {
        DSQL_ENDPOINT: database.endpoint,
        DSQL_DB_ROLE: COPIER_DB_ROLE,
        ARCHIVE_BUCKET: storage.archiveBucket.bucketName,
      },
    });
    database.grantConnect(copyFn);
    copyFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [archiveObjects('web/*')] }));
    // a run that fails is not run again by Lambda: what it left is still wanted, and the next run takes it
    copyFn.configureAsyncInvoke({ retryAttempts: 0, maxEventAge: Duration.hours(1) });
    apiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [copyFn.functionArn] }));
    apiFn.addEnvironment('COPY_FUNCTION', copyFn.functionName);
    new events.Rule(this, 'CopySchedule', {
      description: 'Family history: fetch the cited web pages that have no saved copy yet',
      schedule: events.Schedule.cron({ minute: '40', hour: '1/6' }),
      targets: [new targets.LambdaFunction(copyFn, { retryAttempts: 0, maxEventAge: Duration.hours(1) })],
    });

    // --- export Lambda: a nightly copy of the database in the data bucket -------------------------
    const exportFn = serviceFunction(this, 'ExportFn', {
      entry: 'services/api/src/exportHandler.ts',
      description: 'Family history: nightly export of the database to S3',
      memorySize: 512,
      timeout: Duration.seconds(120),
      environment: {
        DSQL_ENDPOINT: database.endpoint,
        DSQL_DB_ROLE: EXPORT_DB_ROLE,
        EXPORT_BUCKET: storage.dataBucket.bucketName,
        EXPORT_PREFIX,
      },
    });
    database.grantConnect(exportFn);
    // writes exports/<date>/... and can read, list or delete nothing in the bucket
    exportFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['s3:PutObject'], resources: [dataObjects(`${EXPORT_PREFIX}*`)] }));
    new events.Rule(this, 'ExportSchedule', {
      description: 'Family history: export the database to S3 every night',
      schedule: events.Schedule.cron({ minute: '15', hour: '8' }), // 08:15 UTC, the small hours in the Americas
      // if the function cannot be invoked, try for an hour and leave it: tomorrow's run is a full export
      targets: [new targets.LambdaFunction(exportFn, { retryAttempts: 2, maxEventAge: Duration.hours(1) })],
    });

    // --- web firewall: a limit per address in front of CloudFront (can be switched off) -----------
    const firewall = config.webFirewall ? new Firewall(this, 'Firewall') : undefined;

    // --- budget and error alarms ---------------------------------------------------------------------
    const monitoring = new Monitoring(this, 'Monitoring', {
      budgetUsd: config.budgetUsd,
      alertEmail: config.alertEmail,
      apiFn,
      exportFn,
      blockedRequests: firewall?.blockedRequests(Duration.minutes(5)),
    });
    // an invitation to an address that does not exist, or one reported as spam, is told of at once
    if (monitoring.topic) mail.tellOf(monitoring.topic);
    if (!config.alertEmail) {
      Annotations.of(this).addInfo('infra/config.json has no alertEmail: the cost budget and the error alarms are created, and nobody is emailed by them.');
    }

    const api = new Api(this, 'Api', { handler: apiFn, firewalled: !!firewall });

    // --- site: bucket, certificate, CloudFront, DNS, app shell deployment ------------------------
    const site = new Site(this, 'Site', {
      domainName: config.domainName,
      hostedZone,
      siteTitle: config.siteTitle,
      siteShortName: config.siteShortName,
      siteTagline: config.siteTagline,
      webDir,
      apiOriginDomain: api.originDomain,
      edgeKey,
      dataBucket: storage.dataBucket,
      webAclArn: firewall?.arn,
    });

    // --- outputs (read by scripts/) -----------------------------------------------------------------
    const out = (id: string, value: string) => new CfnOutput(this, id, { value });
    out('SiteUrl', site.siteUrl);
    out('DistributionId', site.distribution.distributionId);
    out('SiteBucketName', site.bucket.bucketName);
    out('DataBucketName', storage.dataBucket.bucketName);
    out('ArchiveBucketName', storage.archiveBucket.bucketName);
    out('TableName', storage.table.tableName);
    out('UserPoolId', auth.userPool.userPoolId);
    out('UserPoolClientId', auth.client.userPoolClientId);
    out('EmailIdentity', mail.identity.emailIdentityName);
    out('EmailFrom', mail.fromAddress);
    // scripts/db-migrate.ts connects to the cluster and maps the database roles fh_api, fh_export
    // and fh_copier to the roles of the three Lambdas (AWS IAM GRANT), so it needs all of these
    out('DbEndpoint', database.endpoint);
    out('DbClusterId', database.identifier);
    out('DbClusterArn', database.clusterArn);
    out('ApiRoleArn', roleArn(apiFn));
    out('ExportRoleArn', roleArn(exportFn));
    out('CopierRoleArn', roleArn(copyFn));
    out('ExportFunctionName', exportFn.functionName);
    out('CopyFunctionName', copyFn.functionName);

    out('ImageFunctionName', imageFn.functionName);

    addNagSuppressions(this, {
      imageFn,
      copyFn,
      dataBucket: storage.dataBucket,
      table: storage.table,
      archiveBucket: storage.archiveBucket,
      siteBucket: site.bucket,
      distribution: site.distribution,
      httpApi: api.httpApi,
      userPool: auth.userPool,
      apiFn,
      exportFn,
      webFirewall: !!firewall,
    });
  }
}
