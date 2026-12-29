/* A page small enough to be read in one go, for the tests that press the app's own buttons (setup-waiting.test.ts):
   the app writes its pages as HTML and finds what it wrote by id or by a plain selector, and that is what is here. No
   layout, no styles, no scripts. It is no part of the app: nothing but a test imports it.

   Elements are looked for by tag, #id, .class, [attribute], [attribute="value"], :not([attribute="value"]) and :scope, alone or together, one inside
   another ("a b", "a > b"), and in lists ("a, b"). Anything else throws, so that a test never passes on a selector
   that was not understood. */

const VOID = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0' };
const plain = (s: string): string => s.replace(/&(#?\w+);/g, (all, name: string) => ENTITY[name] ?? all);
const safe = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const camel = (s: string): string => s.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
const dashed = (s: string): string => s.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

export interface PageEvent { type: string; target: El; defaultPrevented: boolean; preventDefault(): void; stopPropagation(): void }
type Listener = (e: PageEvent) => void;

class Text {
  parent: El | null = null;
  readonly data: string;
  constructor(data: string) { this.data = data; }
}
type Item = El | Text;

export class El {
  parent: El | null = null;
  items: Item[] = [];
  readonly tag: string;
  readonly style: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Listener[]>();
  private typed: string | null = null;
  returnValue = '';
  scrollLeft = 0; scrollWidth = 0; clientWidth = 0; offsetLeft = 0; offsetWidth = 0;
  constructor(tag = 'div') { this.tag = tag; }

  get tagName(): string { return this.tag.toUpperCase(); }
  get content(): El { return this; }
  get parentElement(): El | null { return this.parent; }
  get children(): El[] { return this.items.filter((x): x is El => x instanceof El); }
  get firstElementChild(): El | null { return this.children[0] ?? null; }
  get isConnected(): boolean { return this === page.root || (this.parent !== null && this.parent.isConnected); }

  getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
  setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); }
  removeAttribute(k: string): void { this.attrs.delete(k); }
  hasAttribute(k: string): boolean { return this.attrs.has(k); }
  private flag(k: string, on: boolean): void { if (on) this.attrs.set(k, ''); else this.attrs.delete(k); }
  get id(): string { return this.attrs.get('id') ?? ''; }
  set id(v: string) { this.attrs.set('id', v); }
  get className(): string { return this.attrs.get('class') ?? ''; }
  set className(v: string) { this.attrs.set('class', v); }
  get hidden(): boolean { return this.attrs.has('hidden'); }
  set hidden(on: boolean) { this.flag('hidden', on); }
  get disabled(): boolean { return this.attrs.has('disabled'); }
  set disabled(on: boolean) { this.flag('disabled', on); }
  get classList(): { add(...c: string[]): void; remove(...c: string[]): void; contains(c: string): boolean; toggle(c: string, on?: boolean): void } {
    const have = (): string[] => this.className.split(/\s+/).filter(Boolean);
    const add = (...c: string[]): void => { this.className = [...new Set([...have(), ...c])].join(' '); };
    const remove = (...c: string[]): void => { this.className = have().filter((x) => !c.includes(x)).join(' '); };
    return { add, remove, contains: (c) => have().includes(c), toggle: (c, on) => { if (on ?? !have().includes(c)) add(c); else remove(c); } };
  }
  get dataset(): Record<string, string | undefined> {
    return new Proxy({}, {
      get: (_t, k) => this.attrs.get('data-' + dashed(String(k))),
      set: (_t, k, v) => { this.attrs.set('data-' + dashed(String(k)), String(v)); return true; },
      deleteProperty: (_t, k) => this.attrs.delete('data-' + dashed(String(k))),
      ownKeys: () => [...this.attrs.keys()].filter((k) => k.startsWith('data-')).map((k) => camel(k.slice(5))),
    });
  }
  get value(): string {
    if (this.typed !== null) return this.typed;
    if (this.tag === 'textarea') return this.textContent;
    if (this.tag !== 'select') return this.attrs.get('value') ?? '';
    const options = this.querySelectorAll('option');
    return (options.find((o) => o.hasAttribute('selected')) ?? options[0])?.getAttribute('value') ?? '';
  }
  set value(v: string) { this.typed = String(v); }
  private ticked: boolean | null = null;
  get checked(): boolean { return this.ticked ?? this.attrs.has('checked'); }
  set checked(on: boolean) { this.ticked = on; }

  get textContent(): string { return this.items.map((x) => (x instanceof El ? x.textContent : x.data)).join(''); }
  set textContent(v: string) { this.clear(); if (v) this.put(new Text(String(v))); }
  get innerHTML(): string { return this.items.map((x) => (x instanceof El ? x.outerHTML : safe(x.data))).join(''); }
  set innerHTML(html: string) { this.clear(); read(String(html), this); }
  get outerHTML(): string {
    const open = '<' + this.tag + [...this.attrs].map(([k, v]) => ' ' + k + (v === '' ? '' : '="' + safe(v) + '"')).join('') + '>';
    return VOID.has(this.tag) ? open : open + this.innerHTML + '</' + this.tag + '>';
  }
  private clear(): void { for (const x of this.items) x.parent = null; this.items = []; }
  put(x: Item): void { x.parent?.drop(x); x.parent = this; this.items.push(x); }
  drop(x: Item): void { this.items = this.items.filter((y) => y !== x); x.parent = null; }
  /** (what a template holds is moved, not the template) */
  appendChild(x: El): El { if (x.tag === 'template') for (const y of [...x.items]) this.put(y); else this.put(x); return x; }
  append(...all: (El | string)[]): void { for (const x of all) if (typeof x === 'string') this.put(new Text(x)); else this.appendChild(x); }
  remove(): void { this.parent?.drop(this); }
  replaceWith(x: El): void { const p = this.parent; if (!p) return; x.parent?.drop(x); p.items[p.items.indexOf(this)] = x; x.parent = p; this.parent = null; }
  contains(x: El | null): boolean { for (let e = x; e; e = e.parent) if (e === this) return true; return false; }

  private get below(): El[] { return this.children.flatMap((c) => [c, ...c.below]); }
  querySelectorAll(selector: string): El[] { return this.below.filter((e) => fits(e, selector, this)); }
  querySelector(selector: string): El | null { return this.querySelectorAll(selector)[0] ?? null; }
  matches(selector: string): boolean { return fits(this, selector, null); }
  closest(selector: string): El | null { for (let e: El | null = this; e; e = e.parent) if (e.matches(selector)) return e; return null; } // eslint-disable-line @typescript-eslint/no-this-alias

  addEventListener(type: string, fn: Listener): void { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener(type: string, fn: Listener): void { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((x) => x !== fn)); }
  fire(type: string): PageEvent {
    let stopped = false;
    const e: PageEvent = { type, target: this, defaultPrevented: false, preventDefault: () => { e.defaultPrevented = true; }, stopPropagation: () => { stopped = true; } };
    for (let at: El | null = this; at && !stopped; at = at.parent) for (const fn of at.listeners.get(type) ?? []) fn(e); // eslint-disable-line @typescript-eslint/no-this-alias
    return e;
  }
  /** As a finger does: nothing happens on what cannot be pressed; a form's own button sends the form. */
  click(): void {
    if (this.disabled) return;
    if (this.fire('click').defaultPrevented) return;
    if (this.tag === 'button' && this.getAttribute('type') !== 'button') this.closest('form')?.fire('submit');
  }
  focus(): void { page.active = this; }
  scrollIntoView(): void { /* there is nothing to scroll */ }
  getBoundingClientRect(): { top: number; left: number; width: number; height: number } { return { top: 0, left: 0, width: 0, height: 0 }; }
  showModal(): void { this.setAttribute('open', ''); }
  get open(): boolean { return this.hasAttribute('open'); }
  close(): void { if (!this.open) return; this.removeAttribute('open'); this.fire('close'); }
  /** At the end of what is inside, which is all the app's dialogs ask for. */
  insertAdjacentHTML(where: string, html: string): void {
    if (where !== 'beforeend') throw new Error('This page does not write ' + where + '.');
    const t = new El('template');
    read(html, t);
    this.appendChild(t);
  }
}

function read(html: string, into: El): void {
  let at = into;
  for (const m of html.matchAll(/<!--[\s\S]*?-->|<\/([a-z][\w-]*)\s*>|<([a-z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s">]+))?)*)\s*\/?>|[^<]+|</gi)) {
    const [all, close, open, attrs] = m;
    if (all.startsWith('<!--')) continue;
    if (close) {
      let e: El | null = at;
      while (e && e !== into && e.tag !== close.toLowerCase()) e = e.parent;
      if (!e || e === into) throw new Error('</' + close + '> closes nothing that is open.');
      at = e.parent as El;
    } else if (open) {
      const e = page.make(open.toLowerCase());
      for (const a of (attrs ?? '').matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"]+)))?/g)) e.attrs.set(a[1].toLowerCase(), plain(a[2] ?? a[3] ?? a[4] ?? ''));
      at.put(e);
      if (!VOID.has(e.tag) && !/\/>$/.test(all)) at = e;
    } else at.put(new Text(plain(all)));
  }
}

const PART = /^(?:([a-z][\w-]*|\*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="?([^"\]]*)"?)?\]|(:scope)|:not\(\[([\w-]+)="?([^"\]]*)"?\]\))/i;
function fitsOne(e: El, simple: string, scope: El | null): boolean {
  let rest = simple;
  while (rest) {
    const m = PART.exec(rest);
    if (!m) throw new Error('This page does not know the selector ' + simple);
    rest = rest.slice(m[0].length);
    const [, tag, id, cls, attr, value, itself, not, but] = m;
    if (tag && tag !== '*' && e.tag !== tag.toLowerCase()) return false;
    if (id && e.id !== id) return false;
    if (cls && !e.classList.contains(cls)) return false;
    if (attr && (value === undefined ? !e.hasAttribute(attr) : e.getAttribute(attr) !== value)) return false;
    if (itself && e !== scope) return false;
    if (not && e.getAttribute(not) === but) return false;
  }
  return true;
}
function fits(e: El, selector: string, scope: El | null): boolean {
  return selector.split(',').some((one) => {
    const steps = one.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
    const walk = (at: El | null, i: number): boolean => {
      if (!at || !fitsOne(at, steps[i], scope)) return false;
      if (i === 0) return true;
      if (steps[i - 1] === '>') return walk(at.parent, i - 2);
      for (let up = at.parent; up; up = up.parent) if (walk(up, i - 1)) return true;
      return false;
    };
    return walk(e, steps.length - 1);
  });
}

class Button extends El { }
class Input extends El { }
class Select extends El { }
class TextArea extends El { }
class Form extends El { }
class Dialog extends El { }
class Progress extends El { }
class Image extends El { }
class Anchor extends El { }
const KIND: Record<string, new (tag: string) => El> = { button: Button, input: Input, select: Select, textarea: TextArea, form: Form, dialog: Dialog, progress: Progress, img: Image, a: Anchor };

export interface Page {
  root: El;
  active: El | null;
  make(tag: string): El;
  open(FH: Record<string, unknown>): void;
  el(id: string): El;
  text(e?: El): string;
  button(label: string, within?: El): El;
}
export const page: Page = {
  root: null as unknown as El,
  active: null as El | null,
  make: (tag: string): El => new (KIND[tag] ?? El)(tag),
  /** The shell the app is written into (web/index.html has more of it), and the names the modules look for. `FH`: the deployment's settings. */
  open(FH: Record<string, unknown>): void {
    page.root = new El('html');
    page.root.innerHTML = '<body><main id="main" tabindex="-1"></main><dialog id="dlg"><h2 id="dlg-t"></h2><div id="dlg-b"></div><button type="button" id="dlg-no"></button><button type="button" id="dlg-ok"></button></dialog></body>';
    const dialog = page.el('dlg');
    for (const [id, answer] of [['dlg-ok', 'ok'], ['dlg-no', 'no']]) page.el(id).addEventListener('click', () => { dialog.returnValue = answer; dialog.removeAttribute('open'); dialog.fire('close'); });
    const at = new URL('http://localhost/');
    const quiet = (): void => { /* nothing happens here */ };
    const document = {
      baseURI: at.href, title: '', documentElement: page.root, body: page.root.querySelector('body'), head: new El('head'),
      get activeElement() { return page.active; },
      getElementById: (id: string) => page.root.querySelectorAll('[id]').find((e) => e.id === id) ?? null,
      querySelector: (s: string) => page.root.querySelector(s), querySelectorAll: (s: string) => page.root.querySelectorAll(s),
      createElement: (tag: string) => page.make(tag), addEventListener: quiet, removeEventListener: quiet,
    };
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); }, clear: () => { kept.clear(); }, key: () => null, length: 0 };
    const names: Record<string, unknown> = {
      /* (what the build puts in: web/build.ts) */ __FH_DEV__: false, __FH_BUILD__: 'test',
      FH, document, location: at, localStorage: storage, sessionStorage: storage, Element: El, HTMLElement: El, HTMLButtonElement: Button, HTMLInputElement: Input, HTMLSelectElement: Select, HTMLTextAreaElement: TextArea, HTMLFormElement: Form, HTMLDialogElement: Dialog, HTMLProgressElement: Progress, HTMLImageElement: Image, HTMLAnchorElement: Anchor,
      history: { state: null, replaceState: quiet, pushState: quiet, back: quiet }, addEventListener: quiet, removeEventListener: quiet, scrollTo: quiet, matchMedia: () => ({ matches: false, addEventListener: quiet }),
      requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0), MutationObserver: class { observe(): void { /* nothing is watched */ } disconnect(): void { /* nor here */ } }, window: globalThis,
    };
    /* (some of these are names of Node's own, which do not take an assignment) */
    for (const [k, value] of Object.entries(names)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  },
  el(id: string): El {
    const e = page.root.querySelectorAll('[id]').find((x) => x.id === id);
    if (!e) throw new Error('There is no #' + id + ' on the page: ' + page.text().slice(0, 300));
    return e;
  },
  /** What can be read on the page, without what is hidden. */
  text(e: El = page.root): string {
    const words = (x: Item): string => (x instanceof Text ? x.data : x.hidden || (x.tag === 'dialog' && !x.hasAttribute('open')) ? '' : x.items.map(words).join('') + (/^(p|h\d|li|div|section|button|dd|dt|td|th|legend|label|summary)$/.test(x.tag) ? '\n' : ''));
    return words(e).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  },
  /** The button or link that says this, as it is read. */
  button(label: string, within: El = page.root): El {
    const all = within.querySelectorAll('button, a').filter((b) => page.text(b).startsWith(label));
    if (all.length !== 1) throw new Error(all.length + ' buttons say “' + label + '”: ' + page.text(within).slice(0, 400));
    return all[0];
  },
};
