import { type CfnElement, type Stack, Validations } from 'aws-cdk-lib';
import type * as lambda from 'aws-cdk-lib/aws-lambda';
import type { IConstruct } from 'constructs';

export interface NagTargets {
  dataBucket: IConstruct;
  table: IConstruct;
  archiveBucket: IConstruct;
  siteBucket: IConstruct;
  distribution: IConstruct;
  httpApi: IConstruct;
  userPool: IConstruct;
  apiFn: lambda.IFunction;
  exportFn: lambda.IFunction;
  imageFn: lambda.IFunction;
  copyFn: lambda.IFunction;
  /** Whether the web firewall is switched on (config `webFirewall`). */
  webFirewall: boolean;
}

/**
 * cdk-nag (AwsSolutions) acknowledgements, each with its justification. They are recorded as
 * construct metadata and only matter when the checks run (npx cdk synth -c nag=true).
 * Keep this list short: fix the finding instead whenever that is reasonable.
 */
export function addNagSuppressions(stack: Stack, t: NagTargets): void {
  const ack = (scope: IConstruct, id: string, reason: string) =>
    Validations.of(scope).acknowledge({ id: `AwsSolutions-${id}`, reason });
  // how cdk-nag renders a resource's ARN in IAM findings, e.g. <StorageTableB43FDCE7.Arn>
  const arnRef = (c: IConstruct) => `<${stack.getLogicalId(c.node.defaultChild as CfnElement)}.Arn>`;
  const tableArn = arnRef(t.table);
  const dataArn = arnRef(t.dataBucket);
  const archiveArn = arnRef(t.archiveBucket);

  // --- S3 -----------------------------------------------------------------------------------------
  for (const b of [t.dataBucket, t.archiveBucket, t.siteBucket]) {
    ack(b, 'S1', 'Server access logs are not kept for a small private site: buckets are private (BPA, OAC/IAM only), versioned where they hold data, and CloudTrail records management events. Revisit if usage grows.');
  }

  // --- CloudFront ----------------------------------------------------------------------------------
  ack(t.distribution, 'CFR1', 'No geo restriction: relatives live in several countries; everything except the app shell requires a login.');
  // with the web firewall on (lib/firewall.ts) there is nothing to acknowledge
  if (!t.webFirewall) {
    ack(t.distribution, 'CFR2', 'No WAF: switched off in the configuration (webFirewall: false) to avoid its monthly cost. API Gateway throttling (burst 50 / 20 rps) caps the load, but it is one bucket for the whole API: one anonymous client can use it up and hold the site at 429 for everyone, and nothing here stops that. Sign-in is also guarded by Cognito; self sign-up is off, and the API creates an account only for an invite an administrator made.');
  }
  ack(t.distribution, 'CFR3', 'Standard access logs would need an ACL-enabled bucket; API requests are logged by API Gateway access logs instead.');

  // --- API Gateway -----------------------------------------------------------------------------------
  ack(t.httpApi, 'APIG4', 'Authorization is enforced in the Lambda: session cookie (Cognito ID token verified with aws-jwt-verify) or hashed bearer token for /mcp. Auth, health, OAuth metadata and token routes must be public.');

  // --- Cognito ----------------------------------------------------------------------------------------
  ack(t.userPool, 'COG1', 'Spec password policy: min 10 characters, upper + lower case + digit, no symbol requirement (length matters more; relatives of all ages).');
  ack(t.userPool, 'COG8', 'Essentials feature plan: Plus (threat protection) is a per-user cost not justified for an invite-only family site.');

  // --- IAM wildcards produced by grant*() (the policies hang off each function's own role) ------------
  const roleOf = (fn: lambda.IFunction): IConstruct => fn.role ?? fn;
  ack(roleOf(t.apiFn), `IAM5[Resource::${tableArn}/index/*]`, 'Added by Table.grant*(): access to the table\'s own indexes (gsi1).');
  ack(roleOf(t.apiFn), 'IAM5[Action::s3:GetBucket*]', 'Added by Bucket.grantRead() on the private data and archive buckets only.');
  ack(roleOf(t.apiFn), 'IAM5[Action::s3:GetObject*]', 'Added by Bucket.grantRead(): GetObject/GetObjectVersion on media/* and uploads/* of the data bucket and sources/*, cache/* and web/* of the archive bucket only.');
  ack(roleOf(t.apiFn), 'IAM5[Action::s3:List*]', 'Added by Bucket.grantRead() on the data and archive buckets only (lets a missing key return 404 instead of 403, and lists the versions of an object that is being removed for good).');
  ack(roleOf(t.apiFn), `IAM5[Resource::${dataArn}/media/*]`, 'Images: the Lambda presigns GetObject URLs for them, and DeleteObject/DeleteObjectVersion when an admin removes a picture for good. One prefix.');
  ack(roleOf(t.apiFn), `IAM5[Resource::${dataArn}/uploads/*]`, 'Attachments: presigned PutObject into uploads/quarantine/, presigned GetObject, a copy to uploads/approved/ on approval, and DeleteObject/DeleteObjectVersion when an admin removes a file for good. One prefix.');
  ack(roleOf(t.apiFn), `IAM5[Resource::${archiveArn}/sources/*]`, 'Saved copies of sources: presigned GetObject URLs, PutObject for an approved scan copied in from uploads/approved/, and DeleteObject/DeleteObjectVersion when an admin removes a source file for good. One prefix.');
  ack(roleOf(t.apiFn), `IAM5[Resource::${archiveArn}/cache/*]`, 'Page text of sources saved by hand: presigned GetObject URLs, and DeleteObject/DeleteObjectVersion when an admin removes a source file for good. One prefix.');
  ack(roleOf(t.apiFn), `IAM5[Resource::${archiveArn}/web/*]`, 'Pages the site fetched itself: presigned GetObject URLs, and DeleteObject/DeleteObjectVersion when an admin removes a source file for good. One prefix.');
  ack(roleOf(t.copyFn), `IAM5[Resource::${archiveArn}/web/*]`, 'The copy function writes the web pages it fetched under web/ with PutObject and has no other S3 permission: the object keys are named by what was fetched, not known in advance. One prefix.');
  ack(roleOf(t.imageFn), `IAM5[Resource::${dataArn}/uploads/quarantine/*]`, 'The image function reads one uploaded picture and deletes it (every version) once it is re-encoded: the object keys are upload ids, not known in advance. One prefix.');
  ack(roleOf(t.imageFn), `IAM5[Resource::${dataArn}/uploads/attached/*]`, 'The image function writes the copy of an attached picture rewritten without its metadata (PutObject only) under uploads/attached/: the object keys are upload ids, not known in advance. One prefix.');
  ack(roleOf(t.imageFn), `IAM5[Resource::${dataArn}/media/*]`, 'The image function writes the re-encoded picture and its portrait crop under media/ (and reads a processed picture back to cut a new portrait). One prefix.');
  ack(roleOf(t.exportFn), `IAM5[Resource::${dataArn}/exports/*]`, 'The nightly export writes exports/<date>/<file> with PutObject and has no other S3 permission: the object keys are not known in advance. One prefix.');

  // --- CDK-managed helper functions (BucketDeployment) ---------------------------------------------------
  for (const c of stack.node.children.filter((c) => c.node.id.startsWith('Custom::CDKBucketDeployment'))) {
    ack(c, 'IAM4', 'CDK-managed BucketDeployment handler uses AWSLambdaBasicExecutionRole; not configurable.');
    ack(c, 'IAM5', 'CDK-managed BucketDeployment handler: reads the CDK asset bucket, writes/prunes the site bucket, invalidates the distribution.');
    ack(c, 'L1', 'Runtime chosen by aws-cdk-lib for its BucketDeployment handler.');
  }
}
