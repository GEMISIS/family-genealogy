import * as iam from 'aws-cdk-lib/aws-iam';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as ses from 'aws-cdk-lib/aws-ses';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Stack } from 'aws-cdk-lib';
import { Construct } from 'constructs';

export interface MailProps {
  /** The existing public hosted zone. Only three `_domainkey` CNAME records are added to it. */
  hostedZone: route53.IHostedZone;
  /** The address the user pool's emails come from, e.g. `no-reply@example.org`. Its domain is the SES identity. */
  fromAddress: string;
}

/**
 * Amazon SES for the user pool's emails (confirmation, password reset and sign-in codes) and for those the api
 * sends itself (security notices, invitations).
 *
 * One domain identity with Easy DKIM, verified by three CNAME records under `_domainkey.<domain>`.
 * Nothing else in the zone is touched: no MX record, no SPF/TXT record and no custom MAIL FROM
 * domain (which would need both). Mail therefore leaves with Amazon's own return path, SPF passes
 * for that, and DMARC passes on the DKIM signature, which is aligned with the domain.
 *
 * What comes back: Amazon expects a sender to hear of bounces and complaints and to stop writing to such addresses. The
 * api's own mail, which goes to addresses an administrator typed, carries a configuration set: Amazon keeps a list of the
 * addresses that bounced or complained and sends them nothing more, and tells the alert topic of each (`tellOf`). The
 * user pool writes only to members and to people who are registering; it does not carry the set, because Cognito's own role
 * would need rights on it, and no sign-in code should hang on that. The account's bounce and complaint rates, which count all
 * mail, are watched in lib/monitoring.ts. (Amazon's forwarding by email, left on, writes to the from-address, which
 * nobody reads unless the domain has a mailbox of that name.)
 *
 * The identity does nothing until the pool is pointed at it (`emailViaSes` in infra/config.json),
 * and a new SES account can only send to verified addresses until production access is granted:
 * docs/deploy.md, "Email (SES) and two-factor sign-in".
 */
export class Mail extends Construct {
  readonly identity: ses.EmailIdentity;
  readonly fromAddress: string;
  /** What the api's own mail is sent with. */
  readonly configurationSet: ses.ConfigurationSet;
  /** The verified domain: the part of `fromAddress` after the @. */
  readonly domain: string;

  constructor(scope: Construct, id: string, props: MailProps) {
    super(scope, id);
    this.fromAddress = props.fromAddress;
    this.domain = props.fromAddress.split('@')[1];

    this.identity = new ses.EmailIdentity(this, 'Identity', {
      // Identity.domain, not publicHostedZone: the from-address may sit on a name inside the zone,
      // and the records are written out below so it is plain what this adds to DNS.
      identity: ses.Identity.domain(this.domain),
      dkimSigning: true,
      feedbackForwarding: true, // to the from-address (see above): Amazon wants one way at least
    });
    this.configurationSet = new ses.ConfigurationSet(this, 'OwnMail', { suppressionReasons: ses.SuppressionReasons.BOUNCES_AND_COMPLAINTS });

    this.identity.dkimRecords.forEach((record, i) => {
      new route53.CfnRecordSet(this, `Dkim${i + 1}`, {
        hostedZoneId: props.hostedZone.hostedZoneId,
        name: record.name,
        type: 'CNAME',
        resourceRecords: [record.value],
        ttl: '1800',
      });
    });
  }

  /**
   * Lets `grantee` send email (SES v2 SendEmail, simple content) from this identity, and only from
   * `fromAddress`, with the configuration set above: the API function's security notices and invitations. No SendRawEmail, no other identity. While
   * the account is in the SES sandbox, SES also checks this permission against each recipient's
   * verified identity, so addresses on the domain itself work and others are refused until
   * production access is granted.
   */
  grantSend(grantee: iam.IGrantable): iam.Grant {
    return iam.Grant.addToPrincipal({
      grantee,
      actions: ['ses:SendEmail'],
      resourceArns: [this.identity.emailIdentityArn, this.configurationSetArn],
      conditions: { StringEquals: { 'ses:FromAddress': this.fromAddress } },
    });
  }

  private get configurationSetArn(): string {
    return Stack.of(this).formatArn({ service: 'ses', resource: 'configuration-set', resourceName: this.configurationSet.configurationSetName });
  }

  /** Each bounce and complaint about the api's own mail goes to this topic, and so to whoever is told when something fails. */
  tellOf(topic: sns.Topic): void {
    topic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowBouncesOfThisSite',
        actions: ['sns:Publish'],
        principals: [new iam.ServicePrincipal('ses.amazonaws.com')],
        resources: [topic.topicArn],
        conditions: { StringEquals: { 'aws:SourceAccount': Stack.of(this).account, 'aws:SourceArn': this.configurationSetArn } },
      }),
    );
    const destination = this.configurationSet.addEventDestination('Returned', { destination: ses.EventDestination.snsTopic(topic), events: [ses.EmailSendingEvent.BOUNCE, ses.EmailSendingEvent.COMPLAINT] });
    // SES asks the topic whether it may write there when the destination is made
    destination.node.addDependency(topic);
  }
}
