/* ============================================================
   SmileRT Reminder Bot — Reminder Service
   ============================================================
   Periodically checks deadlines and sends reminders

   ・同じ開催回の【1部】【2部】…は1通にまとめて送る
     （同じ人を何度もメンションしない）
   ・個別期限（編集許可）は「同じ人 × 同じ開催回 × 同じ期限」で1通にまとめる
   ・送信記録は「期限の日時」ごとに管理（期限を延長したら新しい期限で再カウント）
   ・同じ対象に短時間で続けて送らない（最低間隔を空ける）
   ============================================================ */

const cron = require('node-cron');
const { EmbedBuilder } = require('discord.js');
const firebase = require('../firebase');
const config = require('../config');
const { normalizeName } = require('../utils/identity');

let checking = false;

/**
 * Start the reminder cron job (runs every hour at :00)
 */
function startReminderService(client) {
  const run = async (label) => {
    if (checking) {
      console.log(`⏸ リマインドチェック実行中のためスキップ${label || ''}`);
      return;
    }
    checking = true;
    console.log(`⏰ [${new Date().toLocaleString('ja-JP')}] リマインドチェック実行中...${label || ''}`);
    try {
      // 送信前に Discord ID 照合（直前にサイト登録した人もメンションされるように）
      await require('./reconcileService').reconcileAll(client).catch(e => console.error('❌ 照合エラー:', e.message));
      await checkDeadlines(client);
    } catch (error) {
      console.error('❌ リマインドチェックエラー:', error);
    } finally {
      checking = false;
    }
  };

  // 旧形式の送信記録を新形式へ移行（1回だけ）してから開始
  migrateLegacyRecords().catch(e => console.error('❌ 送信記録の移行エラー:', e.message));

  // Run every hour at minute 0
  cron.schedule('0 * * * *', () => run());
  // Bot 再起動で取りこぼさないよう、起動1分後にも1回チェック（送信済みは記録済みなので二重送信しない）
  setTimeout(() => run('（起動時）'), 60 * 1000);

  const timingText = config.remindHours.map(h => formatHours(h)).join(' / ');
  console.log(`⏰ リマインドサービス開始（毎時0分にチェック、通知タイミング: ${timingText} 前）`);
}

// ─── 開催回（1部/2部）のまとめ ───

// 末尾の「【1部】」「(2部)」「第1部」「 1部」などを部表記として扱う
const PART_RE = /[\s\u3000]*(?:[【\[［(（]\s*(?:第\s*)?[0-9０-９一二三四五六七八九十]+\s*部\s*[】\]］)）]|(?:第\s*)?[0-9０-９]+\s*部)\s*$/;

function baseTitle(title) {
  return (title || '').replace(PART_RE, '').trim() || (title || '');
}
function partLabel(title) {
  const m = (title || '').match(PART_RE);
  if (!m) return '';
  const t = m[0].trim();
  return /^[【\[［(（]/.test(t) ? t : `【${t}】`;
}

// ─── 送信判定 ───

function toArray(v) {
  if (!v) return [];
  return (Array.isArray(v) ? v : Object.values(v)).filter(Boolean);
}

/** hoursLeft が入る通知枠（例: 50h → 72）。どの枠にも入らなければ null */
function getWindow(hoursLeft) {
  const hs = config.remindHours; // descending
  for (let i = 0; i < hs.length; i++) {
    const next = hs[i + 1] || 0;
    if (hoursLeft <= hs[i] && hoursLeft > next) return hs[i];
  }
  return null;
}

/** 同じ対象に続けて送らない最低間隔（時間）。3h枠=1.5h、24h枠=12h、72h以上=24h */
function minGapHours(threshold) {
  return Math.max(1, Math.min(threshold * 0.5, 24));
}

function deadlineKey(deadline) {
  return 'd' + new Date(deadline).getTime();
}

function hasSeparateProfileDeadline(event) {
  return !!(event && event.profileDeadline && event.profileDeadline !== event.setlistDeadline);
}

/**
 * 送信すべきリマインドを集める（まだ送らない）
 */
async function collectDue(events, now) {
  const due = [];
  const seen = new Set();

  const check = async (base) => {
    const dl = new Date(base.deadline);
    if (isNaN(dl.getTime()) || dl <= now) return;
    const hoursLeft = (dl - now) / 3600000;
    const h = getWindow(hoursLeft);
    if (h === null) return;

    const label = `${base.prefix}${deadlineKey(base.deadline)}_${h}h`;
    const uniq = `${base.event.id}|${label}`;
    if (seen.has(uniq)) return;
    seen.add(uniq);
    if (await firebase.isReminderSent(base.event.id, label)) return;

    // 直前に同じ対象へ送っていたら、間隔が空くまで待つ（次の毎時チェックで再判定）
    const last = await firebase.getReminderValue(base.event.id, `${base.prefix}last`);
    if (typeof last === 'number' && (now - last) / 3600000 < minGapHours(h)) {
      console.log(`  ⏸ ${base.event.title} ${base.prefix || 'global_'}${h}h: 前回送信から間もないため保留`);
      return;
    }
    due.push({ ...base, hoursLeft, threshold: h, label });
  };

  for (const event of events) {
    const performers = event.performers || [];

    // セトリ期限（全体）
    if (event.setlistDeadline) {
      await check({ scope: 'global', type: 'setlist', event, deadline: event.setlistDeadline, prefix: '' });
    }
    // セトリ個別期限（編集許可）
    for (const o of toArray(event.setlistOverrides)) {
      if (!o.deadline || !o.performerId) continue;
      const performer = performers.find(p => p.id === o.performerId);
      if (!performer) continue;
      await check({ scope: 'override', type: 'setlist', event, performer, override: o, deadline: o.deadline, prefix: `override_${o.performerId}_` });
    }
    // プロフィール期限（セトリと別に設定されている場合のみ）
    if (hasSeparateProfileDeadline(event)) {
      await check({ scope: 'global', type: 'profile', event, deadline: event.profileDeadline, prefix: 'profile_' });
      for (const o of toArray(event.profileOverrides)) {
        if (!o.deadline || !o.performerId) continue;
        const performer = performers.find(p => p.id === o.performerId);
        if (!performer) continue;
        await check({ scope: 'override', type: 'profile', event, performer, override: o, deadline: o.deadline, prefix: `profile_override_${o.performerId}_` });
      }
    }
  }
  return due;
}

/**
 * Check all events and send reminders (grouped by 開催回 / 人)
 */
async function checkDeadlines(client, nowOverride) {
  const events = await firebase.getEvents();
  const now = nowOverride ? new Date(nowOverride) : new Date();
  const due = await collectDue(events, now);
  if (due.length === 0) return;

  // まとめるためのキーを付ける
  for (const d of due) {
    const ts = new Date(d.deadline).getTime();
    const base = baseTitle(d.event.title);
    if (d.scope === 'global') {
      d.groupKey = `G|${d.type}|${base}|${ts}|${d.threshold}`;
    } else {
      const m = await firebase.getMapping(d.event.id, d.performer.id);
      d.mapping = m;
      const who = m ? `u:${m.discordUserId}` : `n:${normalizeName(d.performer.name)}|${d.event.id}`;
      d.groupKey = `O|${d.type}|${who}|${base}|${ts}|${d.threshold}`;
    }
  }

  const groups = new Map();
  for (const d of due) {
    if (!groups.has(d.groupKey)) groups.set(d.groupKey, []);
    groups.get(d.groupKey).push(d);
  }

  for (const items of groups.values()) {
    items.sort((a, b) => (a.event.title || '').localeCompare(b.event.title || '', 'ja'));
    const first = items[0];
    const timeText = `${first.scope === 'override' ? '個別' : ''}期限まであと **${formatHoursActual(first.hoursLeft)}**`;
    try {
      if (first.scope === 'global') {
        await sendGroupedReminder(client, items.map(i => i.event), timeText, first.type, now);
      } else {
        await sendGroupedOverrideReminder(client, items, timeText, first.type);
      }
      for (const i of items) {
        await firebase.markReminderSent(i.event.id, i.label);
        await firebase.setReminderValue(i.event.id, `${i.prefix}last`, now.getTime());
      }
      console.log(`  📢 送信: ${items.map(i => `${i.event.title}${i.performer ? '/' + i.performer.name : ''}`).join(' + ')} [${first.threshold}h枠, 実際 ${first.hoursLeft.toFixed(1)}h]`);
    } catch (e) {
      console.error('❌ リマインド送信エラー（次回再試行）:', e.message);
    }
  }
}

// ─── 送信 ───

/**
 * 全体期限のリマインド（同じ開催回の複数の部を1通にまとめる）
 * 個別期限（全体より後）が設定されている人は、個別リマインドで通知するので除外
 */
async function sendGroupedReminder(client, events, timeText, kind = 'setlist', now = new Date()) {
  const isProfile = kind === 'profile';
  const remindChannel = client.channels.cache.get(config.channels.remind);
  if (!remindChannel) throw new Error('リマインドチャンネルが見つかりません');

  const mentionIds = new Set();
  const unregistered = [];
  const multi = events.length > 1;

  for (const event of events) {
    const deadline = new Date(isProfile ? event.profileDeadline : event.setlistDeadline);
    const overrides = toArray(isProfile ? event.profileOverrides : event.setlistOverrides);
    const extended = new Set(overrides
      .filter(o => o.performerId && o.deadline && new Date(o.deadline) > deadline && new Date(o.deadline) > now)
      .map(o => o.performerId));

    const mappings = await firebase.getMappingsByEvent(event.id);
    const mappingMap = new Map(mappings.map(m => [m.performerId, m]));
    for (const p of event.performers || []) {
      if (extended.has(p.id)) continue;
      const m = mappingMap.get(p.id);
      if (m) mentionIds.add(m.discordUserId);
      else unregistered.push(multi ? `${partLabel(event.title)} ${p.name}` : p.name);
    }
  }

  const first = events[0];
  const title = multi ? baseTitle(first.title) : first.title;
  const parts = multi ? '\n' + events.map(e => partLabel(e.title) || e.title).join(' ') : '';
  const deadlineText = formatDeadline(isProfile ? first.profileDeadline : first.setlistDeadline);

  const embed = new EmbedBuilder()
    .setColor(isProfile ? 0x7CB9CC : 0xFF6B6B)
    .setTitle(isProfile ? `👤 プロフィール提出リマインド` : `📢 セトリ提出リマインド`)
    .setDescription(isProfile
      ? `**${title}**${parts}\nフライヤー・告知画像の作成に使うため、**プロフィール**（出演者名・X・サイリウムカラー・パーカーサイズ・アイコン素材）を先に提出してください。\nセトリが未定でも、プロフィールだけ保存できます。`
      : `**${title}**${parts}`)
    .addFields({ name: '⏰ ' + timeText, value: `📅 ${isProfile ? 'プロフィール' : ''}期限: **${deadlineText}**` });

  if (isProfile && first.setlistDeadline) {
    embed.addFields({ name: '🎵 セトリ（曲目・技術リクエスト・写真掲載）', value: `期限: **${formatDeadline(first.setlistDeadline)}**` });
  }
  if (multi) {
    embed.addFields({ name: 'ℹ️', value: '複数の部に出演する方は、それぞれの部のセトリを提出してください。' });
  }
  if (unregistered.length > 0) {
    embed.addFields({
      name: '⚠ 未登録（通知が届いていない可能性あり）',
      value: unregistered.map(n => `・${n}`).join('\n').slice(0, 1024),
    });
  }
  embed.setFooter({ text: isProfile ? 'プロフィールの提出をお願いします 🙏' : 'セトリの提出をお願いします 🙏' });
  embed.setTimestamp();

  const mentionText = [...mentionIds].map(id => `<@${id}>`).join(' ');
  await remindChannel.send({ content: mentionText || undefined, embeds: [embed] });
}

/**
 * 個別期限のリマインド（同じ人 × 同じ開催回 × 同じ期限 を1通にまとめる）
 */
async function sendGroupedOverrideReminder(client, items, timeText, kind = 'setlist') {
  const isProfile = kind === 'profile';
  const remindChannel = client.channels.cache.get(config.channels.remind);
  if (!remindChannel) throw new Error('リマインドチャンネルが見つかりません');

  const first = items[0];
  const multi = items.length > 1;
  const desc = multi
    ? `**${baseTitle(first.event.title)}**\n` + items.map(i => `${partLabel(i.event.title) || i.event.title} ${i.performer.name}`).join('\n')
    : `**${first.event.title}** — ${first.performer.name}`;

  const embed = new EmbedBuilder()
    .setColor(isProfile ? 0x7CB9CC : 0xFFAA00)
    .setTitle(isProfile ? `👤 個別プロフィール提出リマインド` : `📢 個別セトリ提出リマインド`)
    .setDescription(desc)
    .addFields({ name: '⏰ ' + timeText, value: `📅 個別期限: **${formatDeadline(first.deadline)}**` })
    .setFooter({ text: isProfile ? 'プロフィールの提出・修正をお願いします 🙏' : 'セトリの提出・修正をお願いします 🙏' })
    .setTimestamp();

  const mentionText = first.mapping ? `<@${first.mapping.discordUserId}>` : `**${first.performer.name}** さん`;
  await remindChannel.send({ content: mentionText, embeds: [embed] });
}

/**
 * 手動送信（/remind）用：1イベント分の全体リマインド
 */
async function sendReminder(client, event, timeText, kind = 'setlist') {
  await sendGroupedReminder(client, [event], timeText, kind);
}

// ─── 旧形式の送信記録の移行 ───

/**
 * 旧形式（"72h", "override_xxx_24h"）の記録を新形式（期限ごと）に移す。
 * 現在進行中の期限について、今いる通知枠が旧形式で送信済みなら新形式でも送信済みにする。
 * → 移行直後に同じ通知が再送されるのを防ぐ
 */
async function migrateLegacyRecords() {
  if (await firebase.getMeta('reminder_v2_migrated')) return;
  const events = await firebase.getEvents();
  const now = new Date();
  let count = 0;

  const migrate = async (event, deadline, prefix) => {
    const dl = new Date(deadline);
    if (isNaN(dl.getTime()) || dl <= now) return;
    const h = getWindow((dl - now) / 3600000);
    if (h === null) return;
    if (await firebase.isReminderSent(event.id, `${prefix}${h}h`)) {
      await firebase.markReminderSent(event.id, `${prefix}${deadlineKey(deadline)}_${h}h`);
      await firebase.setReminderValue(event.id, `${prefix}last`, now.getTime());
      count++;
    }
  };

  for (const ev of events) {
    if (ev.setlistDeadline) await migrate(ev, ev.setlistDeadline, '');
    for (const o of toArray(ev.setlistOverrides)) if (o.deadline && o.performerId) await migrate(ev, o.deadline, `override_${o.performerId}_`);
    if (hasSeparateProfileDeadline(ev)) {
      await migrate(ev, ev.profileDeadline, 'profile_');
      for (const o of toArray(ev.profileOverrides)) if (o.deadline && o.performerId) await migrate(ev, o.deadline, `profile_override_${o.performerId}_`);
    }
  }
  await firebase.setMeta('reminder_v2_migrated', now.toISOString());
  console.log(`🔄 送信記録を新形式に移行しました（${count}件）`);
}

// ─── 表示用 ───

function formatHours(hours) {
  const special = { 720: '1ヶ月', 336: '2週間', 168: '1週間' };
  if (special[hours]) return special[hours];
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remainHours = hours % 24;
    if (remainHours === 0) return `${days}日`;
    return `${days}日${remainHours}時間`;
  }
  return `${hours}時間`;
}

/**
 * e.g. 50.3 → "2日と2時間", 2.5 → "2時間30分"
 */
function formatHoursActual(hoursLeft) {
  const totalMinutes = Math.floor(hoursLeft * 60);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0 && hours > 0) return `${days}日と${hours}時間`;
  if (days > 0) return `${days}日`;
  if (hours > 0 && minutes > 0) return `${hours}時間${minutes}分`;
  if (hours > 0) return `${hours}時間`;
  return `${minutes}分`;
}

function formatDeadline(deadlineStr) {
  if (!deadlineStr) return '未設定';
  const d = new Date(deadlineStr);
  if (isNaN(d.getTime())) return '未設定';
  const days = ['日', '月', '火', '水', '木', '金', '土'];
  const mm = (d.getMonth() + 1).toString().padStart(2, '0');
  const dd = d.getDate().toString().padStart(2, '0');
  const hh = d.getHours().toString().padStart(2, '0');
  const mi = d.getMinutes().toString().padStart(2, '0');
  return `${mm}/${dd}(${days[d.getDay()]}) ${hh}:${mi}`;
}

module.exports = {
  startReminderService,
  sendReminder,
  hasSeparateProfileDeadline,
  // for tests
  baseTitle, partLabel, getWindow, minGapHours, collectDue, checkDeadlines, migrateLegacyRecords,
};
