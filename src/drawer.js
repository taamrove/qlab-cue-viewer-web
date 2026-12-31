// Side drawer: custom cue editor (song picker / stamp / cue form / to-dos /
// access) and the per-viewer filter panel. All state that matters lives
// elsewhere (relay for cues, localStorage for filters); this module is view +
// intent only, wired up through the `ctx` callbacks main.js provides.
//
// Everything is organised by TARGET — what a cue is tied to. Normally that's
// an item (a song file in the open cue list: key 'cue:<uniqueID>'); cues made
// before item anchoring are tied to a whole group ('grp:<path>').

import {
  buildCueData, buildPrecueData, chainDescendants, deptsOf, fmtPrecise, NO_DEPT, parseTime, parseShift,
  allMessages, buildMessageData, receiptText,
} from './customCues.js';

// Signed offset for chained cues, in the same m:ss.s style as times.
const fmtOffset = (o) => `${o < 0 ? '-' : '+'}${Math.abs(o) < 60 ? Math.abs(o).toFixed(1) : fmtPrecise(Math.abs(o))}`;
import { getOwnerKey, setOwnerKey } from './itemsClient.js';

const $ = (id) => document.getElementById(id);
const LAST_DEPT_KEY = 'qlab-viewer.lastDept';

function lsGet(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

export function initDrawer(ctx) {
  const el = {
    drawer: $('drawer'), close: $('drawer-close'),
    tabCues: $('tab-cues'), tabFilter: $('tab-filter'),
    panelCues: $('panel-cues'), panelFilter: $('panel-filter'),
    songSelect: $('song-select'), songPrev: $('song-prev'), songNext: $('song-next'), stamp: $('stamp-btn'), stampTime: $('stamp-time'), stampHint: $('stamp-hint'),
    newBtn: $('new-btn'), list: $('cue-list'), listEmpty: $('cue-list-empty'),
    form: $('cue-form'), formTitle: $('form-title'), formRo: $('form-ro'), formError: $('form-error'),
    fLabel: $('f-label'), fAt: $('f-at'), fDur: $('f-dur'), fWarn: $('f-warn'), fDept: $('f-dept'),
    fVis: $('f-vis'), fSong: $('f-song'), fNote: $('f-note'),
    fAfter: $('f-after'), fAtLabel: $('f-at-label'), fTimeHint: $('f-time-hint'),
    fDelete: $('f-delete'), fCancel: $('f-cancel'), fSave: $('f-save'),
    deptList: $('dept-list'),
    msgBlock: $('msg-block'), msgForm: $('msg-form'), msgInput: $('msg-input'), msgError: $('msg-error'),
    msgNow: $('msg-now'), msgNowText: $('msg-now-text'), msgNowCount: $('msg-now-count'), msgClear: $('msg-clear'),
    todoList: $('todo-list'), todoForm: $('todo-form'), todoInput: $('todo-input'), todoVis: $('todo-vis'),
    todoError: $('todo-error'),
    relink: $('relink'), relinkWhy: $('relink-why'), relinkForm: $('relink-form'), relinkTo: $('relink-to'),
    relinkShift: $('relink-shift'), relinkMsg: $('relink-msg'), relinkOpen: $('relink-open'), moveResult: $('move-result'),
    accessSummary: $('access-summary'), accessLine: $('access-line'), unlockedRow: $('unlocked-row'), lockBtn: $('lock-btn'), cueCount: $('cue-count'), unlockForm: $('unlock-form'), editKey: $('edit-key'), unlockMsg: $('unlock-msg'),
    keyView: $('owner-key-view'), copyKey: $('copy-key'), useKey: $('use-key'),
    keyForm: $('key-form'), keyInput: $('key-input'),
    fltQlab: $('flt-qlab'), fltShared: $('flt-shared'), fltPrivate: $('flt-private'),
    deptChecks: $('dept-checks'), deptAll: $('dept-all'), deptNone: $('dept-none'),
  };

  // `null` = follow whatever song QLab is playing.
  let selectedKey = null;
  // { id: string|null, visibility, readOnly } of the cue in the form.
  let editing = null;
  let deleteArmedUntil = 0;
  let busy = false;

  // ─── open / close / tabs ──────────────────────────────────────────────────

  function open(tab) {
    el.drawer.hidden = false;
    document.body.classList.add('drawer-open');
    showTab(tab);
    refresh();
  }
  function close() {
    el.drawer.hidden = true;
    queueMicrotask(() => ctx.onSelectionChange?.());
    document.body.classList.remove('drawer-open');
    document.getElementById('cues-btn')?.setAttribute('aria-pressed', 'false');
    closeForm();
  }
  function showTab(tab) {
    const cues = tab === 'cues';
    document.getElementById('cues-btn')?.setAttribute('aria-pressed', String(cues));
    el.panelCues.hidden = !cues;
    el.panelFilter.hidden = cues;
    el.tabCues.classList.toggle('active', cues);
    el.tabFilter.classList.toggle('active', !cues);
    el.tabCues.setAttribute('aria-selected', String(cues));
    el.tabFilter.setAttribute('aria-selected', String(!cues));
  }
  const isOpen = () => !el.drawer.hidden;
  const onCuesTab = () => isOpen() && !el.panelCues.hidden;

  el.close.onclick = close;
  el.tabCues.onclick = () => { showTab('cues'); refresh(); };
  el.tabFilter.onclick = () => { showTab('filter'); refresh(); };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      if (!el.form.hidden) closeForm(); else close();
      return;
    }
    // Space stamps while the cue panel is open — fast rehearsal programming
    // without hunting for the button. Ignored while typing.
    const tag = e.target?.tagName;
    if (e.code === 'Space' && onCuesTab() && !['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag)) {
      e.preventDefault();
      stamp();
    }
  });

  // ─── targets ──────────────────────────────────────────────────────────────

  const targetMap = () => new Map(ctx.getTargets().map((t) => [t.key, t]));
  const selectedTargetKey = () => selectedKey ?? ctx.getCurrentTarget() ?? ctx.getStandbyTarget();
  const selectedTarget = () => targetMap().get(selectedTargetKey()) ?? null;

  function canEdit(c) {
    if (!c) return true;
    return c.visibility === 'shared' ? ctx.items.canEditShared : c.mine;
  }

  // Song <select>: songs grouped by their SHOW (the cue list's groups), with
  // ● playing and ▸ next up. Only rebuilt when the option set changes, so an
  // open <select> on a phone isn't yanked shut by the 4 Hz refresh.
  function fillSongOptions(select, value, { follow = false } = {}) {
    const playing = ctx.getCurrentTarget();
    const next = ctx.getStandbyTarget();
    const targets = ctx.getTargets();
    const mark = (t) => (t.key === playing ? '● ' : t.key === next ? '▸ ' : '');
    const groups = [];
    for (const t of targets) {
      const g = groups.at(-1);
      if (g && g.sub === t.sub) g.items.push(t); else groups.push({ sub: t.sub, items: [t] });
    }
    const sig = JSON.stringify([follow, playing, next, targets.map((t) => [t.key, t.label, t.sub])]);
    if (select.dataset.sig !== sig) {
      select.dataset.sig = sig;
      const nodes = [];
      if (follow) {
        const cur = targets.find((t) => t.key === playing);
        nodes.push(new Option(cur ? `Follow QLab (● ${cur.label})` : 'Follow QLab', ''));
      }
      for (const g of groups) {
        const og = document.createElement('optgroup');
        og.label = g.sub || 'Cue list';
        for (const t of g.items) og.appendChild(new Option(`${mark(t)}${t.label}`, t.key));
        nodes.push(og);
      }
      select.replaceChildren(...nodes);
    }
    select.value = value;
  }

  // ─── refresh (called on item changes and snapshots) ───────────────────────

  function refresh() {
    if (!isOpen()) return;
    const all = ctx.getAllCues();
    const todos = ctx.getAllPrecues();

    if (!el.panelCues.hidden) {
      renderMessage();
      fillSongOptions(el.songSelect, selectedKey ?? '', { follow: true });
      const key = selectedTargetKey();
      renderList(key ? all.filter((c) => c.target === key).sort((a, b) => a.at - b.at) : []);
      renderTodos(key, key ? todos.filter((p) => p.target === key) : []);
      renderRelink(key, all.filter((c) => c.target === key).length, todos.filter((p) => p.target === key).length);
      el.deptList.replaceChildren(...deptsOf([...all, ...todos]).filter(Boolean).map((d) => new Option(d)));
      tick();
    }
    renderAccess();
    if (!el.panelFilter.hidden) renderFilters([...all, ...todos]);
  }

  // The edit form opens IN the list, in place of the cue being edited (a new
  // cue: at the top), so what you're editing is where you tapped — not at the
  // bottom of the drawer under the to-dos.
  function renderList(cues) {
    const sig = JSON.stringify([editing ? (editing.id ?? 'new') : null,
      cues.map((c) => [c.id, c.at, c.label, c.dept, c.visibility, c.mine, c.duration])]);
    if (el.list.dataset.sig === sig) return;
    el.list.dataset.sig = sig;
    el.listEmpty.hidden = cues.length > 0 || !!editing;
    el.cueCount.textContent = cues.length ? String(cues.length) : '';
    // Someone else's change can re-render the list while you type: keep the
    // caret where it was.
    const active = document.activeElement;
    const typing = active && el.form.contains(active);
    const caret = typing && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    const rows = cues.map((c) => {
      const li = document.createElement('li');
      li.className = `cue-row ${c.visibility}${editing?.id === c.id ? ' selected' : ''}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.onclick = () => editCue(c.id);
      const t = document.createElement('span');
      t.className = 'cue-row-time';
      t.textContent = fmtPrecise(c.at) + (c.duration > 0 ? ` +${c.duration}s` : '');
      const icon = document.createElement('span');
      icon.className = 'cue-row-icon';
      icon.textContent = c.visibility === 'private' ? '◆' : '★';
      const label = document.createElement('span');
      label.className = 'cue-row-label';
      label.textContent = c.label;
      if (c.chain) {
        const ch = document.createElement('span');
        ch.className = `cue-row-chain${c.chain.ok ? '' : ' broken'}`;
        ch.textContent = c.chain.ok ? ` ↳ ${fmtOffset(c.chain.offset)}` : ' ↳ ?';
        ch.title = c.chain.ok
          ? `${fmtOffset(c.chain.offset)} after “${c.chain.label}” — moves with it`
          : 'The cue this follows is gone (or not visible here); it stays at its last time';
        label.appendChild(ch);
      }
      const dept = document.createElement('span');
      dept.className = 'cue-row-dept';
      dept.textContent = c.dept;
      btn.append(t, icon, label, dept);
      if (!canEdit(c)) btn.title = 'Read only';
      li.appendChild(btn);
      li.dataset.id = c.id;
      return li;
    });
    if (editing) {
      const li = document.createElement('li');
      li.className = 'cue-edit';
      li.appendChild(el.form);
      const at = rows.findIndex((r) => r.dataset.id === editing.id);
      if (at >= 0) rows[at] = li; else rows.unshift(li);
    }
    el.list.replaceChildren(...rows);
    if (typing) {
      active.focus({ preventScroll: true });
      if (caret) try { active.setSelectionRange(...caret); } catch { /* not a text field */ }
    }
  }

  function renderAccess() {
    const can = ctx.items.canEditShared;
    el.accessSummary.textContent = can ? 'unlocked' : 'locked';
    el.unlockForm.hidden = can;
    el.unlockedRow.hidden = !can;
    // One quiet line on the Cues tab instead of the whole access block.
    const sig = String(can);
    if (el.accessLine.dataset.sig !== sig) {
      el.accessLine.dataset.sig = sig;
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'link-btn';
      go.textContent = can ? 'Settings' : 'Unlock';
      go.onclick = () => { showTab('filter'); refresh(); if (!can) el.editKey.focus(); };
      el.accessLine.replaceChildren(
        document.createTextNode(can ? 'Editing shared cues · ' : 'Shared cues are read only · '), go);
      el.accessLine.classList.toggle('locked', !can);
    }
    const k = getOwnerKey();
    el.keyView.textContent = `••••••••${k.slice(-6)}`;
  }

  // ─── move to another song (new version of a song) ─────────────────────────

  let relinkOpenFor = null;      // key the "Move…" block was opened for manually
  function renderRelink(key, nCues, nTodos) {
    const t = targetMap().get(key);
    const has = nCues + nTodos > 0;
    const orphan = !!t?.orphan;
    const show = has && t?.kind === 'item' && (orphan || relinkOpenFor === key);
    el.relink.hidden = !show;
    el.relink.classList.toggle('orphan', orphan);
    el.relinkOpen.hidden = !has || show || t?.kind !== 'item';
    if (!show) return;
    const what = [nCues && `${nCues} cue${nCues === 1 ? '' : 's'}`, nTodos && `${nTodos} to-do${nTodos === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
    el.relinkWhy.textContent = orphan
      ? `This song is no longer in QLab — probably replaced by a new version. Move its ${what} to the new one:`
      : `Move this song's ${what} to another song:`;
    const { ranked, suggested } = ctx.relinkCandidates(key);
    const sig = JSON.stringify([key, ranked.map((r) => r.key), suggested]);
    if (el.relinkTo.dataset.sig !== sig) {
      el.relinkTo.dataset.sig = sig;
      const opts = [new Option('Choose a song…', '')];
      for (const r of ranked) opts.push(new Option(`${r.key === suggested ? '★ suggested · ' : ''}${r.label}`, r.key));
      el.relinkTo.replaceChildren(...opts);
      el.relinkTo.value = suggested ?? '';
      el.relinkShift.value = '';
      el.relinkMsg.textContent = '';
    }
  }
  el.relinkOpen.onclick = () => { relinkOpenFor = selectedTargetKey(); refresh(); };
  el.relinkForm.onsubmit = async (e) => {
    e.preventDefault();
    const from = selectedTargetKey();
    const to = targetMap().get(el.relinkTo.value);
    const shift = parseShift(el.relinkShift.value);
    if (!to) { el.relinkMsg.textContent = 'Choose the song to move to.'; return; }
    if (shift === null) { el.relinkMsg.textContent = 'Shift must be seconds, e.g. +2.5 or -1.'; return; }
    el.relinkMsg.textContent = 'Moving…';
    const r = await ctx.relink(from, to, shift);
    relinkOpenFor = null;
    const parts = [`Moved ${r.moved}`];
    if (r.skipped) parts.push(`${r.skipped} left behind (shared ones need the editor password, or they're someone else's private cues)`);
    if (r.failed) parts.push(`${r.failed} failed`);
    // Follow the cues to their new song.
    selectedKey = to.key;
    refresh();
    ctx.onSelectionChange?.();
    el.relinkMsg.textContent = '';
    el.moveResult.textContent = `${parts.join(' · ')} → ${to.label}`;
    el.moveResult.hidden = false;
    clearTimeout(el.moveResult._t);
    el.moveResult._t = setTimeout(() => { el.moveResult.hidden = true; }, 8000);
  };

  // ─── message to everyone ──────────────────────────────────────────────────

  const messages = () => allMessages(ctx.items.items);
  // Shows what's up even if this editor dismissed the banner on this device.
  function renderMessage() {
    el.msgBlock.hidden = !ctx.items.canEditShared;
    const m = messages().at(-1);
    el.msgNow.hidden = !m;
    const now = m ? `Showing: “${m.text}”` : '';
    if (el.msgNowText.textContent !== now) el.msgNowText.textContent = now;
    el.msgNowCount.textContent = receiptText(ctx.items.seen.get(m?.id), m);
  }
  // Stays up until the next try: a message that didn't go out matters.
  function messageError(msg) {
    el.msgError.textContent = msg;
    el.msgError.hidden = !msg;
  }
  let sending = false;
  el.msgForm.onsubmit = async (e) => {
    e.preventDefault();
    const typed = el.msgInput.value;
    const data = buildMessageData(typed);
    if (!data.text || sending) return;
    sending = true;
    messageError('');
    const res = await ctx.items.upsert({ id: messages().at(-1)?.id, visibility: 'shared', receipts: true, data });
    sending = false;
    if (!res.ok) return messageError(`Couldn't send: ${res.error}`);
    if (el.msgInput.value === typed) el.msgInput.value = '';
  };
  el.msgClear.onclick = async () => {
    messageError('');
    // Oldest first, so an older one never flashes up in between.
    for (const m of messages()) {
      const res = await ctx.items.remove(m.id);
      // "no such item": another editor just cleared it.
      if (!res.ok && res.error !== 'no such item') return messageError(`Couldn't clear: ${res.error}`);
    }
  };

  // ─── pre-cue to-dos ───────────────────────────────────────────────────────

  let todoDeleteArmed = { id: null, until: 0 };
  function renderTodos(key, todos) {
    const t = targetMap().get(key);
    // To-dos are about a specific song, so only items take them.
    const usable = !!t && t.kind === 'item';
    el.todoForm.hidden = !usable;
    el.todoVis.options[0].disabled = !ctx.items.canEditShared;
    el.todoVis.options[0].textContent = ctx.items.canEditShared ? 'Everyone' : 'Everyone (needs editor password)';
    // Default follows access (Everyone once unlocked), unless the user picked.
    if (!ctx.items.canEditShared) el.todoVis.value = 'private';
    else if (!el.todoVis.dataset.touched) el.todoVis.value = 'shared';
    const sig = JSON.stringify([key, todos.map((p) => [p.id, p.text, p.done, p.dept, p.visibility, p.mine]), ctx.items.canEditShared, todoDeleteArmed.id]);
    if (el.todoList.dataset.sig === sig) return;
    el.todoList.dataset.sig = sig;
    el.todoList.replaceChildren(...todos.map((p) => {
      const li = document.createElement('li');
      li.className = `todo-row ${p.visibility}${p.done ? ' done' : ''}`;
      const allowed = canEdit(p);
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = `dtodo-${p.id}`;
      cb.checked = p.done;
      cb.disabled = !allowed;
      cb.onchange = () => saveTodo(p.id, { done: cb.checked }).then((ok) => { if (!ok) cb.checked = !cb.checked; });
      const label = document.createElement('label');
      label.htmlFor = cb.id;
      label.textContent = p.text;
      li.append(cb, label);
      if (p.visibility === 'private') {
        const m = document.createElement('span');
        m.className = 'todo-private';
        m.textContent = '◆';
        m.title = 'Only you';
        li.appendChild(m);
      }
      if (allowed) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'todo-del';
        const armed = todoDeleteArmed.id === p.id && Date.now() < todoDeleteArmed.until;
        del.textContent = armed ? 'Delete?' : '×';
        del.title = 'Delete to-do';
        del.onclick = async () => {
          if (!(todoDeleteArmed.id === p.id && Date.now() < todoDeleteArmed.until)) {
            todoDeleteArmed = { id: p.id, until: Date.now() + 3000 };
            el.todoList.dataset.sig = '';
            refresh();
            setTimeout(() => { if (todoDeleteArmed.id === p.id) { todoDeleteArmed = { id: null, until: 0 }; el.todoList.dataset.sig = ''; refresh(); } }, 3100);
            return;
          }
          todoDeleteArmed = { id: null, until: 0 };
          const res = await ctx.items.remove(p.id);
          if (!res.ok) todoError(res.error);
        };
        li.appendChild(del);
      }
      return li;
    }));
  }

  async function saveTodo(id, patch) {
    const raw = ctx.items.items.get(id);
    if (!raw) return false;
    const res = await ctx.items.upsert({ id, visibility: raw.visibility, data: { ...raw.data, ...patch } });
    if (!res.ok) todoError(res.error);
    return res.ok;
  }
  function todoError(msg) {
    el.todoError.textContent = msg;
    el.todoError.hidden = false;
    setTimeout(() => { el.todoError.hidden = true; }, 4000);
  }

  el.todoVis.onchange = () => { el.todoVis.dataset.touched = '1'; };
  el.todoForm.onsubmit = async (e) => {
    e.preventDefault();
    const t = selectedTarget();
    const text = el.todoInput.value.trim();
    if (!t || t.kind !== 'item' || !text) return;
    const res = await ctx.items.upsert({
      visibility: el.todoVis.value,
      data: buildPrecueData({ target: t, text, dept: '' }),
    });
    if (!res.ok) return todoError(res.error);
    el.todoInput.value = '';
    el.todoInput.focus();
  };

  // ─── stamp clock ──────────────────────────────────────────────────────────

  // 10 Hz: stamp button clock. Cheap: two text/attr writes.
  function tick() {
    if (!onCuesTab()) return;
    const playing = ctx.getCurrentTarget();
    const t = playing ? ctx.getTargetTime(playing) : null;
    const same = !!playing && selectedTargetKey() === playing;
    el.stamp.disabled = !(t !== null && same && !busy);
    el.stampTime.textContent = t !== null && same ? fmtPrecise(t) : '–:––.–';
    const hint = t === null
      ? 'Stamp works while a song is playing in QLab. You can still add cues and to-dos to any song.'
      : !same ? 'Stamp only works on the song that is playing. Pick "Follow QLab" to stamp.'
      : `Stamps on this song as ${ctx.items.canEditShared ? '"Everyone"' : '"Only me"'} · Space = stamp`;
    if (el.stampHint.textContent !== hint) el.stampHint.textContent = hint;
  }

  // ─── actions ──────────────────────────────────────────────────────────────

  async function stamp() {
    const key = ctx.getCurrentTarget();
    const target = key ? targetMap().get(key) : null;
    const t = key ? ctx.getTargetTime(key) : null;
    if (!target || t === null || busy) return;
    busy = true;
    const visibility = ctx.items.canEditShared ? 'shared' : 'private';
    const at = Math.max(0, t);
    const data = buildCueData({ target, at, label: `Cue ${fmtPrecise(at)}`, dept: lsGet(LAST_DEPT_KEY) });
    const res = await ctx.items.upsert({ visibility, data });
    busy = false;
    if (!res.ok) { el.stampHint.textContent = `Couldn't stamp: ${res.error}`; return; }
    // Open the new cue straight away so it can be named while the moment is fresh.
    openForm({ id: res.id, visibility, mine: visibility === 'private', target: key, ...data }, { isNew: true });
  }

  function newCue() {
    const key = selectedTargetKey();
    if (!key) { el.stampHint.textContent = 'No songs known yet. Waiting for the cue list from QLab.'; return; }
    const t = ctx.getTargetTime(key);
    openForm({
      id: null,
      visibility: ctx.items.canEditShared ? 'shared' : 'private',
      mine: true,
      target: key,
      at: t !== null && t > 0 ? Math.round(t * 10) / 10 : 0,
      duration: 0, warn: 10, label: '', dept: lsGet(LAST_DEPT_KEY), note: '',
    }, { isNew: true });
  }

  function editCue(id) {
    const cue = ctx.getAllCues().find((c) => c.id === id);
    if (!cue) return;
    if (!isOpen()) open('cues'); else showTab('cues');
    // Show the cue in its song's context.
    if (cue.target !== ctx.getCurrentTarget()) selectedKey = cue.target;
    openForm(cue);
    refresh();
  }

  // Open a song in the drawer: from the workspace list, or from the Next up
  // card (which also puts the cursor in the to-do field).
  function openTarget(key, { focusTodo = false } = {}) {
    selectedKey = key;
    closeForm();
    if (!isOpen()) open('cues'); else { showTab('cues'); refresh(); }
    ctx.onSelectionChange?.();
    if (focusTodo) setTimeout(() => { el.todoInput.focus(); el.todoInput.scrollIntoView({ block: 'nearest' }); }, 0);
  }

  // ◀ ▶: step through the songs in show order.
  function step(dir) {
    const songs = ctx.getTargets().filter((t) => t.kind === 'item');
    if (!songs.length) return;
    const i = songs.findIndex((t) => t.key === selectedTargetKey());
    const next = songs[Math.max(0, Math.min(songs.length - 1, (i < 0 ? 0 : i + dir)))];
    if (next) openTarget(next.key);
  }
  el.songPrev.onclick = () => step(-1);
  el.songNext.onclick = () => step(1);

  // Which song the drawer is showing, while it's open on the cues tab.
  const selectedKeyIfOpen = () => (onCuesTab() ? selectedTargetKey() : null);

  function openForm(cue, { isNew = false } = {}) {
    const readOnly = !isNew && !canEdit(cue);
    editing = { id: cue.id, visibility: cue.visibility, readOnly };
    deleteArmedUntil = 0;
    el.form.hidden = false;
    el.formTitle.textContent = cue.id ? 'Edit cue' : 'New cue';
    el.formRo.hidden = !readOnly;
    el.formError.hidden = true;
    el.fLabel.value = cue.label;
    el.fAt.value = cue.after && cue.chain?.ok ? fmtOffset(cue.after.offset) : fmtPrecise(cue.at);
    el.fDur.value = String(cue.duration ?? 0);
    el.fWarn.value = String(cue.warn ?? 10);
    el.fDept.value = cue.dept ?? '';
    el.fNote.value = cue.note ?? '';
    fillSongOptions(el.fSong, cue.target);
    // "Everyone" needs the editor password; keep it selectable only then.
    el.fVis.options[0].disabled = !ctx.items.canEditShared;
    el.fVis.options[0].textContent = ctx.items.canEditShared ? 'Everyone' : 'Everyone (needs editor password)';
    el.fVis.value = cue.visibility;
    fillAfterOptions(cue.chain?.ok ? cue.after.id : '');
    for (const f of [el.fLabel, el.fAt, el.fDur, el.fWarn, el.fDept, el.fVis, el.fSong, el.fNote, el.fAfter]) f.disabled = readOnly;
    el.fSave.hidden = readOnly;
    el.fDelete.hidden = readOnly || !cue.id;
    el.fDelete.textContent = 'Delete';
    el.fCancel.textContent = readOnly ? 'Close' : 'Cancel';
    el.list.dataset.sig = '';        // re-render to put the form in place
    refresh();
    if (!readOnly) setTimeout(() => { el.fLabel.focus({ preventScroll: true }); el.fLabel.select(); }, 0);
    setTimeout(() => el.form.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 0);
  }

  // ─── chained timing ───────────────────────────────────────────────────────

  const cueById = (id) => ctx.getAllCues().find((c) => c.id === id) ?? null;

  // "After <cue>" choices: cues on the form's song, minus this cue and the
  // ones already following it (that would loop). A shared cue can only
  // follow a shared one — others can't see your private cues.
  function fillAfterOptions(selected) {
    const self = editing?.id ?? null;
    const all = ctx.getAllCues();
    const blocked = self ? chainDescendants(all, self) : new Set();
    const shared = el.fVis.value === 'shared';
    const opts = [new Option('At a song time', '')];
    for (const c of all.filter((x) => x.target === el.fSong.value).sort((a, b) => a.at - b.at)) {
      if (c.id === self || blocked.has(c.id)) continue;
      const o = new Option(`After ${c.visibility === 'private' ? '◆' : '★'} ${c.label} (${fmtPrecise(c.at)})`, c.id);
      if (shared && c.visibility !== 'shared') { o.disabled = true; o.textContent += ' · only me'; }
      opts.push(o);
    }
    el.fAfter.replaceChildren(...opts);
    el.fAfter.value = opts.some((o) => o.value === selected && !o.disabled) ? selected : '';
    el.fAfter.dataset.prev = el.fAfter.value;
    updateTimingUi();
  }

  // Song time of what's in the time field right now, in either mode.
  function formTime(anchorId = el.fAfter.value) {
    if (!anchorId) return parseTime(el.fAt.value);
    const a = cueById(anchorId);
    const off = parseShift(el.fAt.value);
    return a && off !== null ? Math.max(0, a.at + off) : null;
  }

  function updateTimingUi() {
    const a = el.fAfter.value ? cueById(el.fAfter.value) : null;
    el.fAtLabel.textContent = a ? 'Offset' : 'At';
    el.fAt.placeholder = a ? '+4.0' : '1:23.5';
    const t = formTime();
    el.fTimeHint.textContent = a
      ? (t !== null ? `Fires at ${fmtPrecise(t)} — moves when “${a.label}” moves. Use - for before it.` : 'Offset like +4, -1.5 or +0:12.')
      : 'Times as m:ss.s or seconds. Length 0 = a flag; Warn = seconds of heads-up before.';
  }

  // Switching mode keeps the cue where it is: the field is converted
  // between song time and offset.
  el.fAfter.onchange = () => {
    const t = formTime(el.fAfter.dataset.prev);
    const a = el.fAfter.value ? cueById(el.fAfter.value) : null;
    if (t !== null) el.fAt.value = a ? fmtOffset(t - a.at) : fmtPrecise(t);
    el.fAfter.dataset.prev = el.fAfter.value;
    updateTimingUi();
  };
  el.fAt.addEventListener('input', updateTimingUi);
  el.fSong.addEventListener('change', () => fillAfterOptions(''));
  el.fVis.addEventListener('change', () => fillAfterOptions(el.fAfter.value));

  function closeForm() {
    editing = null;
    el.form.hidden = true;
    el.list.dataset.sig = '';
    refresh();
  }

  function formError(msg) {
    el.formError.textContent = msg;
    el.formError.hidden = false;
  }

  el.form.onsubmit = async (e) => {
    e.preventDefault();
    if (!editing || editing.readOnly || busy) return;
    const anchor = el.fAfter.value ? cueById(el.fAfter.value) : null;
    if (el.fAfter.value && !anchor) return formError('The cue this should follow is gone. Pick another, or "At a song time".');
    const offset = anchor ? parseShift(el.fAt.value) : null;
    if (anchor && offset === null) return formError('Offset must be like +4, -1.5 or +0:12');
    const at = anchor ? Math.max(0, anchor.at + offset) : parseTime(el.fAt.value);
    const after = anchor ? { id: anchor.id, offset } : null;
    const duration = el.fDur.value.trim() === '' ? 0 : parseTime(el.fDur.value);
    const warn = el.fWarn.value.trim() === '' ? 0 : parseTime(el.fWarn.value);
    if (at === null) return formError('"At" must be a time like 1:23.5 or 83.5');
    if (duration === null) return formError('Length must be seconds, e.g. 8 or 0:08');
    if (warn === null) return formError('Warn must be seconds, e.g. 10');
    const target = targetMap().get(el.fSong.value);
    if (!target) return formError('Pick a song');
    const visibility = el.fVis.value;
    const dept = el.fDept.value.trim();
    const data = buildCueData({ target, at, duration, warn, label: el.fLabel.value, dept, note: el.fNote.value, after });
    busy = true;
    el.fSave.disabled = true;
    const res = await ctx.items.upsert({ id: editing.id ?? undefined, visibility, data });
    busy = false;
    el.fSave.disabled = false;
    if (!res.ok) return formError(res.error);
    if (dept) lsSet(LAST_DEPT_KEY, dept);
    closeForm();
    refresh();
  };

  el.fCancel.onclick = closeForm;

  // Two-step delete instead of confirm(): a blocking dialog in the middle of
  // a show is worse than an extra tap.
  el.fDelete.onclick = async () => {
    if (!editing?.id) return;
    const followers = ctx.getAllCues().filter((c) => c.after?.id === editing.id);
    if (Date.now() > deleteArmedUntil) {
      deleteArmedUntil = Date.now() + 3000;
      el.fDelete.textContent = followers.length
        ? `Tap again — ${followers.length} cue${followers.length > 1 ? 's' : ''} follow${followers.length > 1 ? '' : 's'} it`
        : 'Tap again to delete';
      setTimeout(() => { if (Date.now() > deleteArmedUntil) el.fDelete.textContent = 'Delete'; }, 3100);
      return;
    }
    // Cues that follow this one stay where they are now: pin them to their
    // current song time before the anchor goes, so nothing jumps.
    for (const f of followers) {
      const raw = ctx.items.items.get(f.id);
      if (!raw || !canEdit(f)) continue;
      const { after: _drop, ...data } = raw.data;
      await ctx.items.upsert({ id: f.id, visibility: raw.visibility, data: { ...data, at: f.at } });
    }
    const res = await ctx.items.remove(editing.id);
    if (!res.ok) return formError(res.error);
    closeForm();
    refresh();
  };

  el.stamp.onclick = stamp;
  el.newBtn.onclick = newCue;
  el.songSelect.onchange = () => {
    selectedKey = el.songSelect.value || null;
    closeForm();
    refresh();
    ctx.onSelectionChange?.();
  };

  // ─── access ───────────────────────────────────────────────────────────────

  el.editKey.value = ctx.getEditKey();
  el.unlockForm.onsubmit = async (e) => {
    e.preventDefault();
    const key = el.editKey.value;
    el.unlockMsg.textContent = 'Checking…';
    const ok = await ctx.items.relogin(key);
    ctx.setEditKey(ok ? key : '');
    el.unlockMsg.textContent = ok ? '' : key ? 'Wrong editor password.' : 'Locked: private cues only.';
    if (!ok) el.editKey.value = '';
    refresh();
  };

  el.lockBtn.onclick = async () => {
    el.editKey.value = '';
    ctx.setEditKey('');
    await ctx.items.relogin('');
    el.unlockMsg.textContent = 'Locked: private cues only.';
    refresh();
  };

  // Copy / switch the private key inline: browser prompt() dialogs are
  // blocked in sandboxed hosts (and are clumsy on phones anyway).
  el.copyKey.onclick = async () => {
    try {
      await navigator.clipboard.writeText(getOwnerKey());
      el.unlockMsg.textContent = 'Private key copied. Paste it under "Use another…" on your other device.';
    } catch {
      el.keyForm.hidden = false;
      el.keyInput.value = getOwnerKey();
      el.keyInput.select();
      el.unlockMsg.textContent = 'Select and copy the key above.';
    }
  };
  el.useKey.onclick = () => {
    el.keyForm.hidden = !el.keyForm.hidden;
    el.keyInput.value = '';
    if (!el.keyForm.hidden) el.keyInput.focus();
  };
  el.keyForm.onsubmit = async (e) => {
    e.preventDefault();
    const k = el.keyInput.value.trim();
    if (!k || k === getOwnerKey()) { el.keyForm.hidden = true; return; }
    try { setOwnerKey(k); } catch (err) { el.unlockMsg.textContent = err.message; return; }
    el.keyForm.hidden = true;
    await ctx.items.relogin();
    el.unlockMsg.textContent = 'Private key switched. Your "Only me" cues from that device are shown now.';
    refresh();
  };

  // ─── filters ──────────────────────────────────────────────────────────────

  function renderFilters(all) {
    const f = ctx.getFilters();
    el.fltQlab.checked = f.qlab;
    el.fltShared.checked = f.shared;
    el.fltPrivate.checked = f.private;
    const depts = deptsOf(all);
    const sig = JSON.stringify([depts, f.hiddenDepts]);
    if (el.deptChecks.dataset.sig === sig) return;
    el.deptChecks.dataset.sig = sig;
    if (depts.length === 0) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = 'Departments appear here once custom cues have one.';
      el.deptChecks.replaceChildren(p);
      return;
    }
    el.deptChecks.replaceChildren(...depts.map((d) => {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !f.hiddenDepts.includes(d);
      cb.onchange = () => {
        const cur = ctx.getFilters();
        const hidden = new Set(cur.hiddenDepts);
        if (cb.checked) hidden.delete(d); else hidden.add(d);
        ctx.setFilters({ ...cur, hiddenDepts: [...hidden] });
      };
      const name = document.createElement('span');
      name.textContent = d === NO_DEPT ? '(no department)' : d;
      if (d === NO_DEPT) name.className = 'dim';
      label.append(cb, ' ', name);
      return label;
    }));
  }

  const setFlag = (k) => (e) => ctx.setFilters({ ...ctx.getFilters(), [k]: e.target.checked });
  el.fltQlab.onchange = setFlag('qlab');
  el.fltShared.onchange = setFlag('shared');
  el.fltPrivate.onchange = setFlag('private');
  el.deptAll.onclick = () => ctx.setFilters({ ...ctx.getFilters(), hiddenDepts: [] });
  el.deptNone.onclick = () => ctx.setFilters({ ...ctx.getFilters(), hiddenDepts: deptsOf(ctx.getAllCues()) });

  return { open, close, refresh, tick, editCue, openTarget, isOpen, selectedKey: () => selectedKeyIfOpen() };
}
