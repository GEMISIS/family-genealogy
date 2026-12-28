/** Mailers that send nothing: one that keeps every message (tests), one that prints a line about it (local server). */
import type { MailMessage, Mailer } from '../ports';

/** Keeps every message in `sent`, oldest first. */
export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
}

/**
 * For the local dev server, where there is no mail server: one line per message, with its subject
 * and never its address or body. The one thing that cannot be done without is a link that is nowhere else (an
 * invitation's, the one for a new password): its address is printed too, and so is the code that proves a new address.
 */
export class ConsoleMailer implements Mailer {
  constructor(private readonly print: (line: string) => void = (line) => console.log(line)) {}

  async send(message: MailMessage): Promise<void> {
    this.print(`[local] email not sent (no mail server here): "${message.subject}"`);
    const link = /^https?:\/\/\S+\/(?:invite|new-password|address-back)#\S+$/m.exec(message.text)?.[0];
    if (link) this.print(`[local] the link in it: ${link}`);
    const code = /^Your code: (\d+)$/m.exec(message.text)?.[1];
    if (code) this.print(`[local] new-address code for ${message.to}: ${code}`);
  }
}
