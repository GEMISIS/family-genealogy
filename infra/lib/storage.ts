import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import { EXPORT_RETENTION_DAYS, OLD_VERSION_DAYS, UPLOAD_ATTACHED_DAYS, UPLOAD_QUARANTINE_DAYS } from '../../services/api/src/core/limits';

// (how long things are kept is the same for a self-hosted site, whose own process sweeps its folder)
export { EXPORT_RETENTION_DAYS, UPLOAD_ATTACHED_DAYS, UPLOAD_QUARANTINE_DAYS };

/** Name of the table's single global secondary index (keys gsi1pk / gsi1sk). Part of the contract. */
export const GSI1 = 'gsi1';

/** Where the nightly database export is written in the data bucket, and how long it is kept. */
export const EXPORT_PREFIX = 'exports/';

/**
 * Attachments in the data bucket. quarantine/ holds what a browser has just uploaded, exactly as it
 * was sent (a phone photograph with the GPS position of where it was taken); nothing reads it but the
 * API and the image function, and only until the upload is used: a suggestion moves its files to
 * attached/ (pictures rewritten without metadata), a story picture is re-encoded into media/. An
 * upload row nobody used is forgotten after 2 days (services/api/src/core/uploads.ts UNATTACHED_DAYS).
 */
export const UPLOAD_QUARANTINE_PREFIX = 'uploads/quarantine/';
export const UPLOAD_ATTACHED_PREFIX = 'uploads/attached/';

/**
 * Stateful storage beside the database (infra/lib/database.ts holds the tree itself): the pictures,
 * uploads and database exports, the source archive, and the DynamoDB table for things that expire.
 * Everything here is RETAINed when the stack is deleted.
 */
export class Storage extends Construct {
  /**
   * media/* images (the api Lambda hands out presigned URLs), uploads/* (attachments: quarantine/
   * is written by presigned PUTs from the site and expires within days; attached/ holds the files
   * of sent suggestions, pictures rewritten without metadata by the image Lambda; approved/ is
   * copied there from attached/ by the api Lambda when an admin approves) and exports/<date>/ (the
   * nightly export of the database, written by the export Lambda and by nothing else). The CORS
   * rule is added by the stack, which knows the site's origin.
   */
  readonly dataBucket: s3.Bucket;
  /**
   * Saved copies of sources: sources/* (synced from <workspace>/archive by scripts/sync-archive.ts,
   * and approved scans copied in by the api Lambda), cache/* (page text saved by hand) and web/*
   * (pages cited on the site, fetched by the copy Lambda). The api Lambda presigns short-lived GET links to them.
   */
  readonly archiveBucket: s3.Bucket;
  /** Things that expire: tokens, OAuth codes, rate counters, sign-ins waiting for their second factor. */
  readonly table: dynamodb.TableV2;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    const privateBucket = (bucketId: string, noncurrentDays: number) =>
      new s3.Bucket(this, bucketId, {
        blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
        objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
        encryption: s3.BucketEncryption.S3_MANAGED,
        enforceSSL: true,
        minimumTLSVersion: 1.2,
        versioned: true,
        removalPolicy: RemovalPolicy.RETAIN,
        lifecycleRules: [
          { abortIncompleteMultipartUploadAfter: Duration.days(7) },
          // old versions are kept long enough to undo a bad publish/sync, then expire
          { noncurrentVersionExpiration: Duration.days(noncurrentDays) },
        ],
      });

    this.dataBucket = privateBucket('DataBucket', OLD_VERSION_DAYS.data);
    this.archiveBucket = privateBucket('ArchiveBucket', OLD_VERSION_DAYS.archive);

    // Database exports: a night's export leaves after 35 days. The bucket is versioned, so that
    // expiry only puts a delete marker on top; the version underneath goes one day later, by this
    // rule and not by the bucket-wide 90 days above (where two rules cover an object, S3 applies
    // the shorter expiry). S3 then removes the delete marker too, once it is all that is left of
    // the object. An export written twice on one day keeps its first copy for a day.
    this.dataBucket.addLifecycleRule({
      id: 'expire-database-exports',
      prefix: EXPORT_PREFIX,
      expiration: Duration.days(EXPORT_RETENTION_DAYS),
      noncurrentVersionExpiration: Duration.days(1),
    });

    // Uploads as they were sent (with any GPS position a phone wrote into them) do not stay: what is
    // still in quarantine after 3 days was never used (an upload row lives 2), and the version a
    // versioned bucket keeps under the delete marker goes a day later, not after the bucket-wide 90.
    // The API and the image function delete a used upload themselves, every version, at once.
    this.dataBucket.addLifecycleRule({
      id: 'expire-upload-quarantine',
      prefix: UPLOAD_QUARANTINE_PREFIX,
      expiration: Duration.days(UPLOAD_QUARANTINE_DAYS),
      noncurrentVersionExpiration: Duration.days(1),
    });
    // Files of suggestions that were never approved (rejected, withdrawn, or still undecided) leave
    // after six months, as they always did; an approved file has its copy under approved/, which stays.
    this.dataBucket.addLifecycleRule({
      id: 'expire-upload-attached',
      prefix: UPLOAD_ATTACHED_PREFIX,
      expiration: Duration.days(UPLOAD_ATTACHED_DAYS),
      noncurrentVersionExpiration: Duration.days(1),
    });
    // ...and the delete markers those expiries leave, once nothing is under them (S3 does not allow
    // this in a rule that also has an expiration).
    this.dataBucket.addLifecycleRule({ id: 'expire-upload-delete-markers', prefix: 'uploads/', expiredObjectDeleteMarker: true });

    this.table = new dynamodb.TableV2(this, 'Table', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'sk', type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'ttl',
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
      globalSecondaryIndexes: [
        {
          indexName: GSI1,
          partitionKey: { name: 'gsi1pk', type: dynamodb.AttributeType.STRING },
          sortKey: { name: 'gsi1sk', type: dynamodb.AttributeType.STRING },
          projectionType: dynamodb.ProjectionType.ALL,
        },
      ],
    });
  }
}
