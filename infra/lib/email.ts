import * as iam from 'aws-cdk-lib/aws-iam';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as ses from 'aws-cdk-lib/aws-ses';
import { Construct } from 'constructs';

export interface MailProps {
  /** The existing public hosted zone. Only three `_domainkey` CNAME records are added to it. */
  hostedZone: route53.IHostedZone;
  /** The address the user pool's emails come from, e.g. `no-reply@example.org`. Its domain is the SES identity. */
  fromAddress: string;
}

/**
 * Amazon SES for the user pool's emails (confirmation, password reset and sign-in codes).
 *
 * One domain identity with Easy DKIM, verified by three CNAME records under `_domainkey.<domain>`.
 * Nothing else in the zone is touched: no MX record, no SPF/TXT record and no custom MAIL FROM
 * domain (which would need both). Mail therefore leaves with Amazon's own return path, SPF passes
 * for that, and DMARC passes on the DKIM signature, which is aligned with the domain.
 *
 * The identity does nothing until the pool is pointed at it (`emailViaSes` in infra/config.json),
 * and a new SES account can only send to verified addresses until production access is granted:
 * docs/deploy.md, "Email (SES) and two-factor sign-in".
 */
export class Mail extends Construct {
  readonly identity: ses.EmailIdentity;
  readonly fromAddress: string;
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
      feedbackForwarding: true, // bounces and complaints go to the sending account's contact
    });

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
   * `fromAddress`: the API function's security notices. No SendRawEmail, no other identity. While
   * the account is in the SES sandbox, SES also checks this permission against each recipient's
   * verified identity, so addresses on the domain itself work and others are refused until
   * production access is granted.
   */
  grantSend(grantee: iam.IGrantable): iam.Grant {
    return iam.Grant.addToPrincipal({
      grantee,
      actions: ['ses:SendEmail'],
      resourceArns: [this.identity.emailIdentityArn],
      conditions: { StringEquals: { 'ses:FromAddress': this.fromAddress } },
    });
  }
}
