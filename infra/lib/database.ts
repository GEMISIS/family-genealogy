import { RemovalPolicy, Tags, Validations } from 'aws-cdk-lib';
import { CfnCluster } from 'aws-cdk-lib/aws-dsql';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

/** PostgreSQL database name of every Aurora DSQL cluster, and its port. Part of the contract. */
export const DSQL_DATABASE = 'postgres';
export const DSQL_PORT = 5432;

export interface DatabaseProps {
  /**
   * Days of point-in-time recovery, 0 to 35. Continuous backup storage is billed and is not part
   * of the free tier; 0 switches point-in-time recovery off (the nightly export to S3 remains).
   */
  recoveryDays: number;
}

/**
 * The family tree: one single-Region Aurora DSQL cluster. Serverless and reached over its public
 * endpoint with TLS, so there is no VPC, no subnet and no password: a connection is opened with a
 * short-lived token signed by the caller's IAM role.
 *
 * Two layers decide what a caller may do. IAM decides whether a role may connect at all
 * (`dsql:DbConnect`, granted here to the Lambda roles). Inside the database, scripts/db-migrate.ts
 * maps each Lambda role to one database role (`AWS IAM GRANT fh_api|fh_export|fh_copier TO '<role arn>'`)
 * and gives that database role its table privileges. `dsql:DbConnectAdmin`, which is the `admin`
 * database role, is never granted by this stack: migrations run from the owner's machine.
 *
 * Encrypted at rest with the AWS-owned key (the default; a customer managed key would be a fixed
 * monthly cost). Deletion protection on and RETAINed: deleting the stack never deletes the tree.
 */
export class Database extends Construct {
  readonly cluster: CfnCluster;
  /** `<identifier>.dsql.<region>.on.aws`: the host to connect to (port 5432, database `postgres`, TLS). */
  readonly endpoint: string;
  readonly clusterArn: string;
  readonly identifier: string;

  constructor(scope: Construct, id: string, props: DatabaseProps) {
    super(scope, id);
    const days = props.recoveryDays;
    if (!Number.isInteger(days) || days < 0 || days > 35) {
      throw new Error(`Database: recoveryDays must be a whole number from 0 to 35 (got ${days})`);
    }

    this.cluster = new CfnCluster(this, 'Cluster', { deletionProtectionEnabled: true });
    // Not a property of the L1 construct in this aws-cdk-lib yet, hence the override. Always
    // written, 0 included, so that switching recovery off is an explicit change in the template.
    this.cluster.addPropertyOverride('RecoveryPeriodInDays', days);
    // The CDK checks each template against the resource schemas that ship with aws-cdk-lib, and that
    // copy of the AWS::DSQL::Cluster schema is older than the property, so synth reports it as
    // unexpected. CloudFormation itself accepts it (TemplateReference, AWS::DSQL::Cluster). Delete
    // this acknowledgement and the override when CfnClusterProps has recoveryPeriodInDays.
    Validations.of(this.cluster).acknowledge({
      id: 'CloudFormation-Validate::F3002',
      reason: 'RecoveryPeriodInDays is a documented property of AWS::DSQL::Cluster that the schema bundled with this aws-cdk-lib does not list yet.',
    });
    this.cluster.applyRemovalPolicy(RemovalPolicy.RETAIN);
    // the app-wide `project` tag reaches the cluster too; this one is the name the console shows
    Tags.of(this.cluster).add('Name', 'family-history');

    this.endpoint = this.cluster.attrEndpoint;
    this.clusterArn = this.cluster.attrResourceArn;
    this.identifier = this.cluster.attrIdentifier;
  }

  /**
   * Lets a role open connections as a database role that scripts/db-migrate.ts has mapped to it:
   * `dsql:DbConnect` on this cluster and nothing else. Without that mapping the token is refused.
   */
  grantConnect(grantee: iam.IGrantable): iam.Grant {
    return iam.Grant.addToPrincipal({
      grantee,
      actions: ['dsql:DbConnect'],
      resourceArns: [this.clusterArn],
    });
  }
}
