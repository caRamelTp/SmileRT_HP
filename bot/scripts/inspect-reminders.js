/* リマインド履歴の調査（読み取りのみ）  node scripts/inspect-reminders.js [件数] */
process.chdir(require('path').join(__dirname, '..'));
const { Client, GatewayIntentBits } = require('discord.js');
const config = require('../src/config');
const firebase = require('../src/firebase');

const LIMIT = parseInt(process.argv[2] || '60', 10);
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages] });

client.once('clientReady', async () => {
  try {
    const ch = await client.channels.fetch(config.channels.remind);
    const msgs = [...(await ch.messages.fetch({ limit: Math.min(LIMIT, 100) })).values()].reverse();
    console.log(`── #リマインド 直近 ${msgs.length} 件 ──`);
    for (const m of msgs) {
      const e = m.embeds[0];
      const t = m.createdAt.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
      const title = e ? (e.title || '') : '';
      const desc = e ? (e.description || '').split('\n')[0].slice(0, 50) : m.content.slice(0, 50);
      const field = e && e.fields[0] ? e.fields[0].name.replace(/\*/g, '') + ' / ' + (e.fields[0].value || '').replace(/\*/g, '').slice(0, 40) : '';
      const mentions = (m.content.match(/<@\d+>/g) || []);
      console.log(`${t} | ${title} | ${desc} | ${field} | メンション${mentions.length}人 ${mentions.join(' ')}`);
    }

    console.log('\n── 送信記録 bot_reminders（直近イベント） ──');
    const { getDatabase } = require('firebase-admin/database');
    const db = getDatabase();
    const rem = (await db.ref('bot_reminders').once('value')).val() || {};
    const maps = (await db.ref('bot_mappings').once('value')).val() || {};
    const events = await firebase.getEvents();
    const recent = events.filter(e => e.setlistDeadline && new Date(e.setlistDeadline) > Date.now() - 20 * 86400000);
    for (const ev of recent) {
      console.log(`\n📋 ${ev.title}  (id=${ev.id})`);
      console.log(`   セトリ期限: ${ev.setlistDeadline}  プロフィール期限: ${ev.profileDeadline || '-'}`);
      for (const p of ev.performers) {
        const m = Object.values(maps).find(x => x && x.eventId === ev.id && x.performerId === p.id);
        console.log(`   - ${p.name} (${p.id}) songs=${(p.songs || []).length} ${m ? '<@' + m.discordUserId + '>' : '未リンク'}`);
      }
      for (const o of ev.setlistOverrides || []) {
        const p = ev.performers.find(x => x.id === o.performerId);
        console.log(`   個別期限: ${p ? p.name : '(削除済)'} → ${JSON.stringify(o)}`);
      }
      for (const o of ev.profileOverrides || []) {
        const p = ev.performers.find(x => x.id === o.performerId);
        console.log(`   個別プロフ期限: ${p ? p.name : '(削除済)'} → ${JSON.stringify(o)}`);
      }
      console.log(`   送信済: ${Object.keys(rem[ev.id] || {}).join(', ') || 'なし'}`);
    }
  } catch (e) {
    console.error('❌', e);
  }
  await client.destroy();
  process.exit(0);
});
client.login(config.token);
