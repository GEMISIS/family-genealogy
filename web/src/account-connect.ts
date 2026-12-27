/* "Connect an AI assistant" on the account page: a row of assistants to choose from, and the chosen one's steps.
   The steps are data (PRODUCTS below), one entry per assistant, so that a menu a vendor renames is a one-line fix.
   Each entry says where its steps come from and when they were checked: check them again before trusting them. */
import { st, u } from './core.ts';
import { store } from './store.ts';
import type { StoreError } from './types.ts';

const esc = u.esc;

/** One step of adding the site to an assistant. `html` is trusted, authored here; `paste` puts the copy box with
    the site's connector address right under that step. */
interface Step { html: string; paste?: boolean; /** a whole message to copy (the address goes where it says {url}), in place of the bare address */ message?: string }

/** An assistant. `steps` empty means it cannot connect to a site like this one: `cannot` says so in one sentence. */
interface Product {
  id: string;
  name: string;
  /** who can do it: a plan or an app, in a few words; '' when anyone can */
  who: string;
  steps: Step[];
  /** the one-sentence "this cannot be done (yet)" in place of steps */
  cannot?: string;
  /** a short line under the steps: what else works, or that the menus may differ */
  after?: string;
}

/* The generic steps: "Another assistant", and the fallback for an assistant whose own steps are not known. */
const GENERIC: Step[] = [
  { html: 'Open your assistant’s settings and look for <b>Connectors</b>, <b>Integrations</b> or <b>MCP servers</b>.' },
  { html: 'Choose to add a new one. If it asks for a name, call it “Family history”.' },
  { html: 'Paste this address where it asks for a URL or server address:', paste: true },
  { html: 'Choose <b>Connect</b> or <b>Sign in</b> when it asks, and sign in to this site.' },
];

export const PRODUCTS: readonly Product[] = [
  /* Claude. Source: https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp
     (fetched 2026-12-25): Free, Pro, Max, Ultra, Team and Enterprise; Free accounts get one custom connector; on Team
     and Enterprise an owner adds it for everyone. Steps: the connectors page, "+ Add", "Add custom connector", the URL,
     "Continue", "Sign-in method" (OAuth), "Add". The page address claude.ai/customize/connectors is from
     https://support.claude.com/en/articles/11176164 (checked the same day). Adding is on the web and in the desktop
     app; a connector added there shows up in the phone apps too. */
  {
    id: 'claude', name: 'Claude', who: 'Works on every Claude plan, free ones included (a free plan allows one such connection). On a Team or Enterprise plan, an owner of the plan adds it for everyone.',
    steps: [
      { html: 'On a computer, open the connectors page in Claude: <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener">claude.ai/customize/connectors</a>.' },
      { html: 'Choose <b>+ Add</b>, then <b>Add custom connector</b>.' },
      { html: 'Paste this address, then choose <b>Continue</b>:', paste: true },
      { html: 'Name it “Family history”. Leave <b>Sign-in method</b> on <b>OAuth</b> and choose <b>Add</b>.' },
      { html: 'Sign in to this site when it opens. The connection then works in the Claude phone app too.' },
    ],
  },
  /* ChatGPT. Source: https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors (fetched
     2026-12-25): "Custom MCP server connections and full MCP support are available for ChatGPT Business and
     Enterprise/Edu customers"; on Business only admins and owners create them; web only. Free, Plus and Pro are not
     mentioned. Steps: "Plugins", the plus button, "Add custom MCP server", name, "Connection" (the URL),
     authentication, "I understand and want to continue", "Create as a plugin". */
  {
    id: 'chatgpt', name: 'ChatGPT', who: 'Only on ChatGPT Business, Enterprise and Edu plans, on the website. On Business, only an admin or owner of the plan can add it. OpenAI does not offer this on Free, Plus or Pro plans.',
    steps: [
      { html: 'On <a href="https://chatgpt.com" target="_blank" rel="noopener">chatgpt.com</a>, open <b>Plugins</b>.' },
      { html: 'Choose the plus button, then <b>Add custom MCP server</b>. Name it “Family history”.' },
      { html: 'Under <b>Connection</b>, paste this address:', paste: true },
      { html: 'For authentication, choose <b>OAuth</b>. Choose <b>I understand and want to continue</b>, then <b>Create as a plugin</b>.' },
      { html: 'Sign in to this site when it opens.' },
    ],
  },
  /* Gemini. Source: https://support.google.com/gemini/answer/17209137?hl=en (fetched 2026-12-25): "Be 18 or over and
     in the US", a personal Google Account (not work or school), Gemini Apps history on, English; "You can only
     connect custom apps in the Gemini web app" (it then works in the phone app too). Steps: gemini.google.com,
     "Settings", "Connected Apps" (or "Personal Intelligence" first), "Custom apps", "Add a custom app", the MCP
     server URL, "Next", "Follow the on-screen instructions". The owner of this site found it, on 2026-12-25, under
     Customize → Connectors → Custom on a Pro account, so the steps lead with that. This site supports automatic client registration, so
     the "Advanced features" credentials are not needed. */
  {
    id: 'gemini', name: 'Gemini', who: 'Google is still bringing this to accounts, so yours may not have it yet. It is for people 18 or over in the US, signed in with a personal Google account (not a work or school one), with Gemini history turned on.',
    steps: [
      { html: 'On a computer, go to <a href="https://gemini.google.com" target="_blank" rel="noopener">gemini.google.com</a>.' },
      { html: 'In the menu on the left, choose <b>Customize</b>, then <b>Connectors</b>. (On some accounts it is <b>Settings</b>, then <b>Connected Apps</b>.)' },
      { html: 'Choose <b>Custom</b>, add a new one, and paste this address:', paste: true },
      { html: 'Choose <b>Next</b>, then sign in to this site when it opens.' },
      { html: 'In a chat, type <b>@</b> and pick the family site to use it.' },
    ],
    after: 'No <b>Custom</b> choice under Connectors? Then Gemini cannot add a family site on your account yet. Claude can, on any plan.',
  },
  /* Muse (Meta's assistant: the only consumer assistant called Muse found). Meta's help page "How Muse works with
     Connectors", https://www.meta.com/help/superintelligence/1687253048996149/ (2026-12-25), would not load past its
     title; its search summary says you "ask Muse in chat to create a Custom Connector" for a service that is not in
     its list. Not confirmed by Meta that this takes an MCP address with sign-in: hence the caution under the steps. */
  {
    id: 'muse', name: 'Muse', who: 'Meta’s assistant Muse has no settings screen for this: you ask for it in a chat.',
    steps: [
      { html: 'Copy this message and send it to Muse in a new chat:', message: 'Please create a custom connector for my family’s private history site, so you can look things up in it for me. It is a remote MCP server at {url} and it uses OAuth sign-in. Connect to it and open its sign-in page for me.' },
      { html: 'When Muse opens this site, sign in. That is how it gets your permission.' },
    ],
    after: 'We could not confirm these steps on Meta’s own help pages, so Muse may answer differently. If it cannot connect, try the steps under “Another assistant”.',
  },
  { id: 'other', name: 'Another assistant', who: '', steps: GENERIC },
];

const KEY = 'fh-assistant';
function chosen(): Product {
  let id = '';
  try { id = localStorage.getItem(KEY) || ''; } catch (e) { }
  return PRODUCTS.find((p) => p.id === id) || PRODUCTS[0];
}
function keep(id: string): void { try { localStorage.setItem(KEY, id); } catch (e) { } }

function copyBox(url: string): string {
  return '<div class="cx-copy"><label class="sr" for="cx-url">The address to paste</label><div class="copyrow"><input id="cx-url" type="text" readonly value="' + esc(url) + '"><button type="button" class="btn" id="cx-copy">Copy</button></div></div>';
}

/* a whole message to copy, the address already in it */
function messageBox(text: string): string {
  return '<div class="cx-copy cx-msg"><label class="sr" for="cx-url">The message to copy</label><textarea id="cx-url" readonly rows="4">' + esc(text) + '</textarea><button type="button" class="btn" id="cx-copy">Copy the message</button></div>';
}

function stepsHtml(p: Product, url: string): string {
  const head = '<h3 class="cx-h" id="cx-steps-h" tabindex="-1">' + (p.id === 'other' ? 'Any other assistant' : 'Connect ' + esc(p.name)) + '</h3>' +
    (p.who ? '<p class="cx-who">' + esc(p.who) + '</p>' : '');
  if (!p.steps.length) return head + '<p>' + esc(p.cannot || '') + '</p>' + (p.after ? '<p class="note">' + p.after + '</p>' : '');
  return head + '<ol class="cx-list">' + p.steps.map((s) => '<li><span>' + s.html + '</span>' + (s.message ? messageBox(s.message.replace('{url}', url)) : s.paste ? copyBox(url) : '') + '</li>').join('') + '</ol>' +
    (p.after ? '<p class="note">' + p.after + '</p>' : '') +
    '<p class="cx-next"><b>What happens next:</b> your assistant opens this site and asks you to sign in. That is how it gets your permission. You can disconnect it at any time.</p>' +
    (p.id === 'other' ? '<details class="ac-more"><summary>My assistant cannot do the sign-in step</summary><div class="ac-more-body">' +
      '<p>Some assistants and tools only take a key instead. Make a personal access token under <b>Advanced</b>, the last tab of this page, and give it to your assistant as the header <code>Authorization: Bearer</code> followed by the token.</p>' +
      '<p>Treat a token like a password: anyone who has it can read the family record as you.</p>' +
      '<button type="button" class="btn quiet small" id="cx-to-tokens">Make a token</button></div></details>' : '');
}

/* What an assistant may do once an administrator has let it act as one, and what it never may (account.ts says the same). */
export const ACT_CAN = 'Such an assistant can add to pages and change them at once, read what waits for review and decide it, see everyone’s accounts with their email addresses, link or disable them, and send invitations to named people.';
export const ACT_CANNOT = 'Anything that takes something away, and any picture, still waits for a person on the site. An assistant can never make or remove administrators, or delete accounts.';

/** The switch "May act as an administrator" of one connection. It can be used only while the account's own switch is on; its place is always there, so nothing moves when that one changes. */
export function rightSwitch(id: string, name: string, on: boolean): string {
  return '<label class="switch cx-right" for="' + esc(id) + '"><input type="checkbox" role="switch" id="' + esc(id) + '" data-admin-right' + (on ? ' checked' : '') + (st.user && st.user.assistantAdmin ? '' : ' disabled') + '><span>May act as an administrator<span class="sr">: ' + esc(name) + '</span></span></label>';
}
/** After the account's own switch has changed: the switches of the connections follow it. */
export function rightsFollow(): void {
  const on = !!(st.user && st.user.assistantAdmin);
  document.querySelectorAll<HTMLInputElement>('[data-admin-right]').forEach((x) => { x.disabled = !on; });
}
/** Wires one such switch. Turning it on is asked twice, turning it off is not; `tell` says what came of it, in a line that is there already. */
export function wireRight(box: HTMLInputElement, name: string, save: (on: boolean) => Promise<unknown>, tell: (said: string) => void): void {
  const put = (on: boolean): void => {
    box.disabled = true; tell('');
    save(on).then(() => { box.checked = on; tell(on ? 'Saved: it may act as an administrator.' : 'Saved: it cannot act as an administrator.'); },
      (e: StoreError) => { box.checked = !on; tell('That was not saved: ' + (e.message || 'try again.')); }).then(() => { rightsFollow(); if (box.isConnected) box.focus({ preventScroll: true }); });
  };
  box.addEventListener('change', () => {
    if (!box.checked) { put(false); return; }
    /* it shows as on only once it is */
    box.checked = false;
    u.ask({ title: 'Let ' + name + ' act as an administrator?', body: '<p>' + ACT_CAN + '</p><p>' + ACT_CANNOT + '</p><p>You can turn it off at any time.</p>', ok: 'Turn it on', cancel: 'Leave it off' }).then((yes) => { if (yes) put(true); else box.focus({ preventScroll: true }); });
  });
}

/** The card's inner HTML, less the steps (drawn by `wireConnect`). `admin`: an administrator may allow more, further down (account.ts). */
export function connectHtml(admin: boolean): string {
  const now = chosen();
  return '<p>Let an AI assistant such as Claude or ChatGPT look things up in the family record for you.</p>' +
    '<div class="cx-pick" role="group" aria-label="Which assistant do you use?"><p class="cx-ask" aria-hidden="true">Which assistant do you use?</p><div class="cx-row">' +
    PRODUCTS.map((p) => '<button type="button" class="cx-opt" data-cx="' + esc(p.id) + '" aria-pressed="' + (p === now ? 'true' : 'false') + '" aria-controls="cx-steps">' + esc(p.name) + '</button>').join('') + '</div></div>' +
    '<div id="cx-steps" class="cx-steps"></div>' +
    '<div class="cx-can">' +
    '<div><h3 class="cx-h">What it can do</h3><ul><li>Search the family</li><li>Read profiles and their sources</li><li>Explain how two people are related</li><li>Send suggestions, which an administrator checks first</li></ul></div>' +
    '<div><h3 class="cx-h">What it cannot do</h3><ul><li>Change the record by itself' + (admin ? ', unless you allow it below' : '') + '</li><li>See anything you cannot see</li></ul></div></div>' +
    '<section class="cx-conn" aria-labelledby="cx-conn-h"><h3 class="cx-h" id="cx-conn-h">Connected assistants</h3><div id="cx-conn-list"></div><p class="note" id="cx-conn-said" role="status"></p>' +
    (admin ? '<p class="note">An assistant acts as an administrator only when its own switch here is on and “Let my assistants act as an administrator”, below, is on as well.</p>' : '') + '</section>';
}

/* The assistants this account has connected, each with Disconnect (one more tap confirms it), from the API; the
   server's own Connected apps page is the way there only if the list cannot be read. */
function drawConnections(said?: string): void {
  const box = u.$('cx-conn-list'); if (!box) return;
  const tell = (s: string): void => { const t = u.$('cx-conn-said'); if (t) t.textContent = s; };
  tell(said || '');
  u.whileLoading(box, 'Fetching your connected assistants…', store.connections(), { shape: 'rows', count: 1 }).then((list) => {
    if (!box.isConnected) return;
    if (!list.length) { box.innerHTML = '<p class="note">No assistant is connected yet.</p>'; return; }
    box.innerHTML = '<ul class="plain cx-conns">' + list.map((c, i) => {
      const name = c.name || c.host || 'An assistant';
      return '<li class="cx-conn-row" data-i="' + i + '"><span>Connected: <b>' + esc(name) + '</b>' + (c.host && c.name ? ' <span class="note">(' + esc(c.host) + ')</span>' : '') + ', since ' + esc(u.date(c.connectedAt)) + (c.lastUsedAt ? ' <span class="note">· last used ' + esc(u.date(c.lastUsedAt)) + '</span>' : '') + '</span>' +
        '<span class="cx-conn-act"><button type="button" class="btn quiet small" data-cx-off="' + i + '">Disconnect<span class="sr"> ' + esc(name) + '</span></button>' +
        '<span class="cx-conn-sure" hidden><button type="button" class="btn small danger" data-cx-yes="' + i + '">Disconnect ' + esc(name) + '</button><button type="button" class="btn quiet small" data-cx-no="' + i + '">Keep it</button></span></span>' +
        (st.user && st.user.isAdmin ? rightSwitch('cx-right-' + i, name, c.admin === true) : '') + '</li>';
    }).join('') + '</ul>';
    list.forEach((c, i) => {
      const right = u.$('cx-right-' + i);
      if (right instanceof HTMLInputElement) wireRight(right, c.name || c.host || 'This assistant', (on) => store.setConnectionAdmin(c.id, on), tell);
    });
    box.querySelectorAll<HTMLButtonElement>('[data-cx-off]').forEach((b) => {
      b.addEventListener('click', () => {
        const sure = b.nextElementSibling; if (!(sure instanceof HTMLElement)) return;
        b.hidden = true; sure.hidden = false;
        const yes = sure.querySelector<HTMLButtonElement>('[data-cx-yes]'); if (yes) yes.focus();
      });
    });
    box.querySelectorAll<HTMLButtonElement>('[data-cx-no]').forEach((b) => {
      b.addEventListener('click', () => {
        const sure = b.parentElement, off = sure && sure.previousElementSibling;
        if (sure) sure.hidden = true;
        if (off instanceof HTMLElement) { off.hidden = false; off.focus(); }
      });
    });
    box.querySelectorAll<HTMLButtonElement>('[data-cx-yes]').forEach((b) => {
      b.addEventListener('click', () => {
        const c = list[Number(b.dataset.cxYes)]; if (!c) return;
        const name = c.name || c.host || 'The assistant';
        u.busy(b, true, 'Disconnecting…');
        store.deleteConnection(c.id).then(() => { drawConnections(name + ' is disconnected: it can no longer read the family record.'); },
          (e: StoreError) => { u.busy(b, false); if (e.code === 'not_found') { drawConnections(name + ' was already disconnected.'); return; } tell('It could not be disconnected: ' + (e.message || 'try again.')); });
      });
    });
  }, () => {
    if (!box.isConnected) return;
    box.innerHTML = '<p class="note">The list of connected assistants could not be read just now.</p><p><a class="btn quiet" href="/oauth/connections">See or disconnect your connected assistants</a></p>';
  });
}

/** Draws the chosen assistant's steps and wires the choices. `toTokens` opens the token section. */
export function wireConnect(url: string, toTokens: () => void): void {
  const box = u.$('cx-steps'); if (!box) return;
  const opts = Array.from(document.querySelectorAll<HTMLButtonElement>('.cx-opt'));
  const draw = (p: Product): void => {
    opts.forEach((b) => { b.setAttribute('aria-pressed', b.dataset.cx === p.id ? 'true' : 'false'); });
    box.innerHTML = stepsHtml(p, url);
    const copy = u.$('cx-copy');
    if (copy) copy.addEventListener('click', () => { const from = u.$('cx-url'); if (from instanceof HTMLInputElement || from instanceof HTMLTextAreaElement) u.copy(from, copy); });
    const tok = u.$('cx-to-tokens');
    if (tok) tok.addEventListener('click', toTokens);
  };
  opts.forEach((b) => {
    b.addEventListener('click', () => { const p = PRODUCTS.find((x) => x.id === b.dataset.cx); if (!p) return; keep(p.id); draw(p); });
  });
  draw(chosen());
  drawConnections();
}
