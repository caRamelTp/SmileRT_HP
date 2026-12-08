/* リマインドのシミュレーションテスト（実データ・Discordには一切触れない）
   node scripts/test-reminders.js */
process.chdir(require('path').join(__dirname, '..'));
process.env.REMIND_HOURS = '720,336,168,72,24,3';

// ── firebase をメモリ上のスタブに差し替え ──
const fbPath = require.resolve('../src/firebase');
let EVENTS = [];
let MAPS = {};
let REM = {};
let META = {};
require.cache[fbPath] = {
  id: fbPath, filename: fbPath, loaded: true,
  exports: {
    getEvents: async () => JSON.parse(JSON.stringify(EVENTS)),
    getMapping: async (e, p) => MAPS[`${e}_${p}`] || null,
    getMappingsByEvent: async (e) => Object.values(MAPS).filter(m => m.eventId === e),
    isReminderSent: async (e, l) => (REM[e] || {})[l] === true,
    markReminderSent: async (e, l) => { (REM[e] ||= {})[l] = true; },
    getReminderValue: async (e, k) => (REM[e] || {})[k] ?? null,
    setReminderValue: async (e, k, v) => { (REM[e] ||= {})[k] = v; },
    getMeta: async (k) => META[k] ?? null,
    setMeta: async (k, v) => { META[k] = v; },
  },
};
const svc = require('../src/services/reminderService');

let SENT = [];
const fakeClient = {
  channels: { cache: { get: () => ({ send: async (msg) => {
    const e = msg.embeds[0].data;
    SENT.push({ title: e.title, desc: e.description, field: e.fields[0].name, mentions: (msg.content || '').match(/<@\d+>|\*\*.+?\*\* さん/g) || [] });
  } }) } },
};

let pass = 0, fail = 0;
const t = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✅' : '❌'} ${name} ${extra}`); };
const J = s => new Date(s + '+09:00').getTime();
async function runHours(from, to) { // 毎時0分のチェックを再現
  const out = [];
  for (let ts = J(from); ts <= J(to); ts += 3600000) {
    SENT = [];
    await svc.checkDeadlines(fakeClient, ts);
    for (const s of SENT) out.push({ ts, at: new Date(ts).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }), ...s });
  }
  return out;
}
const show = list => list.forEach(s => console.log(`     ${s.at} | ${s.title} | ${s.desc.replace(/\n/g, ' / ')} | ${s.field.replace(/\*/g, '')} | ${s.mentions.join(' ')}`));
const reset = () => { EVENTS = []; MAPS = {}; REM = {}; META = {}; };
const P = (id, name) => ({ id, name, songs: [] });
const map = (e, p, uid) => { MAPS[`${e}_${p}`] = { eventId: e, performerId: p, discordUserId: uid }; };

(async () => {
  console.log('── 部表記の判定 ──');
  t('【1部】を外す', svc.baseTitle('Smile RT vol.11 ~新たな夢への出発点~【1部】') === 'Smile RT vol.11 ~新たな夢への出発点~');
  t('部ラベル', svc.partLabel('Smile RT vol.11 ~新たな夢への出発点~【2部】') === '【2部】');
  t('(第2部) も対応', svc.baseTitle('LIVE (第2部)') === 'LIVE' && svc.partLabel('LIVE (第2部)') === '(第2部)');
  t('部表記なしはそのまま', svc.baseTitle('鬼灯生誕-26') === '鬼灯生誕-26' && svc.partLabel('鬼灯生誕-26') === '');

  // ─ ケース1: 今回の不具合の再現 ─ 1部・2部 同じ人、2部だけ個別期限を延長
  console.log('\n── ケース1: 1部/2部の個別期限 12/7 07:00 → 2部だけ 12/10 23:59 に延長 ──');
  reset();
  EVENTS = [
    { id: 'e1', title: 'Smile RT vol.11 ~新たな夢への出発点~【1部】', setlistDeadline: '2026-11-28T23:59', performers: [P('a1', '鬼灯')], setlistOverrides: [{ performerId: 'a1', deadline: '2026-12-07T07:00' }] },
    { id: 'e2', title: 'Smile RT vol.11 ~新たな夢への出発点~【2部】', setlistDeadline: '2026-11-28T23:59', performers: [P('a2', '鬼灯あむ')], setlistOverrides: [{ performerId: 'a2', deadline: '2026-12-07T07:00' }] },
  ];
  map('e1', 'a1', '269'); map('e2', 'a2', '269');
  let s = await runHours('2026-12-06T20:00', '2026-12-07T07:00');
  show(s);
  t('1部と2部が1通にまとまる（同じ時刻に2通来ない）', s.length === 2 && s.every(x => x.desc.includes('【1部】') && x.desc.includes('【2部】')), `(${s.length}通)`);

  // 12/7 22:30 に 2部だけ延長
  EVENTS[1].setlistOverrides = [{ performerId: 'a2', deadline: '2026-12-10T23:59' }];
  s = await runHours('2026-12-07T23:00', '2026-12-10T23:00');
  show(s);
  const minGap = Math.min(...s.slice(1).map((x, i) => (x.ts - s[i].ts) / 3600000));
  t('延長後、短時間（2時間未満）の連続送信がない', s.length < 2 || minGap >= 2, `(最短間隔 ${minGap}時間)`);
  t('延長後も 1日前・3時間前 は届く（旧方式では届かなかった）', s.some(x => x.field.includes('時間') && /あと 2?\d時間/.test(x.field.replace(/\*/g, ''))) && s.some(x => /あと 2時間/.test(x.field.replace(/\*/g, ''))));
  t('延長後の通知は2部だけ', s.every(x => x.desc.includes('2部') && !x.desc.includes('1部')));

  // ─ ケース2: 全体期限、1部/2部に共通の出演者 ─
  console.log('\n── ケース2: 全体期限（1部/2部 共通出演者あり）──');
  reset();
  EVENTS = [
    { id: 'e1', title: 'LIVE vol.12【1部】', setlistDeadline: '2026-12-20T23:59', performers: [P('x1', 'けん'), P('x2', 'A')] },
    { id: 'e2', title: 'LIVE vol.12【2部】', setlistDeadline: '2026-12-20T23:59', performers: [P('y1', 'けん'), P('y2', 'B'), P('y3', '未リンク太郎')] },
  ];
  map('e1', 'x1', '741'); map('e1', 'x2', '111'); map('e2', 'y1', '741'); map('e2', 'y2', '222');
  s = await runHours('2026-12-17T23:00', '2026-12-18T01:00');
  show(s);
  t('1通にまとまる', s.length === 1);
  t('共通出演者のメンションは1回だけ', s[0] && s[0].mentions.filter(m => m === '<@741>').length === 1 && s[0].mentions.length === 3, s[0] ? s[0].mentions.join(' ') : '');

  // ─ ケース3: 全体期限＋個別延長あり → 延長された人は全体リマインドに含めない ─
  console.log('\n── ケース3: 個別延長された人は全体リマインドで呼ばない ──');
  reset();
  EVENTS = [{ id: 'e1', title: 'LIVE', setlistDeadline: '2026-12-20T23:59', performers: [P('p1', 'A'), P('p2', 'B')], setlistOverrides: [{ performerId: 'p2', deadline: '2026-12-25T23:59' }] }];
  map('e1', 'p1', '111'); map('e1', 'p2', '222');
  s = await runHours('2026-12-17T23:00', '2026-12-18T00:00');
  show(s);
  const g = s.find(x => !x.title.includes('個別'));
  t('全体リマインドに延長者(B)が含まれない', g && g.mentions.join() === '<@111>', g ? g.mentions.join(' ') : '');

  // ─ ケース4: 二重起動・再起動でも同じ通知は1回 ─
  console.log('\n── ケース4: 同じ時刻に2回チェックしても1回だけ ──');
  SENT = [];
  await svc.checkDeadlines(fakeClient, J('2026-12-18T00:30'));
  t('再送されない', SENT.length === 0);

  // ─ ケース5: 旧形式の送信記録からの移行 ─
  console.log('\n── ケース5: 旧形式の記録を移行（移行直後に再送しない）──');
  reset();
  EVENTS = [{ id: 'e2', title: 'X【2部】', setlistDeadline: '2026-11-28T23:59', performers: [P('a2', '鬼灯あむ')], setlistOverrides: [{ performerId: 'a2', deadline: '2026-12-10T23:59' }] }];
  map('e2', 'a2', '269');
  REM = { e2: { 'override_a2_168h': true, 'override_a2_72h': true, 'override_a2_24h': true, 'override_a2_3h': true } };
  const RealDate = Date; const fixed = J('2026-12-08T16:00');
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed])); } static now() { return fixed; } };
  await svc.migrateLegacyRecords();
  global.Date = RealDate;
  s = await runHours('2026-12-08T16:00', '2026-12-10T23:00');
  show(s);
  t('移行直後（72h枠）は再送しない', !s.some(x => x.at.startsWith('2026/12/8')));
  t('その後の 1日前・3時間前 は届く', s.length === 2, `(${s.length}通)`);

  console.log(`\n結果: ${pass} 件成功 / ${fail} 件失敗`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
