/**
 * All the mail of a self-hosted site: what the API sends (notices, invitations: the Mailer port) and what Cognito sends on
 * AWS (registration codes, sign-in codes, codes for a new password), with the same words (core/email-templates.ts).
 * Everything together is held to so many a day: a mail provider closes an account that sends too much.
 */
import type { EmailSite, EmailTemplate } from '../core/email-templates';
import { invitationEmail, signInCodeEmail, verificationEmail } from '../core/email-templates';
import { allowToday } from '../core/rate';
import type { CodeKind } from '../identity/provider';
import type { KV, MailMessage, Mailer } from '../ports';
import type { SmtpConfig } from './config';
import type { SmtpServer } from './smtp';
import { sendMail } from './smtp';

export class MailLimitError extends Error {
  constructor() {
    super('the mail of the day is used up');
    this.name = 'MailLimit';
  }
}

const words: Record<CodeKind, { template: (s: EmailSite) => EmailTemplate; text: (code: string, s: EmailSite, email: string) => string }> = {
  confirm: {
    template: invitationEmail,
    text: (code, s, email) => `Welcome to ${s.siteTitle}. Here is your code. It works for one day.\n\n${code}\n\nIf you just registered: type it in on the page where you registered, in the same browser.\nIf a family administrator made your account: sign in at ${s.siteUrl}/login with ${email} and this code as your password.`,
  },
  signin: { template: signInCodeEmail, text: (code, s) => `Type this code into the sign-in page to finish signing in. It works once, for a few minutes.\n\n${code}\n\nWas this not you? Then somebody may know your password: tell a family administrator, or change it on your account page at ${s.siteUrl}.` },
  reset: { template: verificationEmail, text: (code, s) => `Here is the code you asked for.\n\n${code}\n\nType it in on the page that asked for it, or start again at ${s.siteUrl}/login. If you did not ask for this, you can ignore this email: your password has not changed.` },
};

/**
 * What may be used up by what, out of the day's mail: notices, invitations and registration codes leave two fifths for codes, and codes for a
 * new password, which anybody may ask for, leave a fifth for sign-ins, which take a right password.
 */
const SHARE = { other: 0.6, reset: 0.8, signin: 1 } as const;

export interface SiteMail extends Mailer {
  sendCode(kind: CodeKind, email: string, code: string): Promise<void>;
}

export function siteMail(config: SmtpConfig & Pick<SmtpServer, 'ca' | 'timeoutMs'>, site: { title: string; origin: string }, kv: KV, now: () => number = Date.now): SiteMail {
  const about: EmailSite = { siteTitle: site.title, siteUrl: site.origin, emailCodes: true };
  const name = new URL(site.origin).hostname.replace(/^\[|\]$/g, '');
  const send = async (message: MailMessage, what: keyof typeof SHARE = 'other'): Promise<void> => {
    // from the smallest share outwards, so that what is refused there has taken nothing from the others
    const shares = (['other', 'reset', 'signin'] as const).slice((['other', 'reset', 'signin'] as const).indexOf(what));
    for (const s of shares) if (!(await allowToday(kv, 'site', `mail-${s}`, Math.max(1, Math.floor(config.perDay * SHARE[s])), now()))) throw new MailLimitError();
    await sendMail(config, { ...message, from: config.from, fromName: site.title, site: /^[A-Za-z0-9.-]+$/.test(name) ? name : 'localhost' });
  };
  return {
    send: (message) => send(message),
    async sendCode(kind, email, code) {
      const { subject, body } = words[kind].template(about);
      // (functions, since `$&` in what is put in would mean something to `replace`)
      await send({ to: email, subject, html: body.replace('{####}', () => code).replace('{username}', () => email.replace(/&/g, '&amp;').replace(/</g, '&lt;')), text: words[kind].text(code, about, email) }, kind === 'confirm' ? 'other' : kind);
    },
  };
}
