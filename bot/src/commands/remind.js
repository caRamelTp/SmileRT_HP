/* ============================================================
   SmileRT Reminder Bot — Slash Command: /remind
   ============================================================
   Manually send a reminder to #セトリリマインド
   type: セトリ（既定）/ プロフィール（プロフィール期限を別に設定したイベントのみ）
   ============================================================ */

const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const firebase = require('../firebase');
const { sendReminder, hasSeparateProfileDeadline } = require('../services/reminderService');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('remind')
    .setDescription('リマインド通知を手動で送信します')
    .addStringOption(option =>
      option.setName('event')
        .setDescription('イベント名')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('type')
        .setDescription('リマインドの種類（省略時: セトリ）')
        .setRequired(false)
        .addChoices(
          { name: 'セトリ', value: 'setlist' },
          { name: 'プロフィール', value: 'profile' },
        )),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const eventName = interaction.options.getString('event');
    const type = interaction.options.getString('type') || 'setlist';
    const event = await firebase.findEventByTitle(eventName);

    if (!event) {
      return interaction.editReply({ content: `❌ イベント「${eventName}」が見つかりません` });
    }

    if (!event.performers || event.performers.length === 0) {
      return interaction.editReply({ content: `❌ 「${event.title}」に出演者がいません` });
    }

    if (type === 'profile' && !hasSeparateProfileDeadline(event)) {
      return interaction.editReply({ content: `❌ 「${event.title}」はプロフィール受付期限がセトリと同じ（未設定）です。管理画面のイベント編集で「プロフィール受付期限」を設定してください` });
    }

    await sendReminder(interaction.client, event, '手動送信', type);
    const label = type === 'profile' ? 'プロフィール' : 'セトリ';
    await interaction.editReply({ content: `✅ 「${event.title}」の${label}リマインドを #セトリリマインド に送信しました` });
  },
};
