/* Api mode only: somebody who is not in the family tree adds themselves to it, through a relative who is (the first step of
   the setup, setup.ts; the server's side is services/api/src/core/joining.ts).

   One question on a page, each with a way back:
     what the relative is to them   a parent; a husband, wife or partner; a grandparent; an uncle or aunt
     who that is                    a name → at most three cards → "This is …"
     the parent in between          with a grandparent, an uncle or an aunt: one of the names listed, or one that is not
     themselves                     name, birth, sex: and they are in the tree, and in
     somebody of that name          "Is one of these you?" before a second person of the name is made
   "I do not know who to pick" leads to the note for the administrators from every page. What was typed is kept from
   page to page. The server hands out handles, never ids; one that has run out leads back to the search. */
import { u } from './core.ts';
import { dateField, dateRead, dateText, dateWire } from './datefield.ts';
import { setupApi } from './setup-api.ts';
import type { SetupCandidate, SetupJoin, SetupParentInBetween, SetupPersonCard, SetupRelation, SetupRelativeChosen, SetupRelativeFound, SetupRelativeSearch, SetupStatus } from './setup-api.ts';
import type { FormError } from './ui.ts';
import type { StoreError } from './types.ts';

const esc = u.esc, field = u.field, val = u.val;

/** What this page needs of the one around it (setup.ts). */
export interface JoinPage {
  box: HTMLElement;
  /** still the page that is open */
  current(): boolean;
  /** what they said of themselves when they looked for themselves */
  me: { name: string; birthSurname: string; born: string };
  /** the note for the administrators, for whoever can name nobody */
  tell(): void;
  back(): void;
  backLabel: string;
  /** "Skip for now", where there is such a thing */
  skip: string;
  wireSkip(): void;
  apply(s: SetupStatus): void;
  /** the account was decided about meanwhile: where it stands now */
  read(): void;
  /** the heading takes the focus, and the page is read from its top */
  focus(): void;
  /** "This is me", as of the search for themselves; `refused` says what went wrong */
  claim(c: SetupCandidate, btn: HTMLButtonElement, refused: (msg: string) => void): void;
  bornProblem(y: string): string;
}

interface Words { pick: string; ask: string; is: string; hint: string }
export const RELATIONS: readonly (readonly [SetupRelation, Words])[] = [
  ['parent', { pick: 'My mother or father', ask: 'Who is your mother or father?', is: 'This is my mother or father', hint: 'Whichever of the two is in the family tree.' }],
  ['spouse', { pick: 'My husband, wife or partner', ask: 'Who is your husband, wife or partner?', is: 'This is my husband, wife or partner', hint: '' }],
  ['grandparent', { pick: 'My grandmother or grandfather', ask: 'Who is your grandmother or grandfather?', is: 'This is my grandmother or grandfather', hint: 'Any one of the four who is in the family tree.' }],
  ['uncle-aunt', { pick: 'My uncle or aunt', ask: 'Who is your uncle or aunt?', is: 'This is my uncle or aunt', hint: 'An uncle or aunt by marriage is fine too.' }],
];
const wordsOf = (r: SetupRelation): Words => (RELATIONS.find((x) => x[0] === r) || RELATIONS[0])[1];
export const SEXES: [string, string][] = [['', 'Not recorded'], ['F', 'Female'], ['M', 'Male']];

const andList = (names: string[]): string => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]);
/* all that is shown of a person before the record is open: the name, the year of birth, the parents' names; of a relative, the year they died as well */
export function personCard(c: SetupPersonCard & { died?: boolean; deathYear?: number | null }, action?: string): string {
  return '<div class="setup-person"><p class="setup-name">' + esc(c.name) + '</p><dl class="facts small"><dt>Born</dt><dd>' + (c.birthYear ? esc(c.birthYear) : '<span class="note">Year not on record</span>') + '</dd>' +
    (c.died ? '<dt>Died</dt><dd>' + (c.deathYear ? esc(c.deathYear) : '<span class="note">Year not on record</span>') + '</dd>' : '') + '<dt>Parents</dt><dd>' +
    (c.parents.length ? esc(andList(c.parents)) : '<span class="note">None on record</span>') + '</dd></dl>' + (action || '') + '</div>';
}
const fullEnough = (name: string): boolean => name.split(/\s+/).filter((w) => w.length > 1).length >= 2;
const years = (x: { birthYear: number | null; deathYear: number | null }): string => (x.birthYear || x.deathYear ? [x.birthYear ? 'born ' + x.birthYear : '', x.deathYear ? 'died ' + x.deathYear : ''].filter(Boolean).join(', ') : '');

export function joinSteps(p: JoinPage): void {
  const box = p.box, me = { ...p.me, sex: '' };
  let relation: SetupRelation = 'parent', sought: Omit<SetupRelativeSearch, 'relation'> = { name: '' }, chosen: SetupRelativeChosen | null = null, between: SetupParentInBetween | null = null, betweenName = '';
  let named = { name: '', sex: '', living: '', side: '' };

  const page = (heading: string, body: string): void => { box.innerHTML = '<section class="panel" aria-labelledby="su-h"><h2 id="su-h" class="setup-q" tabindex="-1">' + esc(heading) + '</h2>' + body + '</section>'; };
  const on = (id: string, run: () => void): void => { const b = u.$(id); if (b) b.addEventListener('click', run); };
  const backButton = (label: string): string => '<button type="button" class="btn quiet" id="su-j-back">' + esc(label) + '</button>';
  const dontKnow = (label = 'I do not know who to pick'): string => '<button type="button" class="linkish setup-dunno" id="su-j-tell">' + esc(label) + '</button>';
  const go = (draw: () => void): void => { draw(); p.focus(); };
  function failed(form: ParentNode, e: StoreError, where = ''): void { u.showErrors(form, [{ id: where, msg: e.message || 'Something went wrong. Try again.' }]); }
  /* what ends this way of adding oneself, or this choice, whichever page is open. True: it was dealt with */
  function ended(e: StoreError): boolean {
    if (e.code === 'signin' || !p.current()) return true;
    if (e.code === 'already_linked' || e.code === 'ask_administrator') { p.read(); return true; }
    if (e.code === 'invalid_choice') { go(() => { who('That choice has run out: it is kept for a while only. Please look for your relative again.'); }); return true; }
    return false;
  }

  /* ---- what are they to you? ---- */
  function what(): void {
    page('Who in the family are you related to?', '<p>You are not in the family tree yet, so you can add yourself now. Think of one relative who may be in it already. It does not matter whether they are living. <b>What are they to you?</b></p>' +
      '<div class="setup-picks">' + RELATIONS.map(([id, w]) => '<button type="button" class="btn quiet setup-pick" data-rel="' + id + '">' + esc(w.pick) + '</button>').join('') + '</div>' +
      '<p>' + dontKnow() + '</p><div class="actions">' + backButton(p.backLabel) + p.skip + '</div>');
    box.querySelectorAll<HTMLButtonElement>('[data-rel]').forEach((b) => {
      b.addEventListener('click', () => { const r = RELATIONS.find((x) => x[0] === b.dataset.rel); if (r) { if (r[0] !== relation) sought = { name: '' }; relation = r[0]; go(() => { who(); }); } });
    });
    on('su-j-tell', p.tell); on('su-j-back', p.back); p.wireSkip();
  }

  /* ---- who is that? ---- */
  function who(said = ''): void {
    const w = wordsOf(relation);
    page(w.ask, (said ? '<p class="flash" role="status">' + esc(said) + '</p>' : '') +
      '<form id="f-kin" class="form" novalidate>' + u.formTop() +
      field({ id: 'su-k-name', label: 'Their full name', required: true, autocomplete: 'off', value: sought.name, hint: (w.hint ? w.hint + ' ' : '') + 'A first name and a surname. The surname they were born with works too.', attrs: ' maxlength="120"' }) +
      '<details class="setup-more-hints"' + (sought.born || sought.parentName ? ' open' : '') + '><summary>Several people may have that name?</summary>' +
      field({ id: 'su-k-born', label: 'The year they were born', optional: true, autocomplete: 'off', value: sought.born || '', hint: 'About right is good enough.', attrs: ' maxlength="4" inputmode="numeric"' }) +
      field({ id: 'su-k-parent', label: 'The name of one of their parents', optional: true, autocomplete: 'off', value: sought.parentName || '', attrs: ' maxlength="120"' }) + '</details>' +
      '<div class="actions"><button class="btn" type="submit" id="su-k-find">Look for them</button>' + backButton('Back') + '</div></form>' +
      '<div id="su-results" class="setup-results" aria-live="polite"></div><p>' + dontKnow('I cannot find anybody') + '</p>');
    const form = u.el('f-kin', HTMLFormElement), find = u.el('su-k-find', HTMLButtonElement), results = u.el('su-results');
    on('su-j-tell', p.tell); on('su-j-back', () => { go(what); });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      sought = { name: val('su-k-name') };
      const born = val('su-k-born'), parentName = val('su-k-parent'), errs: FormError[] = [];
      if (born) sought.born = born;
      if (parentName) sought.parentName = parentName;
      if (!fullEnough(sought.name)) errs.push({ id: 'su-k-name', msg: sought.name ? 'Give their full name: a first name and a surname.' : 'Enter their full name.' });
      if (born && !/^\d{4}$/.test(born)) errs.push({ id: 'su-k-born', msg: 'Give the year with four digits (for example 1950), or leave it empty.' });
      if (u.showErrors(form, errs)) return;
      u.busy(find, true, 'Looking…'); results.innerHTML = '';
      setupApi.findRelative({ relation, ...sought }).then((r) => {
        if (!p.current()) return;
        u.busy(find, false); found(results, r.candidates || [], r.more === true, Number(r.attemptsLeft) || 0, find);
      }, (err: StoreError) => {
        if (ended(err)) return;
        u.busy(find, false);
        if (err.code === 'too_many_attempts') { find.disabled = true; failed(form, { ...err, message: 'That is enough searches for today. Tell the administrators how you are related (below), and they add you. Or try again tomorrow.' }); return; }
        failed(form, err, err.code === 'invalid_input' ? 'su-k-name' : '');
      });
    });
  }
  function found(results: HTMLElement, list: SetupRelativeFound[], more: boolean, left: number, find: HTMLButtonElement): void {
    const w = wordsOf(relation);
    results.innerHTML = (list.length ?
      '<h3 class="h3" id="su-res-h" tabindex="-1">' + (list.length === 1 ? 'Is this them?' : 'Is it one of these?') + '</h3><ul class="setup-cands">' + list.map((c, i) => '<li>' + personCard(c, '<button type="button" class="btn" data-kin="' + i + '">' + esc(w.is) + '<span class="sr">: ' + esc(c.name) + '</span></button>') + '</li>').join('') + '</ul>' +
      '<p class="note">' + (more ? 'More people have that name. If it is none of these, add the year they were born, or a parent’s name, and look again.' : (list.length === 1 ? 'Not them?' : 'None of these?') + ' Try another spelling, or the surname they were born with.') + '</p>' :
      '<h3 class="h3" id="su-res-h" tabindex="-1">Nobody of that name</h3><p>Nobody in the family tree matches that name. Try another spelling, or the surname they were born with. Or go back, and choose another relative.</p>') +
      '<p class="note" id="su-left">' + (left > 0 ? 'You can search ' + (left === 1 ? 'once more' : left + ' more times') + ' today.' : 'That was the last search for today. If none of these is right, tell the administrators how you are related.') + '</p>';
    if (left <= 0) find.disabled = true;
    results.querySelectorAll<HTMLButtonElement>('[data-kin]').forEach((b) => {
      b.addEventListener('click', () => {
        const c = list[Number(b.dataset.kin)];
        if (!c) return;
        u.busy(b, true, 'One moment…');
        setupApi.chooseRelative(c.ref).then((r) => {
          if (!p.current()) return;
          chosen = r; between = null; betweenName = ''; named = { name: '', sex: '', living: '', side: '' };
          go(asksParent() ? parent : yourself);
        }, (e: StoreError) => { if (ended(e)) return; u.busy(b, false); failed(u.el('f-kin'), e); });
      });
    });
    u.el('su-res-h').focus();
  }
  const asksParent = (): boolean => relation === 'grandparent' || relation === 'uncle-aunt';

  /* ---- the parent in between ---- */
  function parent(): void {
    const c = chosen;
    if (!c) { what(); return; }
    if (!c.parents.length) { notListed(); return; }
    page('Which of these is your mother or father?', '<p>' + (relation === 'grandparent' ? 'These are the children of <b>' + esc(c.relative.name) + '</b> in the family tree.' : 'These are the brothers and sisters of <b>' + esc(c.relative.name) + '</b>' + (c.sides.length > 1 ? ', and of ' + esc(andList(c.sides.slice(1).map((x) => x.name))) : '') + ', in the family tree.') + '</p>' +
      '<div class="setup-picks">' + c.parents.map((x, i) => {
        const more = [years(x), relation === 'uncle-aunt' && c.sides.length > 1 ? 'brother or sister of ' + x.of : ''].filter(Boolean).join(' · ');
        return '<button type="button" class="btn quiet setup-pick" data-parent="' + i + '"><span>' + esc(x.name) + '</span>' + (more ? '<small>' + esc(more) + '</small>' : '') + '</button>';
      }).join('') + '<button type="button" class="btn quiet setup-pick" id="su-p-none">My parent is not listed</button></div><div class="actions">' + backButton('Back') + '</div>');
    box.querySelectorAll<HTMLButtonElement>('[data-parent]').forEach((b) => {
      b.addEventListener('click', () => { const x = c.parents[Number(b.dataset.parent)]; if (x) { between = { ref: x.ref }; betweenName = x.name; go(yourself); } });
    });
    on('su-p-none', () => { go(notListed); }); on('su-j-back', () => { go(() => { who(); }); });
  }
  function notListed(): void {
    const c = chosen;
    if (!c) { what(); return; }
    const sides: [string, string][] = c.sides.map((x) => [x.ref, x.name]);
    page('What is the name of your mother or father?', '<p>' + (relation === 'grandparent' ? 'The one who is a child of <b>' + esc(c.relative.name) + '</b>. They are added to the family tree with you.' : 'The one who is a brother or sister of ' + (sides.length > 1 ? '<b>' + esc(sides[0][1]) + '</b>, or of ' + esc(andList(sides.slice(1).map((x) => x[1]))) : '<b>' + esc(c.relative.name) + '</b>') + '.') + '</p>' +
      '<form id="f-par" class="form" novalidate>' + u.formTop() +
      field({ id: 'su-p-name', label: 'Their full name', required: true, autocomplete: 'off', value: named.name, hint: 'A first name and a surname.', attrs: ' maxlength="120"' }) +
      (sides.length > 1 ? field({ id: 'su-p-side', label: 'Whose brother or sister are they?', required: true, options: [['', 'Choose one'], ...sides], value: named.side }) : '') +
      field({ id: 'su-p-sex', label: 'They are my', optional: true, options: [['', 'Choose one'], ['F', 'Mother'], ['M', 'Father']], value: named.sex }) +
      field({ id: 'su-p-living', label: 'Are they living?', optional: true, options: [['', 'Choose one'], ['yes', 'Yes'], ['no', 'No']], value: named.living }) +
      '<div class="actions"><button class="btn" type="submit">Next</button>' + backButton('Back') + '</div></form>');
    const form = u.el('f-par', HTMLFormElement);
    const keep = (): void => { named = { name: val('su-p-name'), sex: val('su-p-sex'), living: val('su-p-living'), side: val('su-p-side') }; };
    on('su-j-back', () => { keep(); go(c.parents.length ? parent : () => { who(); }); });
    form.addEventListener('submit', (e) => {
      e.preventDefault(); keep();
      const errs: FormError[] = [];
      if (!fullEnough(named.name)) errs.push({ id: 'su-p-name', msg: named.name ? 'Give their full name: a first name and a surname.' : 'Enter their full name.' });
      if (sides.length > 1 && !named.side) errs.push({ id: 'su-p-side', msg: 'Choose whose brother or sister they are.' });
      if (u.showErrors(form, errs)) return;
      between = { name: named.name, ...(named.sex ? { sex: named.sex } : {}), ...(named.living === 'yes' ? { living: true as const } : {}), ...(named.side ? { side: named.side } : {}) };
      betweenName = named.name;
      go(yourself);
    });
  }

  /* ---- themselves ---- */
  function placed(c: SetupRelativeChosen): string {
    const x = '<b>' + esc(c.relative.name) + '</b>', y = '<b>' + esc(betweenName) + '</b>', isNew = !!between && !('ref' in between);
    if (relation === 'parent') return 'You are added as a child of ' + x + '.';
    if (relation === 'spouse') return 'You are added as the husband, wife or partner of ' + x + '.';
    if (relation === 'grandparent') return 'You are added as a child of ' + y + (isNew ? ', who is added too' : '') + ', and a grandchild of ' + x + '.';
    return 'You are added as a child of ' + y + (isNew ? '. If we cannot tell where ' + esc(betweenName) + ' belongs in the tree, an administrator puts you in the right place.' : ', and so as a relative of ' + x + '.');
  }
  function yourself(): void {
    const c = chosen;
    if (!c) { what(); return; }
    page('And who are you?', '<p>' + placed(c) + '</p><p>The family sees you in the tree at once, with a note that an administrator has not confirmed it yet. The family record opens for you.</p>' +
      '<form id="f-join" class="form" novalidate>' + u.formTop() +
      field({ id: 'su-j-name', label: 'Your full name', required: true, autocomplete: 'name', value: me.name, hint: 'A first name and a surname, as the family knows you.', attrs: ' maxlength="120"' }) +
      dateField('su-j-born', 'When you were born', false, me.born) +
      field({ id: 'su-j-birthname', label: 'Birth surname, if different', optional: true, autocomplete: 'off', value: me.birthSurname, hint: 'The surname you were born with.', attrs: ' maxlength="80"' }) +
      field({ id: 'su-j-sex', label: 'Sex', optional: true, options: SEXES, value: me.sex, hint: 'So that the tree can say “daughter” or “son”.' }) +
      '<div class="actions"><button class="btn" type="submit" id="su-join">Add me to the family tree</button>' + backButton('Back') + '</div></form>');
    dateWire('su-j-born');
    const form = u.el('f-join', HTMLFormElement);
    const keep = (): void => { me.name = val('su-j-name'); me.born = dateText(dateRead('su-j-born')); me.birthSurname = val('su-j-birthname'); me.sex = val('su-j-sex'); };
    on('su-j-back', () => { keep(); go(!asksParent() ? () => { who(); } : between && !('ref' in between) ? notListed : parent); });
    form.addEventListener('submit', (e) => {
      e.preventDefault(); keep();
      const dob = dateRead('su-j-born'), errs: FormError[] = [];
      if (!fullEnough(me.name)) errs.push({ id: 'su-j-name', msg: me.name ? 'Give your full name: a first name and a surname.' : 'Enter your full name.' });
      else if (/[<>]/.test(me.name + me.birthSurname)) errs.push({ id: 'su-j-name', msg: 'A name cannot contain < or >.' });
      if ((dob.year || dob.month) && p.bornProblem(dob.year)) errs.push({ id: 'su-j-born', msg: dob.year ? p.bornProblem(dob.year) : 'Add the year you were born, or leave the month empty.' });
      if (u.showErrors(form, errs)) return;
      send(form, u.el('su-join'), false);
    });
  }
  function send(form: HTMLElement, btn: HTMLElement, someoneElse: boolean): void {
    const c = chosen;
    if (!c) return;
    const body: SetupJoin = { choice: c.choice, name: me.name };
    if (/\d{4}/.test(me.born)) body.born = me.born;
    if (me.birthSurname) body.birthSurname = me.birthSurname;
    if (me.sex) body.sex = me.sex;
    if (between) body.parent = between;
    if (someoneElse) body.allowDuplicate = true;
    /* nothing can be changed or pressed twice while it saves */
    u.busy(btn, true, 'Adding you…'); form.inert = true;
    setupApi.join(body).then((s) => { if (p.current()) p.apply(s); }, (e: StoreError) => {
      if (ended(e)) return;
      u.busy(btn, false); form.inert = false;
      if (e.code === 'namesake_exists') { const l = e.body && Array.isArray(e.body.candidates) ? e.body.candidates as SetupCandidate[] : []; go(() => { same(l); }); return; }
      /* (what was wrong is said on the page where it can be put right) */
      const at = (draw: () => void, id: string, where: string): void => { go(draw); failed(u.el(id), e, where); };
      if (e.code === 'impossible_years') { at(yourself, 'f-join', 'su-j-born'); return; }
      if (e.code === 'parent_needed') { at(notListed, 'f-par', 'su-p-name'); return; }
      if (e.code === 'invalid_input') { at(yourself, 'f-join', /born|birth|year/i.test(e.message) ? 'su-j-born' : 'su-j-name'); return; }
      failed(form, e);
    });
  }

  /* ---- somebody of that name ---- */
  function same(list: SetupCandidate[]): void {
    page('Is one of these you?', '<p>' + (list.length === 1 ? 'Somebody of that name, or nearly, is in the family tree already. If that is you' : 'People of that name, or nearly, are in the family tree already. If one of them is you') + ', say so: then nobody is in the tree twice.</p><div id="su-same">' + u.formTop() +
      '<ul class="setup-cands">' + list.map((c, i) => '<li>' + personCard(c, '<button type="button" class="btn" data-same="' + i + '">This is me<span class="sr">: ' + esc(c.name) + '</span></button>') + '</li>').join('') + '</ul></div>' +
      '<div class="actions"><button type="button" class="btn quiet" id="su-same-no">No, I am someone else</button>' + backButton('Back') + '</div>');
    const form = u.el('su-same');
    box.querySelectorAll<HTMLButtonElement>('[data-same]').forEach((b) => {
      b.addEventListener('click', () => { const c = list[Number(b.dataset.same)]; if (c) p.claim(c, b, (msg) => { u.busy(b, false); u.showErrors(form, [{ id: '', msg }]); }); });
    });
    on('su-same-no', () => { send(form, u.el('su-same-no'), true); }); on('su-j-back', () => { go(yourself); });
  }

  what();
}

/** "a daughter of Bea Alder", as the administrators and the member are told of it. */
export function relationWords(relation: string, relative: string, sex?: string | null): string {
  const w = (f: string, m: string, n: string): string => (sex === 'F' ? f : sex === 'M' ? m : n);
  return relation === 'parent' ? 'the ' + w('daughter', 'son', 'child') + ' of ' + relative : relation === 'spouse' ? 'married to, or the partner of, ' + relative : relation === 'grandparent' ? 'a ' + w('granddaughter', 'grandson', 'grandchild') + ' of ' + relative : 'a ' + w('niece', 'nephew', 'niece or nephew') + ' of ' + relative;
}
