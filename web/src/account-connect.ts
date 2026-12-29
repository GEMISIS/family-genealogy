/* "Connect an AI assistant" on the account page: a row of assistants to choose from, and the chosen one's steps.
   The steps are data (PRODUCTS below), one entry per assistant, so that a menu a vendor renames is a one-line fix.
   Each entry says where its steps come from and when they were checked: check them again before trusting them. */
import { A, st, u } from './core.ts';
import { store } from './store.ts';
import type { AssistantConnection, AssistantRight, StoreError } from './types.ts';
import { profileApi } from './profile-api.ts';
import { loadOwn, openReview } from './review.ts';
import { setTitle } from './review-core.ts';
import { sentWhen } from './profile-core.ts';
import { approveFirst } from './hand.ts';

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

/* The address each of these sends people back to is on the server's list (services/api/src/oauth/sent-to.ts,
   KNOWN_CALLBACKS): a product added here is to be added there too, or its consent page asks for one more tick. */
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
    '<p class="cx-next"><b>What happens next:</b> your assistant opens this site and asks you to sign in. That is how it gets your permission. You can remove its access at any time.</p>' +
    (p.id === 'other' ? '<details class="ac-more"><summary>My assistant cannot do the sign-in step</summary><div class="ac-more-body">' +
      '<p>Some assistants and tools only take a key instead. Make a personal access token under <b>Advanced</b>, the last tab of this page, and give it to your assistant as the header <code>Authorization: Bearer</code> followed by the token.</p>' +
      '<p>Treat a token like a password: anyone who has it can read the family record as you.</p>' +
      '<button type="button" class="btn quiet small" id="cx-to-tokens">Make a token</button></div></details>' : '');
}

/* What an assistant may do once an administrator has let it act as one, and what it never may. */
const ACT_CAN = 'With it on, the assistant can add to pages and change them at once, read what waits for review and decide what you or your own assistants sent, see everyone’s accounts with their email addresses, link or disable them, and send invitations to named people.';
const ACT_CANNOT = 'What relatives send, anything that takes something away, and any picture still wait for a person on the site. An assistant can never make or remove administrators, or delete accounts.';

/* What an assistant may do once its member lets it make changes, and what still waits. */
const CHANGE_CAN = 'With it on, what the assistant changes shows to the family straight away, as if you had made the change yourself. It is kept in the change log, where an administrator can take it back.';
const CHANGE_CANNOT = 'A picture of somebody who has an account still waits for them. An assistant can never remove a person, or turn its own switches on. With it off, everything it sends waits, for you or an administrator to keep.';
/* The two switches: what each is called, what is asked before it is turned on, and what is said once it is saved. */
const RIGHTS: Record<AssistantRight, { label: string; ask: string; can: string; cannot: string; on: string; off: string }> = {
  admin: { label: 'May act as an administrator', ask: ' act as an administrator?', can: ACT_CAN, cannot: ACT_CANNOT, on: ' may act as an administrator.', off: ' cannot act as an administrator.' },
  changes: { label: 'May make changes without review', ask: ' make changes without review?', can: CHANGE_CAN, cannot: CHANGE_CANNOT, on: ' may make changes without review.', off: ' sends what it changes for review.' },
};

/** One switch of one connection. "May act as an administrator" is drawn for an administrator only, "May make changes without review" for everybody. */
export function rightSwitch(id: string, name: string, on: boolean, right: AssistantRight = 'admin'): string {
  return '<label class="switch cx-right" for="' + esc(id) + '"><input type="checkbox" role="switch" id="' + esc(id) + '" data-' + right + '-right' + (on ? ' checked' : '') + '><span>' + RIGHTS[right].label + '<span class="sr">: ' + esc(name) + '</span></span></label>';
}
/* Where a connected app sends people: the fact beside the name it gave itself. HTML. */
type Goes = AssistantConnection['to'];
const hostHtml = (to: Goes): string => '<b class="oa-host">' + esc(to.host) + '</b>' + (to.kind === 'known' ? ' (' + esc(to.assistant) + '’s own address)' : to.kind === 'device' ? ' (an app on your own device)' : ' (<b class="cx-odd">not an address this site knows</b>)');
function goesTo(c: AssistantConnection): string {
  const calls = c.name ? 'Calls itself ' + esc(c.name) + (c.to.host ? '; sends' : '') : c.to.host ? 'Sends' : '';
  const said = calls + (c.to.host ? ' you to ' + hostHtml(c.to) : '');
  return (said ? said + '. ' : '') + (c.to.recorded ? '' : 'Connected before this was recorded' + (c.to.host ? ', so the address is the one the app registered.' : ': where it sends you is not known.'));
}
/** Wires one such switch. Turning it on is asked twice, turning it off is not; it is locked while it saves; `tell` says what came of it, in a line that is there already.
    `c`: the connection, for an app: the question says where it sends people, and an address the site does not know is asked about once more. */
export function wireRight(box: HTMLInputElement, name: string, save: (on: boolean) => Promise<unknown>, tell: (said: string) => void, c?: AssistantConnection, right: AssistantRight = 'admin'): void {
  const R = RIGHTS[right];
  const odd = !!c && c.to.kind !== 'known' && c.to.kind !== 'device', at = c && c.to.host ? c.to.host : '';
  const sure = (): Promise<boolean> => !odd ? Promise.resolve(true) : u.ask({ title: at ? 'Do you know ' + at + '?' : 'Do you know this app?',
    body: '<p>' + (at ? 'This app sends you to <b class="oa-host">' + esc(at) + '</b>, which is not an address this site knows.' : 'This site has no record of where this app sends you.') + ' Anyone can give an app any name, so “' + esc(name) + '” proves nothing.</p><p>Go on only if you connected it yourself and know whose it is. Otherwise leave it off and remove its access.</p>',
    ok: 'Yes, turn it on', cancel: 'Leave it off', danger: true });
  const put = (on: boolean): void => {
    box.checked = on; box.disabled = true; tell('Saving…');
    save(on).then(() => { tell('Saved: ' + name + (on ? R.on : R.off)); },
      (e: StoreError) => { box.checked = !on; tell('That was not saved: ' + (e.message || 'try again.')); }).then(() => { box.disabled = false; if (box.isConnected) box.focus({ preventScroll: true }); });
  };
  box.addEventListener('change', () => {
    if (!box.checked) { put(false); return; }
    /* it shows as on only once that is chosen */
    box.checked = false;
    u.ask({ title: 'Let ' + name + R.ask, body: (c ? '<p>' + goesTo(c) + '</p>' : '') + '<p>' + R.can + '</p><p>' + R.cannot + '</p><p>You can turn it off at any time.</p>', ok: 'Turn it on', cancel: 'Leave it off' }).then((yes) => (yes ? sure() : false)).then((yes) => { if (yes) put(true); else box.focus({ preventScroll: true }); });
  });
}

/** The card's inner HTML, less the steps (drawn by `wireConnect`). `admin`: an administrator, who may let an assistant do more, each by its own switch in the list. */
export function connectHtml(admin: boolean): string {
  const now = chosen();
  return '<p>Let an AI assistant such as Claude or ChatGPT look things up in the family record for you.</p>' +
    /* the assistants already connected come first: whoever has some comes here for them, not to connect another */
    '<section class="cx-conn" aria-labelledby="cx-conn-h"><h3 class="cx-h" id="cx-conn-h">Connected assistants</h3>' +
    (admin ? '<div class="cx-act-say"><p>Each has a switch, <b>May act as an administrator</b>. It is off until you turn it on, for that assistant alone. ' + ACT_CAN + '</p><p>' + ACT_CANNOT + '</p></div>' : '') +
    (approveFirst() ? '' : '<div class="cx-act-say"><p>Each has a switch, <b>May make changes without review</b>. It is off until you turn it on, for that assistant alone. ' + CHANGE_CAN + '</p><p>' + CHANGE_CANNOT + '</p></div>') +
    '<div id="cx-conn-list"></div><p class="note" id="cx-conn-said" role="status"></p></section>' +
    '<section class="cx-sent" id="cx-sent" aria-labelledby="cx-sent-h" hidden><h3 class="cx-h" id="cx-sent-h" tabindex="-1">What your assistant sent</h3><p class="note">It waits for you. Look at it, and keep what is right: it then shows as your own change. An administrator can decide it too.</p><p class="flash" id="cx-sent-said" role="status" hidden></p><div id="cx-sent-list"></div></section>' +
    '<div class="cx-pick" role="group" aria-label="Which assistant do you use?"><p class="cx-ask" aria-hidden="true">Which assistant do you use?</p><div class="cx-row">' +
    PRODUCTS.map((p) => '<button type="button" class="cx-opt" data-cx="' + esc(p.id) + '" aria-pressed="' + (p === now ? 'true' : 'false') + '" aria-controls="cx-steps">' + esc(p.name) + '</button>').join('') + '</div></div>' +
    '<div id="cx-steps" class="cx-steps"></div>' +
    '<div class="cx-can">' +
    '<div><h3 class="cx-h">What it can do</h3><ul><li>Search the family</li><li>Read profiles and their sources</li><li>Explain how two people are related</li><li>Send changes, which you or an administrator look at first</li></ul></div>' +
    '<div><h3 class="cx-h">What it cannot do</h3><ul><li>Change the record by itself' + (approveFirst() && !admin ? '' : ', unless you turn on its switch above') + '</li><li>See anything you cannot see</li></ul></div></div>';
}

/* The assistants this account has connected, each with its name, when it was last used, its switch (an
   administrator's list only) and "Remove access" (asked once more), from the API; the server's own Connected apps page is the way there only if the list cannot be read. */
function drawConnections(): void {
  const box = u.$('cx-conn-list'); if (!box) return;
  const tell = (s: string): void => { const t = u.$('cx-conn-said'); if (t) t.textContent = s; };
  u.whileLoading(box, 'Fetching your connected assistants…', store.connections(), { shape: 'rows', count: 1 }).then((list) => {
    if (!box.isConnected) return;
    const none = '<p class="note">No assistant is connected yet.</p>', admin = !!(st.user && st.user.isAdmin);
    if (!list.length) { box.innerHTML = none; return; }
    const called = list.map((c) => c.name || c.host || 'An assistant without a name');
    box.innerHTML = '<ul class="plain cx-conns">' + list.map((c, i) =>
      '<li class="cx-conn-row"><div class="cx-conn-who"><b>' + esc(called[i]) + '</b>' + (c.host && c.name ? ' <span class="note">(' + esc(c.host) + ')</span>' : '') +
        '<span class="note cx-conn-when">' + goesTo(c) + '</span><span class="note cx-conn-when">' + (c.lastUsedAt ? 'Last used ' + esc(u.date(c.lastUsedAt)) : 'Not used yet') + ' · connected ' + esc(u.date(c.connectedAt)) + '</span></div>' +
        (admin ? rightSwitch('cx-right-' + i, called[i], c.admin === true) : '') +
        (approveFirst() ? '' : rightSwitch('cx-changes-' + i, called[i], c.changes === true, 'changes')) +
        '<button type="button" class="btn quiet small" data-cx-off="' + i + '">Remove access<span class="sr"> of ' + esc(called[i]) + '</span></button></li>').join('') + '</ul>';
    list.forEach((c, i) => {
      const right = u.$('cx-right-' + i);
      if (right instanceof HTMLInputElement) wireRight(right, called[i], (on) => store.setConnectionRight(c.id, 'admin', on), tell, c);
      const changes = u.$('cx-changes-' + i);
      if (changes instanceof HTMLInputElement) wireRight(changes, called[i], (on) => store.setConnectionRight(c.id, 'changes', on), tell, c, 'changes');
    });
    box.querySelectorAll<HTMLButtonElement>('[data-cx-off]').forEach((b) => {
      b.addEventListener('click', () => {
        const i = Number(b.dataset.cxOff), c = list[i], name = called[i]; if (!c) return;
        u.ask({ title: 'Remove the access of ' + name + '?', body: '<p>' + goesTo(c) + '</p><p>It can no longer read the family record for you, straight away. You can connect it again at any time.</p>', ok: 'Remove access', cancel: 'Keep it', danger: true }).then((yes) => {
          if (!yes) return;
          u.busy(b, true, 'Removing…');
          const gone = (said: string): void => {
            const row = b.closest('li'); if (row) row.remove();
            if (!box.querySelector('li')) box.innerHTML = none;
            tell(said);
          };
          store.deleteConnection(c.id).then(() => { gone(name + ' has no access any more.'); },
            (e: StoreError) => { if (e.code === 'not_found') { gone(name + ' had no access any more already.'); return; } u.busy(b, false); tell('Its access could not be removed: ' + (e.message || 'try again.')); });
        });
      });
    });
  }, () => {
    if (!box.isConnected) return;
    box.innerHTML = '<p class="note">The list of connected assistants could not be read just now.</p><p><a class="btn quiet" href="/oauth/connections">See your connected assistants, or remove their access</a></p>';
  });
}

/* What the member's own assistants sent and is still to be decided, a row for each set (or page): the section is there
   only while something waits. The dialog is the one the administrators review with (review.ts). */
function drawSent(said?: string): Promise<void> {
  const sec = u.$('cx-sent'), box = u.$('cx-sent-list'); if (!sec || !box || approveFirst()) return Promise.resolve();
  return profileApi.assistantSets().then((sets) => {
    if (!box.isConnected) return;
    const line = u.$('cx-sent-said');
    if (line) { line.hidden = !said; line.textContent = said || ''; }
    sec.hidden = !sets.length && !said;
    box.innerHTML = sets.length ? '<ul class="plain cx-conns">' + sets.map((s, i) => '<li class="cx-conn-row"><div class="cx-conn-who"><b>' + esc(setTitle(s)) + '</b><span class="note cx-conn-when">' + (s.id ? '“' + esc(s.summary) + '” · ' : '') + s.counts.waiting + (s.counts.waiting === 1 ? ' change' : ' changes') + ' · sent ' + esc(sentWhen(s.created, Date.now())) + '</span></div>' +
      '<button type="button" class="btn small" data-cx-review="' + i + '" aria-haspopup="dialog">Look at it<span class="sr">: ' + esc(setTitle(s)) + '</span></button></li>').join('') + '</ul>' : '<p class="note">Nothing else is waiting.</p>';
    box.querySelectorAll<HTMLButtonElement>('[data-cx-review]').forEach((b) => {
      b.addEventListener('click', () => {
        const s = sets[Number(b.dataset.cxReview)]; if (!s) return;
        openReview({ title: setTitle(s), admin: false, own: true, load: () => loadOwn(s.ref), back: () => [b.isConnected ? b : null, u.$('cx-sent-h')],
          done: (r) => (r.kept ? (store.invalidate(), A.reloadIndex()) : Promise.resolve()).then(() => drawSent(r.words)),
        }).then((opened) => { if (!opened) void drawSent('That had been decided meanwhile.'); }, (e: StoreError) => { void drawSent(e.message || 'That could not be opened. Try again.'); });
      });
    });
  }, () => { /* the list of what waits is also under My suggestions */ });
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
  void drawSent();
}
