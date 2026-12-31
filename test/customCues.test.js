import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTime, fmtPrecise, fmtCountdown, normalizeCue, buildCueData, matchesPath,
  passesFilter, normalizeFilters, deptsOf, cueState, SongClock, NOW_HOLD_S,
  normalizePrecue, buildPrecueData, itemTime, flattenWorkspace,
  nameTokens, nameSimilarity, rankRelinkCandidates, parseShift,
  allMessages, buildMessageData, messageToShow, receiptText,
} from '../src/customCues.js';

const item = (data, extra = {}) => ({ id: 'c1', visibility: 'shared', mine: false, data, ...extra });
const cueData = (o = {}) => buildCueData({ target: { groupPath: ['SHOW 1', 'SANG 3'] }, at: 42, label: 'Pyro', ...o });

test('parseTime accepts seconds, m:ss and h:mm:ss; rejects junk', () => {
  assert.equal(parseTime('83.5'), 83.5);
  assert.equal(parseTime('1:23.5'), 83.5);
  assert.equal(parseTime('1:23,5'), 83.5);
  assert.equal(parseTime('1:02:03'), 3723);
  assert.equal(parseTime(12), 12);
  for (const bad of ['', 'abc', '1:2:3x', '-5', '1::2', null]) assert.equal(parseTime(bad), null, String(bad));
});

test('formatting', () => {
  assert.equal(fmtPrecise(83.54), '1:23.5');
  assert.equal(fmtPrecise(0), '0:00.0');
  assert.equal(fmtCountdown(0.2), '0:01');
  assert.equal(fmtCountdown(61), '1:01');
  assert.equal(fmtCountdown(-3), '0:00');
});

test('normalizeCue validates untrusted items', () => {
  const c = normalizeCue(item(cueData({ dept: ' SFX ', warn: 5 })));
  assert.equal(c.at, 42); assert.equal(c.dept, 'SFX'); assert.equal(c.warn, 5); assert.equal(c.duration, 0);
  assert.equal(normalizeCue(item({ kind: 'note' })), null);
  assert.equal(normalizeCue(item({ ...cueData(), at: -1 })), null);
  assert.equal(normalizeCue(item({ ...cueData(), anchor: { groupPath: [] } })), null);
  assert.equal(normalizeCue(item({ ...cueData(), anchor: { groupPath: [1] } })), null);
  assert.equal(normalizeCue(item({ ...cueData(), label: '  ' })).label, 'Cue');
  assert.equal(normalizeCue(item(cueData(), { visibility: 'private', mine: true })).mine, true);
});

test('matchesPath requires exact group path', () => {
  const c = normalizeCue(item(cueData()));
  assert.ok(matchesPath(c, ['SHOW 1', 'SANG 3']));
  assert.ok(!matchesPath(c, ['SHOW 1', 'SANG 4']));
  assert.ok(!matchesPath(c, ['SANG 3']));
  assert.ok(!matchesPath(c, []));
});

test('filters: visibility toggles and departments', () => {
  const shared = normalizeCue(item(cueData({ dept: 'SFX' })));
  const priv = normalizeCue(item(cueData(), { visibility: 'private', mine: true }));
  const f = normalizeFilters({});
  assert.ok(passesFilter(shared, f) && passesFilter(priv, f));
  assert.ok(!passesFilter(shared, { ...f, shared: false }));
  assert.ok(!passesFilter(priv, { ...f, private: false }));
  assert.ok(!passesFilter(shared, { ...f, hiddenDepts: ['SFX'] }));
  assert.ok(!passesFilter(priv, { ...f, hiddenDepts: [''] }));
  assert.deepEqual(deptsOf([shared, priv]), ['SFX', '']);
  assert.deepEqual(normalizeFilters({ qlab: false, hiddenDepts: ['x', 3] }), { qlab: false, shared: true, private: true, hiddenDepts: ['x'] });
});

test('cueState phases for instant cues', () => {
  const c = normalizeCue(item(cueData({ at: 30, warn: 10 })));
  assert.equal(cueState(c, 0).phase, 'upcoming');
  assert.equal(cueState(c, 20).phase, 'warning');
  assert.equal(cueState(c, 25).remaining, 5);
  assert.equal(cueState(c, 30).phase, 'now');
  assert.equal(cueState(c, 30 + NOW_HOLD_S - 0.01).phase, 'now');
  assert.equal(cueState(c, 30 + NOW_HOLD_S).phase, 'passed');
});

test('cueState phases for timed cues', () => {
  const c = normalizeCue(item(cueData({ at: 10, duration: 8, warn: 0 })));
  assert.equal(cueState(c, 9.9).phase, 'upcoming');
  const s = cueState(c, 14);
  assert.equal(s.phase, 'active'); assert.equal(s.progress, 0.5);
  assert.equal(cueState(c, 18).phase, 'passed');
});

test('SongClock extrapolates only while advancing, never goes backwards, detects restart', () => {
  const k = 'SHOW 1 › SANG 3';
  const clk = new SongClock();
  assert.equal(clk.update(k, 10, 0), true);          // first sight counts as a change
  assert.equal(clk.now(500), 10);                     // not yet known to be advancing
  clk.update(k, 10.25, 250);
  assert.equal(clk.now(500), 10.5);                   // extrapolates
  assert.equal(clk.now(5000), 11.0);                  // capped at +0.75 s (paused = silent bridge)
  clk.update(k, 10.3, 600);                           // pause: tiny advance then freeze
  clk.update(k, 10.3, 850);
  assert.equal(clk.now(2000), 11.0, 'clamped, does not jump backwards');
  assert.equal(clk.update(k, 0.2, 900), true, 'restart detected');
  assert.equal(clk.now(900), 0.2);
  assert.equal(clk.update('SHOW 1 › SANG 4', 0, 1000), true, 'song change detected');
});

test('anchor.groupId round-trips and is optional', () => {
  const withId = buildCueData({ target: { groupPath: ['S', 'SANG 3'], groupId: 'ABC-123' }, at: 5, label: 'x' });
  assert.deepEqual(withId.anchor, { groupPath: ['S', 'SANG 3'], groupId: 'ABC-123' });
  assert.equal(normalizeCue({ id: 'a', data: withId }).groupId, 'ABC-123');
  const noId = buildCueData({ target: { groupPath: ['S', 'SANG 3'] }, at: 5, label: 'x' });
  assert.deepEqual(noId.anchor, { groupPath: ['S', 'SANG 3'] });
  assert.equal(normalizeCue({ id: 'b', data: noId }).groupId, null);
  assert.equal(normalizeCue({ id: 'c', data: { ...noId, anchor: { groupPath: ['S'], groupId: 7 } } }).groupId, null);
});

test('item anchors: tied to a QLab cue id, keyed separately from groups', () => {
  const d = buildCueData({ target: { cueId: 'Q-FEVER', cueName: 'SDV_Fever.mp4' }, at: 12.5, label: 'Confetti' });
  assert.deepEqual(d.anchor, { cueId: 'Q-FEVER', cueName: 'SDV_Fever.mp4' });
  const c = normalizeCue({ id: 'i', data: d });
  assert.equal(c.cueId, 'Q-FEVER');
  assert.equal(c.target, 'cue:Q-FEVER');
  assert.equal(c.groupPath, null);
  assert.equal(normalizeCue({ id: 'g', data: cueData() }).target, 'grp:SHOW 1 › SANG 3');
  assert.equal(normalizeCue({ id: 'x', data: { ...d, anchor: {} } }), null);
});

test('pre-cues: validated to-dos tied to an item', () => {
  const d = buildPrecueData({ target: { cueId: 'Q1', cueName: 'Fever' }, text: '  Swap HH mic  ' });
  assert.deepEqual(d, { kind: 'precue', anchor: { cueId: 'Q1', cueName: 'Fever' }, text: 'Swap HH mic', done: false, dept: '' });
  const p = normalizePrecue({ id: 'p', visibility: 'private', mine: true, data: { ...d, done: true } });
  assert.equal(p.done, true); assert.equal(p.target, 'cue:Q1'); assert.equal(p.mine, true);
  assert.equal(normalizePrecue({ id: 'e', data: { ...d, text: '   ' } }), null);
  assert.equal(normalizePrecue({ id: 'k', data: cueData() }), null, 'a cue is not a pre-cue');
  assert.equal(normalizeCue({ id: 'k', data: d }), null, 'a pre-cue is not a cue');
  assert.equal(buildPrecueData({ target: { cueId: 'Q' }, text: 'x'.repeat(400) }).text.length, 300);
});

test('itemTime: action elapsed, negative through pre-wait, null when not ticking', () => {
  assert.equal(itemTime({ preWait: 5, preWaitElapsed: 2, elapsed: 0 }), -3);
  assert.equal(itemTime({ preWait: 5, preWaitElapsed: 5, elapsed: 4.5 }), 4.5);
  assert.equal(itemTime({ preWait: 0, elapsed: 30 }), 30);
  assert.equal(itemTime({ preWait: 5, preWaitElapsed: 0, elapsed: 0 }), null);
  assert.equal(itemTime({}), null);
});

test('flattenWorkspace keeps order and ancestor names', () => {
  const tree = [
    { id: 'g1', name: 'SHOW 2', cues: [{ id: 'a', name: 'LaVie.mp4', type: 'Video', duration: 185 }, { id: 'b', name: 'Fever.mp4', type: 'Video', duration: 157 }] },
    { id: 'g2', name: 'SHOW 5', cues: [{ id: 'm', name: 'Medusa', cues: [{ id: 'w', name: 'Medusa.wav', type: 'Audio' }] }] },
  ];
  const flat = flattenWorkspace(tree);
  assert.deepEqual(flat.map((x) => x.id), ['a', 'b', 'w']);
  assert.deepEqual(flat[1].path, ['SHOW 2']);
  assert.deepEqual(flat[2].path, ['SHOW 5', 'Medusa']);
  assert.deepEqual(flat[2].groupIds, ['g2', 'm']);
});

test('relink: names compare on meaningful words, not production boilerplate', () => {
  assert.deepEqual(nameTokens('SDV_Fever_INST_XOA.mp4'), ['fever']);
  assert.deepEqual(nameTokens('SDV_DuskTillDawn_INST(Kim Rune & Kaja)_Semming.mp4'), ['dusktilldawn', 'kim', 'rune', 'kaja', 'semming']);
  assert.equal(nameSimilarity('SDV_Fever_INST_XOA.mp4', 'SDV_Fever_INST_v2_XOA.mov'), 1);
  assert.equal(nameSimilarity('SDV_Fever_INST_XOA.mp4', 'SDV_LaVieEnRose_INST_XOA.mp4'), 0);
  const { ranked, suggested } = rankRelinkCandidates('SDV_Natural_NST(Lang intro)(Kim Rune)_Semming.mp4', [
    { key: 'a', label: 'SDV_Unstoppable_XOA.mp4' },
    { key: 'b', label: 'SDV_Natural_NST(Kort intro)(Kim Rune)_Semming_v3.mp4' },
    { key: 'c', label: 'SDV_Boom_Med_WalkOff_XOA.mp4' },
  ]);
  assert.equal(suggested, 'b');
  assert.equal(ranked[0].key, 'b');
  assert.equal(rankRelinkCandidates('SDV_Fever.mp4', [{ key: 'x', label: 'SDV_Boom.mp4' }]).suggested, null, 'no weak suggestions');
});

test('parseShift: signed seconds or m:ss', () => {
  assert.equal(parseShift(''), 0);
  assert.equal(parseShift('+2.5'), 2.5);
  assert.equal(parseShift('-1'), -1);
  assert.equal(parseShift('-0:03.5'), -3.5);
  assert.equal(parseShift('abc'), null);
});

import { isSongUnit, timelineTime, timelineDuration, allIds } from '../src/customCues.js';

test('timeline groups flatten to one song unit; other groups open up', () => {
  const tree = [
    { id: 'show', name: 'SHOW 2', type: 'Group', mode: 2, cues: [
      { id: 'tl', name: 'Medusa', type: 'Group', mode: 3, cues: [
        { id: 'v', name: 'Medusa.mov', type: 'Video', duration: 200 },
        { id: 'a', name: 'Medusa.wav', type: 'Audio', duration: 210 },
      ] },
      { id: 'fever', name: 'Fever.wav', type: 'Audio', duration: 180 },
    ] },
  ];
  const units = flattenWorkspace(tree, [], [], { units: true });
  assert.deepEqual(units.map((u) => u.id), ['tl', 'fever']);
  assert.equal(units[0].timeline, true);
  assert.ok(units[0].childIds.has('a'));
  assert.equal(units[0].duration, 210);
  assert.ok(units.every(isSongUnit));
  // Without units it stays item-level, as before.
  assert.deepEqual(flattenWorkspace(tree).map((u) => u.id), ['v', 'a', 'fever']);
  assert.deepEqual(allIds(tree), ['show', 'tl', 'v', 'a', 'fever']);
  assert.equal(timelineDuration({ duration: 230, cues: [] }), 230);
});

test('timeline clock = child pre-wait + child time, ignoring finished children', () => {
  const kids = [
    { id: 'a', preWait: 0, duration: 10, elapsed: 0, preWaitElapsed: 0, groupIds: ['tl'] },     // finished: 0/0
    { id: 'b', preWait: 12, duration: 30, elapsed: 5, groupIds: ['tl'] },                       // playing
    { id: 'c', preWait: 40, duration: 5, preWaitElapsed: 17, elapsed: 0, groupIds: ['tl'] },    // in pre-wait
  ];
  assert.equal(timelineTime(kids, 'tl'), 17);
  assert.equal(timelineTime([kids[0]], 'tl'), null);
  // Nested group children only count when no direct child is ticking.
  const nested = { id: 'n', preWait: 2, elapsed: 1, groupIds: ['tl', 'sub'] };
  assert.equal(timelineTime([kids[1], nested], 'tl'), 17);
  assert.equal(timelineTime([nested], 'tl'), 3);
});

import { resolveChains, chainDescendants, normalizeCue as nc, buildCueData as bcd } from '../src/customCues.js';

const mk = (id, at, extra = {}, vis = 'shared') => nc({
  id, visibility: vis,
  data: { ...bcd({ target: { cueId: 'song', cueName: 'Song' }, at, label: id }), ...extra },
});

test('chained cues follow their anchor, through chains of chains', () => {
  const cues = resolveChains([
    mk('spot', 9),
    mk('confetti', 0, { after: { id: 'spot', offset: 4 } }),
    mk('pyro', 0, { after: { id: 'confetti', offset: -1.5 } }),
  ]);
  const at = Object.fromEntries(cues.map((c) => [c.id, c.at]));
  assert.deepEqual(at, { spot: 9, confetti: 13, pyro: 11.5 });
  assert.equal(cues[1].chain.ok, true);
  assert.equal(cues[1].chain.label, 'spot');
  // Move the anchor: dependents move with it.
  const moved = resolveChains([mk('spot', 11), mk('confetti', 13, { after: { id: 'spot', offset: 4 } })]);
  assert.equal(moved[1].at, 15);
});

test('broken chains fall back to the stored time', () => {
  const gone = resolveChains([mk('confetti', 13, { after: { id: 'deleted', offset: 4 } })]);
  assert.equal(gone[0].at, 13);
  assert.equal(gone[0].chain.ok, false);
  // A shared cue can't rest on a private one (others can't see it).
  const priv = resolveChains([mk('spot', 9, {}, 'private'), mk('confetti', 20, { after: { id: 'spot', offset: 4 } })]);
  assert.equal(priv[1].at, 20);
  // Loops don't hang and don't throw.
  const loop = resolveChains([mk('a', 1, { after: { id: 'b', offset: 1 } }), mk('b', 5, { after: { id: 'a', offset: 1 } })]);
  assert.ok(loop.every((c) => Number.isFinite(c.at)));
  // Never before the song starts.
  assert.equal(resolveChains([mk('s', 1), mk('t', 9, { after: { id: 's', offset: -5 } })])[1].at, 0);
});

test('chainDescendants finds everything downstream', () => {
  const cues = [mk('a', 1), mk('b', 0, { after: { id: 'a', offset: 1 } }), mk('c', 0, { after: { id: 'b', offset: 1 } }), mk('d', 3)];
  assert.deepEqual([...chainDescendants(cues, 'a')].sort(), ['b', 'c']);
});

test('editor message: newest shared one shows until dismissed', () => {
  const msg = (id, text, updatedAt, extra = {}) =>
    ({ id, visibility: 'shared', createdAt: 1, updatedAt, data: buildMessageData(text), ...extra });
  const items = (...list) => new Map(list.map((i) => [i.id, i]));
  assert.equal(messageToShow(items(), null), null);
  assert.deepEqual(messageToShow(items(msg('a', '  Hold  ', 100)), 0), { id: 'a', text: 'Hold', sentAt: 100, sentByMe: false });
  assert.equal(messageToShow(items(msg('a', 'Hold', 100)), 100), null);
  assert.equal(messageToShow(items(msg('a', 'Hold', 200)), 100).sentAt, 200);          // same text, sent again
  // Two at once: newest wins whatever the order, and dismissing it doesn't bring up the older one.
  const two = items(msg('b', 'New', 200), msg('a', 'Old', 100), { ...item(cueData()), updatedAt: 999 });
  assert.equal(messageToShow(two, 0).text, 'New');
  assert.equal(messageToShow(two, 200), null);
  assert.deepEqual(allMessages(two).map((m) => m.id), ['a', 'b']);
  // Private ones never count, even when newer; nor do empty or malformed ones.
  const fake = msg('editor-message', 'Fake', 300, { visibility: 'private' });
  assert.equal(messageToShow(items(msg('a', 'Hold', 100), fake), 0).text, 'Hold');
  assert.equal(messageToShow(items(fake, msg('c', '   ', 400), msg('d', '', 500, { data: { kind: 'message', text: { a: 1 } } })), 0), null);
  assert.equal(buildMessageData('x'.repeat(500)).text.length, 200);
  // Never mistaken for a cue or a to-do.
  assert.equal(normalizeCue(msg('a', 'Hold', 100)), null);
  assert.equal(normalizePrecue(msg('a', 'Hold', 100)), null);
});

test('receipt count: only for the message it belongs to', () => {
  const m = { id: 'a', text: 'Hold', sentAt: 100 };
  assert.equal(receiptText({ updatedAt: 100, count: 4, total: 6 }, m), 'Got it: 4 of 6 screens');
  assert.equal(receiptText({ updatedAt: 100, count: 0, total: 1 }, m), 'Got it: 0 of 1 screen');
  assert.equal(receiptText({ updatedAt: 100, count: 0, total: 0 }, m), 'No other screens open');
  assert.equal(receiptText({ updatedAt: 90, count: 4, total: 6 }, m), '');     // the previous message's
  assert.equal(receiptText(undefined, m), '');                                 // older relay, or a reader
  assert.equal(receiptText(undefined, undefined), '');
});
