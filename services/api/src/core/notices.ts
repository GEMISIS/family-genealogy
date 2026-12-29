/**
 * Security notices: a short email to an account's own address after something important about the
 * account has changed (its password, its second sign-in step, its address, its admin rights, or
 * whether it may sign in at all). Never for an ordinary sign-in.
 *
 * Each notice says what changed and when (UTC), that there is nothing to do if it was the account
 * holder, and what to do if it was not. It never carries a password, a code, an IP address or the
 * name of anybody else.
 *
 * The look is the same family as the emails Amazon Cognito sends (infra/lib/email-templates.ts, a
 * separate workspace, so the layout is repeated here rather than imported): a light card on a soft
 * background, the site's dark green header band and button, serif headings, tables and inline
 * styles only, no images, scripts or tracking. Every notice also has a plain-text alternative.
 *
 * One notice here is not about security: `tagDeclined`, which tells a member that an administrator turned
 * down their suggestion of a name for a photograph, and why. It is kept beside the security notices as a
 * small sibling (`renderTagDeclined`, `NoticeService.tagDeclined`) because it shares the layout and the
 * sending rules below; it carries a link to the picture, the reason when an administrator typed it, and nobody's name.
 *
 * Sending never fails or holds up the request that caused it: `send` catches every error, waits
 * at most `timeoutMs`, and logs one line (`notice_sent` / `notice_failed`) with the notice's kind
 * and no address. Until the SES account has production access, mail to addresses outside the
 * site's own domain is refused and shows up here as `notice_failed`.
 */
import type { SentTo } from '../oauth/sent-to';
import { hostNote, shortHost } from '../oauth/sent-to';
import type { Mailer, MailMessage } from '../ports';

export type Notice =
  | { kind: 'password-changed' }
  | { kind: 'password-reset' }
  /** An authenticator app was set up (first time or again); `emailBackup`: emailed codes were turned on with it. */
  | { kind: 'authenticator-set-up'; emailBackup?: boolean }
  | { kind: 'email-codes-on' }
  | { kind: 'email-codes-off' }
  /** `assistants`: they and the personal tokens were ended with it. */
  | { kind: 'second-step-reset'; assistants?: boolean }
  /** The same where sign-in codes are emailed: an administrator helps a member in again. `link`: the secret of the page that lets them choose a new password (core/sign-in-help.ts). */
  | { kind: 'sign-in-help'; link: string; days: number; assistants: boolean }
  /** The password of an account that has just been joined was cleared, because another with the invitation's link had set theirs (routes/auth.ts `join`). */
  | { kind: 'password-again'; link: string; days: number }
  /** To the administrator whose invitation it was. */
  | { kind: 'invitation-taken-up'; person: string; email: string }
  /** To the address there is: another was asked for (core/address-change.ts). Shown masked only. */
  | { kind: 'address-asked'; newAddress: string }
  /** To the old address. `newAddress` is shown masked only; `link`: the secret of the page that puts the old one back. */
  | { kind: 'email-changed-old'; newAddress: string; link: string; days: number }
  /** The old address was put back: to it, and to the one that had taken its place. */
  | { kind: 'address-put-back' }
  | { kind: 'address-no-longer' }
  | { kind: 'email-changed-new' }
  | { kind: 'admin-granted' }
  | { kind: 'admin-removed' }
  /** An app was allowed to read the record as the account holder. `app`: what it calls itself (its own claim, or null); `to`: where it sends people, which is the fact. */
  | { kind: 'assistant-connected'; app: string | null; to: SentTo }
  /** The account holder let one connected assistant (then `app` and `to` say which), or one personal token, act with their administrator rights. */
  | { kind: 'assistant-admin-connection'; app?: string | null; to?: SentTo }
  /** The account holder let one connected assistant, or one personal token, make changes without review. */
  | { kind: 'assistant-changes-connection'; app?: string | null; to?: SentTo }
  /** An assistant used them to make an invite. */
  | { kind: 'assistant-invite' }
  | { kind: 'token-created' }
  /** An administrator signed the account out of every browser; `assistants`: its assistants and tokens were ended too. */
  | { kind: 'signed-out-by-admin'; assistants: boolean }
  | { kind: 'account-disabled' }
  | { kind: 'account-enabled' }
  | { kind: 'account-removed' };

export type NoticeKind = Notice['kind'];

export interface NoticeSite {
  siteTitle: string;
  /** https origin without a trailing slash. */
  siteOrigin: string;
}

// ---------------------------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------------------------

const SUBJECT_MAX = 140;

const OAK = '#1f4a32';
const BAND = '#17261c';
const INK = '#1d2820';
const MUTED = '#56645a';
const PAPER = '#e6ebdf';
const CARD = '#fbfcf8';
const RULE = '#d3dbcb';
const WASH = '#eef2e8';
const SERIF = "Georgia,'Times New Roman',serif";
const SANS = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** e.g. "25 December 2026 at 14:05 UTC". */
export function whenUtc(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${hh}:${mm} UTC`;
}

/** An address with all but the first letter of its local part hidden: `g•••@example.org`. */
export function maskEmail(address: string): string {
  const at = address.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${address[0]}•••${address.slice(at)}`;
}

/** The same with the host hidden too (`g•••@e•••.org`): whoever typed the address chose its host, which must not say anything to whoever reads the notice. */
export function maskWhole(address: string): string {
  const host = /@([^@.])[^@]*\.([a-z]{2,10})$/i.exec(address);
  return host ? `${address[0]}•••@${host[1]}•••.${host[2]}` : '•••';
}

const origin = (site: NoticeSite) => site.siteOrigin.replace(/\/+$/, '');
/* the clean addresses of the sign-in pages (mail sent earlier links to /#login and /#forgot, which still lead there) */
const route = (site: NoticeSite, name: 'login' | 'forgot') => `${origin(site)}/${name === 'forgot' ? 'forgot-password' : name}`;
const plainAddress = (site: NoticeSite) => origin(site).replace(/^https?:\/\//, '');
/** One line for headers and subjects: no line breaks. */
const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim();

const p = (html: string, extra = ''): string => `<p style="margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:1.55;color:${INK};${extra}">${html}</p>`;

const h2 = (text: string): string => `<h2 style="margin:24px 0 8px;font-family:${SERIF};font-weight:normal;font-size:19px;line-height:1.3;color:${OAK};">${text}</h2>`;

/** The "what / when" box. Values are HTML already escaped. */
function facts(rows: [string, string][]): string {
  const cells = rows
    .map(
      ([k, v], i) =>
        `<tr><td valign="top" width="72" style="padding:${i ? '8px' : '0'} 12px 0 0;font-family:${SANS};font-size:14px;line-height:1.5;color:${MUTED};">${k}</td><td valign="top" style="padding:${i ? '8px' : '0'} 0 0;font-family:${SANS};font-size:16px;line-height:1.5;color:${INK};font-weight:bold;">${v}</td></tr>`,
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;"><tr><td style="background:${WASH};border:1px solid ${RULE};border-radius:8px;padding:14px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${cells}</table>
</td></tr></table>`;
}

function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 20px;"><tr><td bgcolor="${OAK}" style="background:${OAK};border-radius:6px;">
<a href="${href}" style="display:inline-block;padding:13px 26px;font-family:${SANS};font-size:16px;font-weight:bold;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:6px;">${label}</a>
</td></tr></table>`;
}

function steps(items: string[]): string {
  const rows = items
    .map(
      (t, i) =>
        `<tr><td valign="top" width="28" style="padding:0 0 8px;font-family:${SANS};font-size:16px;line-height:1.55;font-weight:bold;color:${OAK};">${i + 1}.</td><td valign="top" style="padding:0 0 8px;font-family:${SANS};font-size:16px;line-height:1.55;color:${INK};">${t}</td></tr>`,
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px;">${rows}</table>`;
}

function layout(site: NoticeSite, preheader: string, heading: string, inner: string): string {
  const title = escapeHtml(site.siteTitle);
  const address = escapeHtml(plainAddress(site));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${title}</title></head>
<body style="margin:0;padding:0;background:${PAPER};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${PAPER};font-size:1px;line-height:1px;">${escapeHtml(preheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAPER}" style="background:${PAPER};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;">
<tr><td bgcolor="${BAND}" style="background:${BAND};border-radius:10px 10px 0 0;padding:22px 28px;font-family:${SERIF};font-size:24px;line-height:1.25;color:#e4e9dd;">${title}</td></tr>
<tr><td bgcolor="${CARD}" style="background:${CARD};border:1px solid ${RULE};border-top:0;border-radius:0 0 10px 10px;padding:28px 28px 20px;">
<h1 style="margin:0 0 16px;font-family:${SERIF};font-weight:normal;font-size:26px;line-height:1.25;color:${INK};">${escapeHtml(heading)}</h1>
${inner}
</td></tr>
<tr><td style="padding:18px 28px 0;text-align:center;font-family:${SANS};font-size:13px;line-height:1.5;color:${MUTED};">
<strong style="color:${INK};">${title}</strong><br>${address}<br>This is a private family record. Relatives join by invitation.
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/**
 * Who could have made the change, which decides the "if this was not you" part:
 *  own:   the account holder (password, second step, address): reset the password, tell an administrator;
 *  admin: an administrator, at the holder's request or not: ask an administrator about it;
 *  final: the account can no longer sign in: no button, only who to ask.
 */
type Who = 'own' | 'admin' | 'final';

interface Spec {
  subject: string;
  heading: string;
  /** The "what" line of the box, plain text. */
  what: string;
  /** The opening sentence, plain text; `{site}` is replaced by the site's title. */
  lead: string;
  /** Further paragraphs, plain text, before "if this was you". */
  more?: string[];
  /** Further lines of the box, plain text. */
  rows?: [string, string][];
  who: Who;
}

/** The two things there are to say of an app: the name it gave itself (cut short, without figures or anything address-like) and the host it sends people to. */
function appRows(app: string | null | undefined, to: SentTo): [string, string][] {
  const name = mailName((app ?? '').replace(/\p{Nd}+/gu, ' '), 40);
  return [
    ['App', name ? `An app calling itself “${name}”` : 'An app that gives no name'],
    ['Goes to', to.host ? `${shortHost(to.host)} (${hostNote(to)})` : 'Not recorded'],
  ];
}
/** A mail program makes a link of a host by itself: not of one whose dots stand apart. */
const unlinked = (html: string): string => html.replace(/\.(?=[a-z0-9-])/gi, '<span>.</span>');

function specOf(n: Exclude<Notice, LetterNotice>): Spec {
  switch (n.kind) {
    case 'password-changed':
      return { subject: 'Your password was changed', heading: 'Your password was changed', what: 'Password changed', lead: 'The password of your account on {site} was changed from your account page.', who: 'own' };
    case 'password-reset':
      return { subject: 'Your password was reset', heading: 'Your password was reset', what: 'Password reset', lead: 'The password of your account on {site} was reset with a code or a link sent to this address.', who: 'own' };
    case 'authenticator-set-up':
      return {
        subject: 'An authenticator app was set up for your account',
        heading: 'Your second sign-in step was set up',
        what: n.emailBackup ? 'Authenticator app set up, emailed codes on' : 'Authenticator app set up',
        lead: 'An authenticator app was set up as the second step of signing in to your account on {site}. If an app was set up before, that one no longer works.',
        more: n.emailBackup ? ['Codes sent to this address were turned on as well, as a backup.'] : undefined,
        who: 'own',
      };
    case 'email-codes-on':
      return { subject: 'Emailed sign-in codes were turned on', heading: 'Emailed sign-in codes were turned on', what: 'Emailed codes turned on', lead: 'Codes sent to this address are now the second step of signing in to your account on {site}. An authenticator app that was set up before does not work any more.', who: 'own' };
    case 'email-codes-off':
      return { subject: 'Emailed sign-in codes were turned off', heading: 'Emailed sign-in codes were turned off', what: 'Emailed codes turned off', lead: 'Codes sent to this address can no longer be used as the second step of signing in to your account on {site}.', who: 'own' };
    case 'second-step-reset':
      return {
        subject: 'Your second sign-in step was reset',
        heading: 'Your second sign-in step was reset',
        what: 'Second step reset by an administrator',
        lead: 'A family administrator reset the second step of signing in to your account on {site}, and you were signed out of every browser.',
        more: ['The next time you sign in, you will be asked to set it up again, for example with an authenticator app on your phone.', ...(n.assistants === undefined ? [] : [CONNECTED(n.assistants)])],
        who: 'admin',
      };
    case 'email-changed-new':
      return { subject: 'This is now your sign-in address', heading: 'This is your new sign-in address', what: 'Email address changed', lead: 'This address is now the one you sign in to {site} with. Messages about your account will come here.', who: 'own' };
    case 'admin-granted':
      return { subject: 'You are now an administrator', heading: 'You are now an administrator', what: 'Administrator rights given', lead: 'A family administrator gave your account on {site} administrator rights. They take effect the next time you sign in or reload the site.', who: 'admin' };
    case 'admin-removed':
      return { subject: 'Your administrator rights were removed', heading: 'Your administrator rights were removed', what: 'Administrator rights removed', lead: 'A family administrator removed the administrator rights of your account on {site}. You can still sign in as a member.', who: 'admin' };
    case 'assistant-connected':
      return {
        subject: 'An app was connected to your account',
        heading: 'An app was connected to your account',
        what: 'App allowed to read the record as you',
        lead: 'An app was allowed to use your account on {site}. It can read the family record as you see it, and send suggestions in your name.',
        rows: appRows(n.app, n.to),
        more: [
          ...(n.to.kind === 'other' ? ['This site does not know the address it goes to. Any app can give itself any name, that of a well-known assistant too: only the address is certain.'] : []),
          'If you did not mean to connect it, or do not recognise the address, remove it now: your account page lists your connected assistants, under AI assistant, and Remove access ends it at once.',
        ],
        who: 'own',
      };
    case 'assistant-admin-connection':
      return { subject: 'An assistant may now act as an administrator', heading: 'An assistant may now act as an administrator', what: 'One assistant given your administrator rights', ...(n.to ? { rows: appRows(n.app, n.to) } : {}), lead: 'One of the AI assistants or access tokens connected to your account on {site} was given your administrator rights.', more: ['It can change the family record at once, read what waits for review and decide what you or your own assistants sent, see and disable accounts, and make invites. Your account page shows which assistants have these rights, and you can switch each off there at any time.'], who: 'own' };
    case 'assistant-changes-connection':
      return { subject: 'An assistant may now make changes in your name', heading: 'An assistant may now make changes in your name', what: 'One assistant may make changes without review', ...(n.to ? { rows: appRows(n.app, n.to) } : {}), lead: 'One of the AI assistants or access tokens connected to your account on {site} may now change the family record without anybody looking first.', more: ['What it changes shows to the family straight away, as if you had made the change yourself, and is kept in the change log. It cannot remove anybody from the tree. Your account page shows which assistants may do this, under AI assistant, and you can switch each off there at any time.'], who: 'own' };
    case 'assistant-invite':
      return { subject: 'An invite was made through your assistant', heading: 'An invite was made through your assistant', what: 'Invite made by an assistant', lead: 'An AI assistant that acts with your administrator rights on {site} made an invite for one relative.', more: ['Whoever opens its link joins the site as that relative. The assistant was not given the link: you get it on the Invites page, which shows who the invite is for and that an assistant made it, and you can revoke it there. It keeps working when you switch the assistant’s rights off.'], who: 'own' };
    case 'token-created':
      return { subject: 'A personal access token was made', heading: 'A personal access token was made', what: 'Personal access token made', lead: 'A personal access token was made on your account page on {site}. Whoever has it can read the family record as you, without signing in.', more: ['Your account page lists your tokens, under Advanced, and you can revoke any of them there.'], who: 'own' };
    case 'signed-out-by-admin':
      return { subject: 'You were signed out everywhere', heading: 'You were signed out everywhere', what: n.assistants ? 'Signed out everywhere, assistants disconnected' : 'Signed out everywhere', lead: `A family administrator signed your account on {site} out on every device${n.assistants ? ', and disconnected your assistants and personal access tokens' : ''}. Your password and your second sign-in step are as they were: sign in again as usual.`, who: 'admin' };
    case 'account-disabled':
      return { subject: 'Your account was disabled', heading: 'Your account was disabled', what: 'Account disabled by an administrator', lead: 'A family administrator disabled your account on {site}. You were signed out everywhere and cannot sign in until it is enabled again.', who: 'final' };
    case 'account-enabled':
      return { subject: 'Your account was enabled again', heading: 'Your account was enabled again', what: 'Account enabled by an administrator', lead: 'A family administrator enabled your account on {site} again. You can sign in as before.', who: 'admin' };
    case 'account-removed':
      return { subject: 'Your account was removed', heading: 'Your account was removed', what: 'Account removed by an administrator', lead: 'A family administrator removed your account on {site}. You can no longer sign in with this address. Your entry in the family record stays.', who: 'final' };
  }
}

/** What an invitation says. All of it is the record's, but for `words`, which an administrator typed on the site (core/invitations.ts: nothing an assistant sends gets here). */
export interface Invitation {
  code: string;
  /** Whom they are invited as, and who invites them (null: an administrator the record does not name). */
  person: string;
  invitedBy: string | null;
  /** Milliseconds: the link stops working. */
  until: number;
  words: string;
}

/** The invitation the site sends to a relative's address (core/invitations.ts). The link has its secret after the `#`, as one sent by hand, and so the same preview. Pure. */
export function renderInvitation(site: NoticeSite, what: Invitation): { subject: string; html: string; text: string } {
  const title = oneLine(site.siteTitle);
  const heading = 'You’re invited';
  const href = `${origin(site)}/invite#${what.code}`;
  const person = mailName(what.person, 120) || 'a member of the family';
  const by = mailName(what.invitedBy, 120);
  const until = whenUtc(what.until).replace(/ at .*/, '');
  const lead = `${by || 'A family administrator'} has invited you to ${title}: a private place for the family’s tree, stories and photographs, open only to relatives who are invited.`;
  const words = what.words.replace(/[^\P{C}\n]/gu, '').trim();
  const how = 'Choose a password, type in the code we then email you, and you are in. It takes about two minutes.';
  const own = `The link is for you alone and works until ${until}. Please do not pass it on.`;
  const wrong = `Not ${person}, or not expecting this? Then you can delete this email: nothing happens unless the link is used.`;
  const foot = 'This is an automatic message. Replies to it are not read.';
  const quiet = `font-size:14px;color:${MUTED};`;
  const inner = [
    p(escapeHtml(lead)),
    facts([['You are', escapeHtml(person)], ...(by ? [['From', escapeHtml(by)] as [string, string]] : [])]),
    ...(words ? [p(`“${escapeHtml(words).replace(/\n+/g, '<br>')}”`, `font-family:${SERIF};font-size:18px;`)] : []),
    button(href, 'Accept the invitation'),
    p(escapeHtml(how)),
    p(escapeHtml(own)),
    p(escapeHtml(wrong), quiet),
    p(`If the button does not work, copy this address into your browser:<br><span style="word-break:break-all;">${escapeHtml(href)}</span>`, quiet),
    p(foot, `${quiet}margin:8px 0 0;`),
  ].join('\n');
  const text = [title, '', heading, '', lead, '', `You are: ${person}`, ...(by ? [`From: ${by}`] : []), '', ...(words ? [`“${words}”`, ''] : []), 'Accept the invitation:', href, '', how, '', own, '', wrong, '', foot, '', `${title} · ${plainAddress(site)}`].join('\n');
  return { subject: oneLine(`${heading} · ${title}`).slice(0, SUBJECT_MAX), html: layout(site, `${by || 'A family administrator'} has invited you to join.`, heading, inner), text };
}

/** A letter with something to do in it, unlike a notice of what happened: an opening, what to do, one button at most, and the rest. Plain text in, both parts out. */
interface Letter {
  heading: string;
  /** Default: the heading. */
  subject?: string;
  lead: string[];
  rows?: [string, string][];
  todo?: string[];
  code?: string;
  button?: { href: string; label: string };
  after: string[];
}
function letter(site: NoticeSite, l: Letter): { subject: string; html: string; text: string } {
  const title = oneLine(site.siteTitle);
  const foot = 'This is an automatic message about an account. Replies to it are not read.';
  const inner = [
    ...l.lead.map((s) => p(escapeHtml(s))),
    ...(l.rows ? [facts(l.rows.map(([k, v]) => [escapeHtml(k), escapeHtml(v)]))] : []),
    ...(l.code ? [facts([['Your code', `<span style="font-size:26px;letter-spacing:4px;">${escapeHtml(l.code)}</span>`]])] : []),
    ...(l.todo ? [steps(l.todo.map(escapeHtml))] : []),
    ...(l.button ? [button(l.button.href, escapeHtml(l.button.label))] : []),
    ...l.after.map((s) => p(escapeHtml(s))),
    p(foot, `font-size:14px;color:${MUTED};margin:8px 0 0;`),
  ].join('\n');
  const text = [
    title, '', l.heading, '',
    ...l.lead.flatMap((s) => [s, '']),
    ...(l.rows ? [...l.rows.map(([k, v]) => `${k}: ${v}`), ''] : []),
    ...(l.code ? [`Your code: ${l.code}`, ''] : []),
    ...(l.todo ? [...l.todo.map((s, i) => `${i + 1}. ${s}`), ''] : []),
    ...(l.button ? [`${l.button.label}:`, l.button.href, ''] : []),
    ...l.after.flatMap((s) => [s, '']),
    foot, '', `${title} · ${plainAddress(site)}`,
  ].join('\n');
  return { subject: oneLine(`${l.subject ?? l.heading} · ${title}`).slice(0, SUBJECT_MAX), html: layout(site, l.lead[0].slice(0, 120), l.heading, inner), text };
}

const CONNECTED = (gone: boolean): string => (gone ? 'Assistants you had connected, and personal access tokens, were disconnected: connect them again on your account page.' : 'Assistants you have connected, and personal access tokens, still work.');

type LetterNotice = Extract<Notice, { kind: 'sign-in-help' | 'password-again' | 'invitation-taken-up' | 'address-asked' | 'email-changed-old' | 'address-put-back' | 'address-no-longer' }>;
const isLetter = (n: Notice): n is LetterNotice => ['sign-in-help', 'password-again', 'invitation-taken-up', 'address-asked', 'email-changed-old', 'address-put-back', 'address-no-longer'].includes(n.kind);

function letterOf(site: NoticeSite, n: LetterNotice, atMs: number): Letter {
  const title = oneLine(site.siteTitle), when = whenUtc(atMs);
  switch (n.kind) {
    // an administrator is helping a member in again: what to do, in one button
    case 'sign-in-help':
      return {
        heading: 'Let’s get you signed in again',
        lead: [`A family administrator is helping you back into ${title}. You were signed out everywhere, and from now on the second step of signing in is a code sent to this address.`],
        todo: ['Choose a new password with the button below.', 'We email you a code.', 'Type it in, and you are back.'],
        button: { href: `${origin(site)}/new-password#${n.link}`, label: 'Choose a new password' },
        after: [`The button works once, for ${n.days} days. If you remember your password after all, you do not need it: just sign in at ${plainAddress(site)}.`, CONNECTED(n.assistants), 'Did you not ask anybody for help? Then do not use the button, and tell a family administrator.'],
      };
    // the one moment in which somebody else, with the invitation's link, could set a password on an account that had just been joined
    case 'password-again':
      return {
        heading: 'Please choose your password again',
        lead: [`While you were joining ${title}, somebody else opened the link in your invitation and chose a password of theirs. It does not work: we cleared it, and nobody but you has signed in. Yours was cleared with it.`],
        todo: ['Choose a new password with the button below.', 'We email you a code.', 'Type it in, and you are back.'],
        button: { href: `${origin(site)}/new-password#${n.link}`, label: 'Choose a new password' },
        after: [`The button works once, for ${n.days} days. If you passed the invitation on to somebody, tell a family administrator.`],
      };
    // to the administrator who sent the invitation: a mistyped address is somebody's
    case 'invitation-taken-up': {
      const person = mailName(n.person, 120) || 'Somebody';
      return {
        heading: `${person} has joined`,
        lead: [`The invitation you sent was taken up. Whoever has this mailbox now sees the family record as ${person}.`],
        rows: [['Joined as', person], ['Address', n.email], ['When', when]],
        after: ['If that is who you meant, there is nothing to do.', 'Not who you meant? Disable the account at once: open the Accounts page, find the address, and choose Manage, then Disable the account. Then invite the right address.'],
        button: { href: `${origin(site)}/admin/users`, label: 'Open the Accounts page' },
      };
    }
    case 'address-asked':
      return {
        heading: 'A new address was asked for',
        lead: [`Somebody who is signed in to your account on ${title}, and knows your password, asked to change its email address. Nothing has changed yet: it does once a code sent to the new address has been typed in.`],
        rows: [['New address', maskWhole(n.newAddress)], ['When', when]],
        after: ['If this was you, there is nothing to do.', 'If it was not you: sign in, open Your account, Signing in, change your password and choose Sign out everywhere. Then tell a family administrator.'],
      };
    case 'email-changed-old':
      return {
        heading: 'Your email address was changed',
        lead: [`Your account on ${title} has a new email address. You sign in with that one now, and codes and messages go there, not here.`],
        rows: [['New address', maskWhole(n.newAddress)], ['When', when]],
        after: [
          'If this was you, there is nothing to do, and you can delete this email.',
          `If it was not you, use the button within ${n.days} days. It puts this address back, signs everybody out on every device, disconnects assistants, and makes a code sent here the second step of signing in. Your password stays as it is: if it does not work any more, ask a family administrator to help you sign in again; if it does, change it.`,
        ],
        button: { href: `${origin(site)}/address-back#${n.link}`, label: 'This was not me: put my address back' },
      };
    case 'address-put-back':
      return {
        heading: 'Your address is back',
        lead: [`This is the email address of your account on ${title} again. Everybody was signed out on every device, assistants were disconnected, and the second step of signing in is a code sent here.`],
        rows: [['When', when]],
        after: ['Whoever changed it knew your password. Sign in, open Your account, Signing in, and change it. If it does not work any more, ask a family administrator to help you sign in again.'],
        button: { href: route(site, 'login'), label: 'Go to the sign-in page' },
      };
    case 'address-no-longer':
      return {
        heading: 'This address is not in use any more',
        lead: [`This is no longer the email address of an account on ${title}: it was changed back to the one from before, with the link sent there.`],
        rows: [['When', when]],
        after: ['If you did not expect this, ask a family administrator about it.'],
      };
  }
}

/** The code that proves a new address (core/address-change.ts). Whoever has that mailbox may be a stranger to whoever typed it: it says nothing of the account, and nothing anybody typed. Pure. */
export function renderAddressCode(site: NoticeSite, code: string): { subject: string; html: string; text: string } {
  const title = oneLine(site.siteTitle);
  return letter(site, {
    heading: 'Confirm your new address',
    lead: [`This address was given as the new email address of an account on ${title}. To make it so, type this code in on the page that asked for it. It works for half an hour.`],
    code,
    after: ['If this was not you, delete this email: nothing happens without the code. Please do not give it to anybody.'],
  });
}

/** Who decided a suggestion, and how. A message about it has to be told: whose words the reason is cannot be read off it. */
export interface DecidedBy {
  /** `admin`: an administrator deciding as one; `member`: someone answering a change about themselves or their child. */
  role: 'admin' | 'member';
  /** `mcp`: their assistant did it, and wrote what was written. */
  via: 'web' | 'mcp';
}

/** Only what an administrator typed on the site may stand in an email in their own words. */
const typedByAdmin = (by: DecidedBy): boolean => by.role === 'admin' && by.via === 'web';

/**
 * Not a security notice (see the top of the file): a member's suggested name for a photograph was turned
 * down. The reason is there when it is the administrator's own words; the button opens the photograph. No names. Pure.
 */
export function renderTagDeclined(site: NoticeSite, what: { mediaId: string; reason: string; by: DecidedBy }): { subject: string; html: string; text: string } {
  const title = oneLine(site.siteTitle);
  const heading = 'Your name suggestion for a photograph was not accepted';
  const href = `${origin(site)}/photos/${encodeURIComponent(what.mediaId)}`;
  const reason = typedByAdmin(what.by) ? what.reason.trim() : '';
  const lead = `A family administrator looked at the name you suggested for someone in a photograph on ${title}, and did not accept it. The photograph is as it was.`;
  const after = (reason || !what.reason.trim() ? '' : 'The reason given is under My suggestions. ') + 'If you know more, you are welcome to suggest it again from the photograph, or to tell an administrator.';
  const inner = [
    p(escapeHtml(lead)),
    ...(reason ? [facts([['Why', escapeHtml(reason).replace(/\n/g, '<br>')]])] : []),
    p(escapeHtml(after)),
    button(href, 'Open the photograph'),
    p('This is an automatic message about a suggestion you sent. Replies to it are not read.', `font-size:14px;color:${MUTED};margin:8px 0 0;`),
  ].join('\n');
  const text = [title, '', heading, '', lead, '', ...(reason ? [`Why: ${reason}`, ''] : []), after, '', `The photograph: ${href}`, '', 'This is an automatic message about a suggestion you sent. Replies to it are not read.', '', `${title} · ${plainAddress(site)}`].join('\n');
  return { subject: oneLine(`${heading} · ${title}`).slice(0, SUBJECT_MAX), html: layout(site, (reason ? `Not accepted: ${oneLine(reason)}` : lead).slice(0, 120), heading, inner), text };
}

/**
 * A message about a change to a page. No email carries words that a member or an assistant wrote: the change in
 * words (`line`, a set's own summary), and the reason for turning one down (`reason`, `notes`: a relative's, or an
 * assistant's acting for an administrator) may hold anything, an invented warning and a web address among it, and
 * would arrive from the site's own address. A message says what happened and links to where the rest is read. The
 * callers may still pass those words; they are only ever counted. The one exception is a reason that an administrator
 * typed on the site (`by`), which is what the sender most wants to know.
 */
export type ProfileMessage =
  /** `from`: the sender's name in the record; without one, `who` is shown as a name they typed. `count`: how many
      changes wait (1). `page`: whose, by their name in the record; null: the reader's own; left out: not known. */
  | { kind: 'proposed'; who: string; from?: string; count?: number; page?: string | null; line?: string }
  | { kind: 'approved'; line?: string }
  | { kind: 'declined'; line?: string; reason: string; by: DecidedBy }
  /** Several changes sent together, decided in one go: how many were kept and not, and the reasons given, each once, with how
      many of the changes it is about. */
  | { kind: 'set-decided'; line?: string; kept: number; declined: number; notes: { note: string; about: number }[]; by: DecidedBy };

/** The longest reason, and the most of them, that one email carries. The rest is on the site. */
const WORDS_MAX = 300;
const NOTES_MAX = 5;

/** What an administrator wrote, as one line of an email: no line breaks, no unseen characters, cut to `WORDS_MAX`. */
function adminWords(reason: string): string {
  const s = reason.replace(/\s+/g, ' ').replace(/\p{C}/gu, '').trim();
  const chars = [...s];
  return chars.length > WORDS_MAX ? `${chars.slice(0, WORDS_MAX - 1).join('').trimEnd()}…` : s;
}

/** The lines of a message that say what the administrator wrote; none when nobody typed anything on the site as one. */
function wordsOf(m: ProfileMessage): string[] {
  if ((m.kind !== 'declined' && m.kind !== 'set-decided') || !typedByAdmin(m.by)) return [];
  const all = m.kind === 'set-decided' ? m.kept + m.declined : 1;
  const notes = (m.kind === 'declined' ? [{ note: m.reason, about: 1 }] : m.notes).map((n) => ({ note: adminWords(n.note), about: n.about })).filter((n) => n.note);
  return notes.slice(0, NOTES_MAX).map((n) => `The administrator wrote${n.about < all ? `, about ${n.about} of them` : ''}: “${n.note}”`);
}

/* anything a mail program could turn into a link or an address: with a scheme, "www.", an "@", a path, a name with
   a dot before an ending ("example.org", also with the dots of other scripts), or numbers with dots */
const ADDRESS = /\S*(?:[a-z]:(?=\S)|www\.|[@/\\]|[\p{L}\p{N}-][.\u3002][\p{L}-]{2}|\d+\.\d+\.\d+)\S*/giu;

/** A name as it may stand in an email: one line, short, with nothing that reads as an address and no quotation marks
    or unseen characters. '' when nothing is left. */
export function mailName(name: string | null | undefined, max = 60): string {
  const s = String(name ?? '')
    .normalize('NFKC')
    .slice(0, 200)
    .replace(/\s+/g, ' ')
    .replace(/[\p{C}<>"“”«»]/gu, '')
    .replace(ADDRESS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/* who it is from: the record's name, else what the account holder typed, said to be that: cut shorter, and without
   figures (a mail program makes a telephone number a link too) */
function sender(m: { who: string; from?: string }): string {
  const record = mailName(m.from);
  if (record) return record;
  const typed = mailName(m.who.replace(/\p{Nd}+/gu, ' '), 40);
  return typed ? `A relative who gives their name as “${typed}”` : 'A relative';
}

/**
 * Not a security notice: a relative suggested a change to the reader's page (or to their child's), or the
 * reader's own suggestion was approved or turned down. Pure. The link goes to the approvals page, or to
 * My suggestions.
 */
export function renderProfileMessage(site: NoticeSite, m: ProfileMessage): { subject: string; html: string; text: string } {
  const title = oneLine(site.siteTitle);
  const heading = m.kind === 'proposed' ? 'A relative suggested a change to a page' : m.kind === 'approved' ? 'Your suggested change was approved' : m.kind === 'set-decided' ? 'Your suggested changes were looked at' : 'Your suggested change was not accepted';
  const href = `${origin(site)}${m.kind === 'proposed' ? '/changes-to-my-page' : '/my-suggestions'}`;
  const count = m.kind === 'proposed' ? Math.max(1, Math.floor(m.count ?? 1)) : 1;
  const changes = count === 1 ? 'a change' : `${count} changes`;
  const page = m.kind !== 'proposed' || m.page === undefined ? 'a page you look after' : m.page === null ? 'your page' : mailName(m.page) ? `${mailName(m.page)}’s page` : 'a page you look after';
  const lead =
    m.kind === 'proposed'
      ? `${sender(m)} suggested ${changes} to ${page} on ${title}. ${count === 1 ? 'It shows' : 'They show'} once you agree (or an administrator does). What ${count === 1 ? 'it says' : 'they say'} is on the site.`
      : m.kind === 'approved'
        ? `The change you suggested on ${title} was approved and shows on the page now.`
        : m.kind === 'set-decided'
          ? `Of the changes you sent together on ${title}, ${m.kept} ${m.kept === 1 ? 'was' : 'were'} kept and ${m.declined} ${m.declined === 1 ? 'was' : 'were'} not.`
          : m.reason.trim()
            ? `The change you suggested on ${title} was looked at and not accepted. The page is as it was.`
            : `Not kept by an administrator: the change you suggested on ${title} was looked at and not kept. The page is as it was.`;
  const words = wordsOf(m);
  // reasons there are and the email does not show: a relative's, an assistant's, or more than it has room for
  const unsaid = m.kind === 'declined' ? !words.length && !!m.reason.trim() : m.kind === 'set-decided' && m.notes.filter((n) => n.note.trim()).length > words.length;
  const more =
    m.kind === 'approved'
      ? 'Which change it was is under My suggestions.'
      : m.kind === 'declined'
        ? unsaid
          ? 'The reason given, and which change it was, are under My suggestions.'
          : 'Which change it was is under My suggestions.'
        : m.kind === 'set-decided'
          ? unsaid
            ? 'Which changes, and the reasons given, are under My suggestions.'
            : 'Which changes they were is under My suggestions.'
          : '';
  const action = m.kind === 'proposed' ? 'Look at it' : 'Open My suggestions';
  const foot = m.kind === 'proposed' ? 'This is an automatic message about a change suggested to a page you look after. Replies to it are not read.' : 'This is an automatic message about a change you suggested. Replies to it are not read.';
  const inner = [p(escapeHtml(lead)), ...words.map((w) => p(escapeHtml(w))), ...(more ? [p(escapeHtml(more))] : []), button(href, action), p(foot, `font-size:14px;color:${MUTED};margin:8px 0 0;`)].join('\n');
  const text = [title, '', heading, '', lead, '', ...words.flatMap((w) => [w, '']), ...(more ? [more, ''] : []), `${action}: ${href}`, '', foot, '', `${title} · ${plainAddress(site)}`].join('\n');
  return { subject: oneLine(`${heading} · ${title}`).slice(0, SUBJECT_MAX), html: layout(site, lead.slice(0, 120), heading, inner), text };
}

/** The subject, HTML and plain text of one notice. Pure. */
export function renderNotice(site: NoticeSite, notice: Notice, atMs: number): { subject: string; html: string; text: string } {
  if (isLetter(notice)) return letter(site, letterOf(site, notice, atMs));
  const spec = specOf(notice);
  const title = oneLine(site.siteTitle);
  const when = whenUtc(atMs);
  const login = route(site, 'login');
  const forgot = route(site, 'forgot');
  const fill = (s: string) => s.replace('{site}', title);
  const lead = fill(spec.lead);
  const more = (spec.more ?? []).map(fill);
  const rows = spec.rows ?? [];

  const yes = spec.who === 'own' ? 'If this was you, there is nothing to do.' : spec.who === 'admin' ? 'If you asked for this or expected it, there is nothing to do.' : 'If you expected this, there is nothing to do.';
  const htmlNot: string[] = [];
  const textNot: string[] = [];
  if (spec.who === 'own' || notice.kind === 'second-step-reset') {
    htmlNot.push(
      h2(spec.who === 'own' ? 'If this was not you' : 'If you did not ask for this'),
      steps([
        `Change your password straight away: sign in, open <strong>Your account</strong>, <strong>Signing in</strong>, and choose <strong>Change my password</strong>. If you cannot sign in, <a href="${forgot}" style="color:${OAK};font-weight:bold;">say that you forgot it</a>, or ask a family administrator to help you sign in again.`,
        'Then choose <strong>Sign out everywhere</strong> on the same page. A new password by itself does not sign out anyone who is signed in already, or disconnect an assistant.',
        'Tell a family administrator, so they can check your account.',
      ]),
    );
    textNot.push(spec.who === 'own' ? 'If this was not you:' : 'If you did not ask for this:', `1. Change your password straight away: sign in, open "Your account", "Signing in", and choose "Change my password". If you cannot sign in, say that you forgot it (${forgot}), or ask a family administrator to help you sign in again.`, '2. Then choose "Sign out everywhere" on the same page. A new password by itself does not sign out anyone who is signed in already, or disconnect an assistant.', '3. Tell a family administrator, so they can check your account.');
  } else {
    const ask = spec.who === 'final' ? 'If this comes as a surprise, please ask a family administrator about it.' : 'If it comes as a surprise, tell a family administrator.';
    htmlNot.push(p(ask));
    textNot.push(ask);
  }

  const inner = [
    p(escapeHtml(lead)),
    facts([
      ['What', escapeHtml(spec.what)],
      ...rows.map(([k, v]): [string, string] => [escapeHtml(k), unlinked(escapeHtml(v))]),
      ['When', escapeHtml(when)],
    ]),
    ...more.map((m) => p(escapeHtml(m))),
    p(escapeHtml(yes)),
    ...htmlNot,
    spec.who === 'final' ? '' : button(login, 'Go to the sign-in page'),
    p('This is an automatic security notice. It is sent whenever something important about your account changes. Replies to it are not read.', `font-size:14px;color:${MUTED};margin:8px 0 0;`),
  ]
    .filter(Boolean)
    .join('\n');

  const text = [
    title,
    '',
    spec.heading,
    '',
    lead,
    '',
    `What: ${spec.what}`,
    ...rows.map(([k, v]) => `${k}: ${v}`),
    `When: ${when}`,
    '',
    ...more.flatMap((m) => [m, '']),
    yes,
    '',
    ...textNot,
    '',
    ...(spec.who === 'final' ? [] : [`Sign-in page: ${login}`, '']),
    'This is an automatic security notice. It is sent whenever something important about your account changes. Replies to it are not read.',
    '',
    `${title} · ${plainAddress(site)}`,
  ].join('\n');

  return {
    subject: oneLine(`${spec.subject} · ${title}`).slice(0, SUBJECT_MAX),
    html: layout(site, `${spec.what}, ${when}.`, spec.heading, inner),
    text,
  };
}

// ---------------------------------------------------------------------------------------------
// sending
// ---------------------------------------------------------------------------------------------

export interface NoticeService {
  /** Sends one notice to `to`. Never throws, and waits at most the configured time. Nothing happens without an address. Whether the mail service took it. */
  send(to: string | null | undefined, notice: Notice): Promise<boolean>;
  /** Sends an invitation, and says whether the mail service took it. Never throws. */
  invitation(to: string, what: Invitation): Promise<boolean>;
  /** Sends the code that proves a new address. Never throws. */
  addressCode(to: string, code: string): Promise<boolean>;
  /** The address of an account (the identity provider's, else the account row's), or null. Never throws. */
  addressOf(sub: string): Promise<string | null>;
  /** `addressOf` then `send`. */
  toAccount(sub: string, notice: Notice): Promise<void>;
  /** Not a security notice: tells a member their name for a photograph was turned down, and why. Never throws. */
  tagDeclined(sub: string, what: { mediaId: string; reason: string; by: DecidedBy }): Promise<void>;
  /** Not a security notice: a change to a page was suggested to the reader, or the reader's suggestion was decided. Never throws. */
  profileMessage(sub: string, message: ProfileMessage): Promise<void>;
}

export interface NoticeDeps {
  site: NoticeSite;
  /** Without one, notices are only logged as not sent. */
  mailer?: Mailer;
  addressOf(sub: string): Promise<string | null | undefined>;
  now: () => number;
  log: (event: string, fields?: Record<string, unknown>) => void;
  /** How long a request waits for the mail service (default 3000 ms). */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3000;

export function createNoticeService(deps: NoticeDeps): NoticeService {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const addressOf = async (sub: string): Promise<string | null> => {
    try {
      const a = await deps.addressOf(sub);
      return typeof a === 'string' && a.includes('@') ? a : null;
    } catch {
      return null;
    }
  };

  const send = (to: string | null | undefined, notice: Notice): Promise<boolean> => deliver(to, notice.kind, () => renderNotice(deps.site, notice, deps.now()));

  const deliver = async (to: string | null | undefined, kind: string, render: () => { subject: string; html: string; text: string }, waitMs = timeoutMs): Promise<boolean> => {
    if (!to || !to.includes('@')) {
      deps.log('notice_failed', { notice: kind, reason: 'no_address' });
      return false;
    }
    if (!deps.mailer) {
      deps.log('notice_not_sent', { notice: kind, reason: 'no_mailer' });
      return false;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const message: MailMessage = { to, ...render() };
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), waitMs);
        timer.unref?.();
      });
      const outcome = await Promise.race([deps.mailer.send(message).then(() => 'sent' as const), late]);
      if (outcome === 'late') deps.log('notice_failed', { notice: kind, reason: 'timeout' });
      else deps.log('notice_sent', { notice: kind });
      return outcome === 'sent';
    } catch (e) {
      // the address is never logged, and nor is the provider's message (it can quote the address)
      deps.log('notice_failed', { notice: kind, reason: e instanceof Error ? e.name : 'unknown' });
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return {
    send,
    addressOf,
    // (somebody waits for the answer: longer than for a notice beside something else that was done)
    invitation: (to, what) => deliver(to, 'invitation', () => renderInvitation(deps.site, what), timeoutMs * 3),
    addressCode: (to, code) => deliver(to, 'address-code', () => renderAddressCode(deps.site, code)),
    async toAccount(sub, notice) {
      await send(await addressOf(sub), notice);
    },
    async profileMessage(sub, message) {
      await deliver(await addressOf(sub), `profile-${message.kind}`, () => renderProfileMessage(deps.site, message));
    },
    async tagDeclined(sub, what) {
      await deliver(await addressOf(sub), 'tag-request-declined', () => renderTagDeclined(deps.site, what));
    },
  };
}
