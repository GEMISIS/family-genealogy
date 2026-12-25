/**
 * The Mailer over Amazon SES (API v2, SendEmail). The from-address's domain is the verified SES
 * identity of the stack (infra/lib/email.ts); the function may send from that identity only.
 *
 * While the SES account is in its sandbox, mail to an address outside the verified domain is
 * refused: `send` throws, and core/notices.ts logs it and carries on.
 */
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { MailMessage, Mailer } from '../ports';

export class SesMailer implements Mailer {
  private readonly client: SESv2Client;

  constructor(
    private readonly from: string,
    private readonly opts: { configurationSet?: string; client?: SESv2Client } = {},
  ) {
    // a notice is sent while a request waits for it: one retry at most, and short timeouts
    this.client = opts.client ?? new SESv2Client({ maxAttempts: 2, requestHandler: { connectionTimeout: 1000, requestTimeout: 2500 } });
  }

  async send(message: MailMessage): Promise<void> {
    await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: this.from,
        Destination: { ToAddresses: [message.to] },
        ...(this.opts.configurationSet ? { ConfigurationSetName: this.opts.configurationSet } : {}),
        Content: {
          Simple: {
            Subject: { Data: message.subject, Charset: 'UTF-8' },
            Body: { Html: { Data: message.html, Charset: 'UTF-8' }, Text: { Data: message.text, Charset: 'UTF-8' } },
          },
        },
      }),
    );
  }
}
