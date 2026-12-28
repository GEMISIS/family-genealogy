/**
 * The emails about the site's accounts (registration, password, sign-in codes), as HTML. Amazon Cognito sends them for
 * a site on AWS; a self-hosted site sends the same ones itself (disk/mail.ts).
 *
 * Pure functions: each returns the subject and body that go on the user pool (infra/lib/auth.ts).
 * Whoever sends fills in the placeholders `{username}` and `{####}`, so they appear here
 * literally, once each where used. Layout is tables with inline styles only (mail clients ignore
 * most else), no images, no web fonts, no scripts, no tracking. A light card on a soft background
 * with the site's dark green as header band and button, so it reads in light and dark mail clients.
 */

export interface EmailSite {
  /** The pool emails sign-in codes, and they are the second step unless somebody chooses an app. */
  emailCodes?: boolean;
  /** The site's name from config, e.g. "Family history". Escaped when it goes into HTML. */
  siteTitle: string;
  /** The site's origin, e.g. "https://example.org" (https only). */
  siteUrl: string;
}

export interface EmailTemplate {
  subject: string;
  body: string;
}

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
const MONO = "'SFMono-Regular',Menlo,Consolas,'Courier New',monospace";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function origin(site: EmailSite): string {
  return site.siteUrl.replace(/\/+$/, '');
}
/** The site's clean address of a sign-in page: login -> https://example.org/login, forgot -> …/forgot-password.
    (Mail sent before the clean addresses linked to /#login and /#forgot: those still lead to the same pages.) */
function link(site: EmailSite, route: 'login' | 'forgot'): string {
  return `${origin(site)}/${route === 'forgot' ? 'forgot-password' : route}`;
}
/** The address as plain text, without the scheme. */
function plainAddress(site: EmailSite): string {
  return origin(site).replace(/^https:\/\//, '');
}

const p = (html: string, extra = ''): string =>
  `<p style="margin:0 0 16px;font-family:${SANS};font-size:16px;line-height:1.55;color:${INK};${extra}">${html}</p>`;

const h2 = (text: string): string =>
  `<h2 style="margin:24px 0 8px;font-family:${SERIF};font-weight:normal;font-size:19px;line-height:1.3;color:${OAK};">${text}</h2>`;

function codeBlock(): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px;"><tr><td align="center" style="background:${WASH};border:1px solid ${RULE};border-radius:8px;padding:18px 8px;">
<div style="font-family:${MONO};font-size:34px;line-height:1.2;font-weight:bold;letter-spacing:6px;color:${INK};word-break:break-all;">{####}</div>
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

function layout(site: EmailSite, preheader: string, heading: string, inner: string): string {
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
<h1 style="margin:0 0 16px;font-family:${SERIF};font-weight:normal;font-size:26px;line-height:1.25;color:${INK};">${heading}</h1>
${inner}
</td></tr>
<tr><td style="padding:18px 28px 0;text-align:center;font-family:${SANS};font-size:13px;line-height:1.5;color:${MUTED};">
<strong style="color:${INK};">${title}</strong><br>${address}<br>This is a private family record. Relatives join by invitation.
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

const subject = (s: string): string => s.slice(0, SUBJECT_MAX);

/** Sent when someone registers with an invite link AND when an administrator creates the account. */
export function invitationEmail(site: EmailSite): EmailTemplate {
  const title = escapeHtml(site.siteTitle);
  const login = link(site, 'login');
  const inner = [
    p(`Welcome to ${title}. Here is your code. It works for one day.`),
    codeBlock(),
    h2('If you just registered on the site'),
    p('Go back to the page where you registered and type in the code. It needs to be the same browser you used to register, so please do not open a new one.'),
    h2('If a family administrator made your account'),
    steps([
      'Open the site with the button below.',
      'Sign in with your email address <strong>{username}</strong> and use the code above as your password.',
      'Choose a password of your own.',
      site.emailCodes ? 'Type in the sign-in code we then email you: a new one, not the one above.' : 'Set up the second step with an authenticator app on your phone. The site shows you how.',
      'Confirm who you are in the family.',
    ]),
    button(login, 'Open the site'),
    p('If the code has run out, ask whoever invited you for a new one.', `font-size:14px;color:${MUTED};`),
  ].join('\n');
  return {
    subject: subject(`Your code for ${site.siteTitle}`),
    body: layout(site, `Your code to join ${site.siteTitle}. It works for one day.`, 'Your code to join', inner),
  };
}

/** Password reset and the confirmation of a changed email address. */
export function verificationEmail(site: EmailSite): EmailTemplate {
  const inner = [
    p('Here is the code you asked for.'),
    codeBlock(),
    p('Type it in on the page that asked for it. If that page has closed, open the site and start again.'),
    button(link(site, 'login'), 'Open the site'),
    p('If you did not ask for this, you can ignore this email. Your password has not changed.', `font-size:14px;color:${MUTED};`),
  ].join('\n');
  return {
    subject: subject(`Your confirmation code for ${site.siteTitle}`),
    body: layout(site, 'Your confirmation code. If you did not ask for it, ignore this email.', 'Your confirmation code', inner),
  };
}

/** The emailed sign-in code (second step of signing in). */
export function signInCodeEmail(site: EmailSite): EmailTemplate {
  const inner = [
    p('Type this code into the sign-in page to finish signing in.'),
    codeBlock(),
    p('It works once, and only for a few minutes.'),
    p(
      `Was this not you? Then somebody may know your password: tell a family administrator. If you can sign in at <a href="${link(site, 'login')}" style="color:${OAK};font-weight:bold;">${escapeHtml(plainAddress(site))}</a>, change it on your account page.`,
      `font-size:14px;color:${MUTED};`,
    ),
  ].join('\n');
  return {
    subject: subject(`Your sign-in code for ${site.siteTitle}`),
    body: layout(site, 'Your sign-in code. It works once, for a few minutes.', 'Your sign-in code', inner),
  };
}
